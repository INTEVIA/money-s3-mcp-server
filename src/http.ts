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
  /**
   * Hard idle cap for a session that still has an open response (GET SSE
   * stream): with no new request for longer than this, the session is closed
   * even though its stream is open (default 4× `sessionTtlMs`). Must be at
   * least `sessionTtlMs`.
   */
  maxIdleWithStreamMs?: number;
  /** Interval of the SSE keepalive comment on open GET streams (default 25 s). */
  sseKeepaliveMs?: number;
  /**
   * `httpServer.requestTimeout`: time to receive the whole request (headers +
   * body) — not the response, so a long SSE stream is not affected (default 30 s).
   */
  requestTimeoutMs?: number;
  /** `httpServer.headersTimeout`: time to receive the request headers (default 15 s). */
  headersTimeoutMs?: number;
}

export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_MAX_SESSIONS = 100;
/** Default idle cap with an open stream, as a multiple of the session TTL. */
export const MAX_IDLE_WITH_STREAM_TTL_FACTOR = 4;
export const DEFAULT_SSE_KEEPALIVE_MS = 25_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_HEADERS_TIMEOUT_MS = 15_000;

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActivity: number;
  /**
   * Requests of this session whose response is still open — above all a
   * long-lived GET SSE stream. A session with an open request is never idle (#32).
   */
  openRequests: number;
  /** Open GET SSE responses — destroyed when the idle cap closes the session. */
  streams: Set<ServerResponse>;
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

/** Minimal view of a response the SSE watchdog needs (a `ServerResponse` in production). */
export interface WatchedResponse {
  readonly writableNeedDrain: boolean;
  destroy(): void;
}

export interface SseWatchdog {
  /** One watchdog check; the interval calls it, tests may call it directly. */
  tick(): void;
  /** Stop the interval (on response close). */
  stop(): void;
}

/**
 * Watchdog of an open GET SSE stream: when the previous write is still not
 * drained (`writableNeedDrain`) on two consecutive ticks — the client is not
 * reading — the response is destroyed, so a stuck client cannot pin the
 * socket and the buffered notifications in memory (#32). The interval is
 * `unref()`ed and must be stopped on close.
 */
