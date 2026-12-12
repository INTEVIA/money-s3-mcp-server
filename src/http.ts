import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface HttpTransportOptions {
  port: number;
  host: string;
  /** Pre-shared bearer token; when undefined only loopback is allowed. */
  authToken?: string;
  /** Close sessions idle for longer than this (default 30 min). */
  sessionTtlMs?: number;
  /** How often idle sessions are swept (default 60 s). */
  cleanupIntervalMs?: number;
  /** Maximum number of concurrent sessions (default 100). */
  maxSessions?: number;
}

export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_MAX_SESSIONS = 100;

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActivity: number;
}

export interface HttpTransportHandle {
  httpServer: Server;
  /** The port actually listened on (useful with `port: 0` in tests). */
  port: number;
  /** Number of open MCP sessions (for tests and diagnostics). */
  sessionCount(): number;
  /** Close every session and the HTTP listener. */
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Bearer token auth
// ---------------------------------------------------------------------------

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** JSON-RPC error body, as the MCP Streamable HTTP spec expects on /mcp. */
function sendJsonRpcError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null });
}

/**
 * Verify the Authorization: Bearer <token> header.
 * Uses timing-safe comparison to prevent timing attacks.
 * Returns true if authorized, false if rejected (response already sent).
 */
function checkAuth(
  req: IncomingMessage,
  res: ServerResponse,
  expectedToken: string,
): boolean {
  const header = req.headers.authorization;

  if (!header) {
    sendJson(res, 401, { error: "Missing Authorization header" }, { "WWW-Authenticate": "Bearer" });
    return false;
  }

  const [scheme, token] = header.split(" ", 2);

  if (scheme?.toLowerCase() !== "bearer" || !token) {
    sendJson(res, 401, { error: "Invalid Authorization header format" }, { "WWW-Authenticate": "Bearer" });
    return false;
  }

  const expected = Buffer.from(expectedToken, "utf8");
  const actual = Buffer.from(token, "utf8");
  const valid =
    expected.length === actual.length && timingSafeEqual(expected, actual);

  if (!valid) {
    sendJson(res, 403, { error: "Invalid token" });
    return false;
  }

  return true;
}

/** True for addresses that are reachable only from the local machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h === "::1" ||
    h.startsWith("127.") ||
    h.startsWith("::ffff:127.")
  );
}

/**
 * DNS rebinding / cross-site protection for the unauthenticated loopback mode.
 * A malicious web page can make the browser reach 127.0.0.1 under its own
 * domain name — reject any Host or Origin that is not a loopback address.
 *
 * The SDK's own `allowedHosts` / `enableDnsRebindingProtection` transport
 * options are deprecated (SDK 1.32 recommends external middleware) and match
 * exact `host:port` strings only, so this check stays ours: it accepts any
 * port and the whole 127.0.0.0/8 + ::1 loopback range.
 *
 * Returns true if allowed, false if rejected (response already sent).
 */