export function watchSseStream(res: WatchedResponse, intervalMs: number): SseWatchdog {
  let stalled = false;
  const tick = (): void => {
    if (res.writableNeedDrain) {
      if (stalled) {
        res.destroy();
        return;
      }
      stalled = true;
    } else {
      stalled = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

/** A failed write destroys the response (its `close` then releases the session's open request). */
export function destroyOnWriteError(res: Pick<ServerResponse, "once" | "destroy">): void {
  res.once("error", () => res.destroy());
}

/**
 * Start the Streamable HTTP transport.
 *
 * Session lifecycle — every session owns one McpServer + one transport and is
 * fully released (server.close() → transport.close() → map entry removed) when:
 *   - the client sends DELETE /mcp (SDK `onsessionclosed`, then the SDK
 *     closes the transport itself),
 *   - the session is idle for longer than `sessionTtlMs` — a session with an
 *     open response (e.g. a GET SSE stream) is not idle; its idle time starts
 *     when the last open response closes (#32),
 *   - even with an open response, no new request came for longer than
 *     `maxIdleWithStreamMs` (a half-open client must not pin a session forever),
 *   - the transport closes for any other reason (`onclose`),
 *   - the HTTP server shuts down.
 * A transport created for a request that does not initialize a session (e.g. a
 * stale client) is closed right after the request, so it cannot leak.
 *
 * `maxSessions` is strict: initializations still in progress hold a slot
 * (`pendingInits`), so concurrent `initialize` requests cannot exceed it (#32).
 *
 * Open GET SSE streams get an SSE comment every `sseKeepaliveMs` (the SDK
 * transport writes it); a stream whose client has not drained the previous
 * write within one keepalive interval, or whose write fails, is closed.
 * `requestTimeoutMs` / `headersTimeoutMs` bound how long a client may take to
 * send its request (slowloris holding an `initialize` slot); they never apply
 * to the response, so long SSE streams stay open.
 */
export async function startHttpTransport(
  createServer_: () => McpServer,
  options: HttpTransportOptions,
): Promise<HttpTransportHandle> {
  const authToken = options.authToken;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxIdleWithStreamMs =
    options.maxIdleWithStreamMs ?? sessionTtlMs * MAX_IDLE_WITH_STREAM_TTL_FACTOR;
  const sseKeepaliveMs = options.sseKeepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const headersTimeoutMs = options.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS;

  assertSafeBinding(options.host, authToken);
  if (maxIdleWithStreamMs < sessionTtlMs) {
    throw new Error(
      `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES (${maxIdleWithStreamMs} ms) nesmí být kratší ` +
        `než MCP_SESSION_TTL_MINUTES (${sessionTtlMs} ms).`,
    );
  }
  if (headersTimeoutMs > requestTimeoutMs) {
    throw new Error(
      `headersTimeout (${headersTimeoutMs} ms) nesmí být delší než requestTimeout (${requestTimeoutMs} ms).`,
    );
  }

  if (authToken !== undefined) {
    console.error("HTTP auth: Bearer token ověřování je aktivní");
  } else {
    console.error(
      `HTTP auth: MCP_AUTH_TOKEN není nastaven — endpoint /mcp je bez ověřování, dostupný jen lokálně (${options.host})`,
    );
  }

  const sessions = new Map<string, Session>();
  /** `initialize` requests that hold a slot but are not in `sessions` yet. */
  let pendingInits = 0;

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
      const idle = now - session.lastActivity;
      if (session.openRequests === 0 && idle > sessionTtlMs) {
        void closeSession(id, "neaktivní");
      } else if (session.openRequests > 0 && idle > maxIdleWithStreamMs) {
        // A half-open client keeps its stream "open" forever — cap it (#32).
        // Destroy the sockets too: a client that does not read would never
        // receive the graceful end, and the socket would linger.
        for (const stream of session.streams) {
          stream.destroy();
        }
        void closeSession(id, "neaktivní s otevřeným streamem");
      }
    }
  }

  /**
   * Count `res` as an open request of `session` until it closes; the close
   * restarts the idle time. A GET (SSE stream) also gets a watchdog: if the
   * client has not drained the previous write within one keepalive interval
   * (it is not reading), or a write fails, the response is destroyed.
   */
  function trackOpenResponse(session: Session, req: IncomingMessage, res: ServerResponse): void {
    session.openRequests++;
    let watchdog: SseWatchdog | undefined;
    const isStream = req.method === "GET";
    if (isStream) {
      session.streams.add(res);
    }
    if (isStream && sseKeepaliveMs > 0) {
      watchdog = watchSseStream(res, sseKeepaliveMs);
    }
    destroyOnWriteError(res);
    res.once("close", () => {
      watchdog?.stop();
      session.streams.delete(res);
      session.openRequests--;
      session.lastActivity = Date.now();
    });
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
      // An open response (SSE stream) keeps the session alive; the idle time
      // starts again once it closes.
      trackOpenResponse(session, req, res);
      await session.transport.handleRequest(req, res);
      return;
    }

    // No session id: only a POST can carry the `initialize` request
    if (req.method !== "POST") {
      sendJsonRpcError(res, 400, -32000, "Bad Request: Mcp-Session-Id header is required");
      return;
    }

    sweepIdleSessions();
    // Check and reserve in one synchronous step — no await in between, so
    // concurrent initialize requests cannot all pass the check
    if (sessions.size + pendingInits >= maxSessions) {
      sendJsonRpcError(
        res,
        503,
        -32000,
        `Příliš mnoho otevřených MCP session (limit ${maxSessions}) — zkuste to později`,
      );
      return;
    }
    pendingInits++;
    let reserved = true;
    const release = (): void => {
      if (reserved) {
        reserved = false;
        pendingInits--;
      }
    };

    try {
      const server = createServer_();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        // SSE comment frame on open streams (proxies, idle timeouts, dead peers)
        keepAliveMs: sseKeepaliveMs,
        onsessioninitialized: (id) => {
          // The slot moves from the reservation to the map
          release();
          const session: Session = { server, transport, lastActivity: Date.now(), openRequests: 0, streams: new Set() };
          trackOpenResponse(session, req, res);
          sessions.set(id, session);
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
    } finally {
      release();
    }
  }

  const httpServer = createServer(
    {
      // Bound only the receipt of the request (slowloris holding an initialize
      // slot); the response — a long SSE stream — is not limited by these.
      requestTimeout: requestTimeoutMs,
      headersTimeout: headersTimeoutMs,
      // Node checks the timeouts on this interval (default 30 s) — keep it
      // well below them so they actually hold
      connectionsCheckingInterval: Math.max(10, Math.min(5_000, Math.floor(headersTimeoutMs / 3))),
    },
    (req, res) => {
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
    },
  );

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