function checkLocalRequest(req: IncomingMessage, res: ServerResponse): boolean {
  const reject = (error: string): false => {
    sendJson(res, 403, { error });
    return false;
  };

  const hostHeader = req.headers.host;
  if (!hostHeader) {
    return reject("Missing Host header");
  }
  let hostname: string;
  try {
    hostname = new URL(`http://${hostHeader}`).hostname;
  } catch {
    return reject("Invalid Host header");
  }
  if (!isLoopbackHost(hostname)) {
    return reject("Host not allowed");
  }

  // Non-browser MCP clients send no Origin; browsers always do on cross-site requests
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHostname: string;
    try {
      originHostname = new URL(origin).hostname;
    } catch {
      return reject("Origin not allowed");
    }
    if (!isLoopbackHost(originHostname)) {
      return reject("Origin not allowed");
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Favicon
// ---------------------------------------------------------------------------

let faviconBuffer: Buffer | undefined;
function favicon(): Buffer | undefined {
  if (faviconBuffer === undefined) {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      faviconBuffer = readFileSync(join(here, "assets", "favicon.png"));
    } catch {
      return undefined;
    }
  }
  return faviconBuffer;
}

// ---------------------------------------------------------------------------
// HTTP transport with MCP session lifecycle
// ---------------------------------------------------------------------------

/**
 * Validate the fail-closed rule: never expose an unauthenticated /mcp on a
 * network interface. Throws with a Czech message when violated.
 */
export function assertSafeBinding(host: string, authToken: string | undefined): void {
  if (authToken === undefined && !isLoopbackHost(host)) {
    throw new Error(
      `MCP_AUTH_TOKEN není nastaven a MCP_HOST=${host} není loopback adresa — ` +
        "server odmítá vystavit nechráněný endpoint /mcp do sítě. " +
        "Nastavte MCP_AUTH_TOKEN (např. `openssl rand -hex 32`) nebo MCP_HOST=127.0.0.1.",
    );
  }
}

/**
 * Start the Streamable HTTP transport.
 *
 * Session lifecycle — every session owns one McpServer + one transport and is
 * fully released (server.close() → transport.close() → map entry removed) when:
 *   - the client sends DELETE /mcp (SDK `onsessionclosed`, then the SDK
 *     closes the transport itself),
 *   - the session is idle for longer than `sessionTtlMs`,
 *   - the transport closes for any other reason (`onclose`),
 *   - the HTTP server shuts down.
 * A transport created for a request that does not initialize a session (e.g. a
 * stale client) is closed right after the request, so it cannot leak.
 */
export async function startHttpTransport(
  createServer_: () => McpServer,
  options: HttpTransportOptions,
): Promise<HttpTransportHandle> {
  const authToken = options.authToken;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;

  assertSafeBinding(options.host, authToken);

  if (authToken !== undefined) {
    console.error("HTTP auth: Bearer token ověřování je aktivní");
  } else {
    console.error(
      `HTTP auth: MCP_AUTH_TOKEN není nastaven — endpoint /mcp je bez ověřování, dostupný jen lokálně (${options.host})`,
    );
  }

  const sessions = new Map<string, Session>();

  /** Fully release a session; safe to call more than once. */
  async function closeSession(id: string, reason: string): Promise<void> {
    const session = sessions.get(id);
    if (!session) {
      return;
    }
    sessions.delete(id);
    console.error(`Uzavírám MCP session ${id} (${reason})`);
    try {
      // McpServer.close() closes the transport too (and with it any open SSE stream)
      await session.server.close();
    } catch (error) {
      console.error(`Chyba při uzavírání session ${id}:`, error);
    }
  }

  function sweepIdleSessions(): void {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (now - session.lastActivity > sessionTtlMs) {
        void closeSession(id, "neaktivní");
      }
    }
  }

  const sessionCleanupInterval = setInterval(sweepIdleSessions, cleanupIntervalMs);
  sessionCleanupInterval.unref();

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const allowed =
      authToken !== undefined
        ? checkAuth(req, res, authToken)
        : checkLocalRequest(req, res);
    if (!allowed) {
      return;
    }

    const header = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(header) ? header[0] : header;

    if (sessionId !== undefined) {
      const session = sessions.get(sessionId);
      if (!session) {
        // Spec: unknown/expired session → 404, the client then re-initializes
        sendJsonRpcError(res, 404, -32001, "Session not found");
        return;
      }
      session.lastActivity = Date.now();
      await session.transport.handleRequest(req, res);
      return;
    }

    // No session id: only a POST can carry the `initialize` request
    if (req.method !== "POST") {
      sendJsonRpcError(res, 400, -32000, "Bad Request: Mcp-Session-Id header is required");
      return;
    }

    sweepIdleSessions();
    if (sessions.size >= maxSessions) {
      sendJsonRpcError(
        res,
        503,
        -32000,
        `Příliš mnoho otevřených MCP session (limit ${maxSessions}) — zkuste to později`,
      );
      return;
    }

    const server = createServer_();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { server, transport, lastActivity: Date.now() });
      },
      onsessionclosed: (id) => closeSession(id, "DELETE od klienta"),
    });

    transport.onclose = () => {
      const id = transport.sessionId;
      if (id !== undefined && sessions.get(id)?.transport === transport) {
        void closeSession(id, "transport uzavřen");
      }
    };

    await server.connect(transport);
    await transport.handleRequest(req, res);

    // The request did not initialize a session (not an `initialize` call or it
    // failed validation) — nothing references this server, release it now.
    if (transport.sessionId === undefined || !sessions.has(transport.sessionId)) {
      await server.close().catch(() => {});
    }
  }

  const httpServer = createServer((req, res) => {
    // Fixed base — a malformed Host header must not throw
    const url = new URL(req.url ?? "/", "http://localhost");

    // Health check — always public (for Docker HEALTHCHECK / load balancers)
    if (url.pathname === "/health") {
      sendJson(res, 200, { status: "ok" });
      return;
    }

    if (url.pathname === "/favicon.ico" || url.pathname === "/favicon.png") {
      const icon = favicon();
      if (icon) {
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=86400",
        });
        res.end(icon);
        return;
      }
    }

    if (url.pathname === "/mcp") {
      handleMcp(req, res).catch((error: unknown) => {
        // Never let a rejected handler become an unhandled rejection (kills the process)
        console.error("Chyba při zpracování MCP požadavku:", error);
        if (!res.headersSent) {
          sendJsonRpcError(res, 500, -32603, "Internal server error");
        } else {
          res.end();
        }
      });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, options.host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  console.error(`Money S3 MCP server běží na HTTP transportu (${options.host}:${port})`);

  return {
    httpServer,
    port,
    sessionCount: () => sessions.size,
    close: async () => {
      clearInterval(sessionCleanupInterval);
      await Promise.all([...sessions.keys()].map((id) => closeSession(id, "ukončení serveru")));
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
    },
  };
}
