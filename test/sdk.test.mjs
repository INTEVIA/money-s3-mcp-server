// MCP SDK integration tests (issue #7): registerTool + annotations, server
// version and the HTTP session lifecycle (DELETE, TTL, stale sessions, limit,
// memory release). Runs against dist/ (`npm test` builds first). Nothing here
// talks to Money S3 — the tools are only listed, never called.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpRequest, createServer as createHttpServer } from "node:http";
import { connect as netConnect } from "node:net";
import { EventEmitter, once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/server.js";
import { startHttpTransport, assertSafeBinding, watchSseStream, destroyOnWriteError } from "../dist/http.js";
import { toolKind, deriveTitle, TOOL_ANNOTATIONS } from "../dist/helpers/tool.js";
import { waitFor, exposeGc, GC_UNAVAILABLE } from "./support/timing.mjs";

const gc = exposeGc();

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
// Registration never touches the client; listing tools needs no Money S3 at all
const fakeClient = {};

async function connectInMemory() {
  const server = createMcpServer(fakeClient);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { server, client };
}

// ---------------------------------------------------------------------------
// registerTool + annotations
// ---------------------------------------------------------------------------

test("every tool has a title and a full set of MCP annotations", async () => {
  const { client, server } = await connectInMemory();
  const { tools } = await client.listTools();
  await client.close();
  await server.close();

  assert.ok(tools.length > 150, `expected the full tool catalogue, got ${tools.length}`);
  for (const t of tools) {
    assert.ok(t.title && t.title.length >= 3 && t.title.length <= 80, `${t.name}: bad title "${t.title}"`);
    const a = t.annotations;
    assert.ok(a, `${t.name}: no annotations`);
    for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof a[hint], "boolean", `${t.name}: ${hint} missing`);
    }
    assert.equal(a.openWorldHint, false, t.name);
    assert.deepEqual(
      { readOnlyHint: a.readOnlyHint, destructiveHint: a.destructiveHint, idempotentHint: a.idempotentHint },
      {
        readOnlyHint: TOOL_ANNOTATIONS[toolKind(t.name)].readOnlyHint,
        destructiveHint: TOOL_ANNOTATIONS[toolKind(t.name)].destructiveHint,
        idempotentHint: TOOL_ANNOTATIONS[toolKind(t.name)].idempotentHint,
      },
      t.name,
    );
    if (/^(list|get|check)_/.test(t.name)) assert.equal(a.readOnlyHint, true, t.name);
    if (/^(create|update|delete|switch)_/.test(t.name)) assert.equal(a.readOnlyHint, false, t.name);
    if (/^delete_/.test(t.name)) assert.equal(a.destructiveHint, true, t.name);
    if (/^create_/.test(t.name)) assert.equal(a.destructiveHint, false, t.name);
  }
  const titles = tools.map((t) => t.title);
  const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
  assert.deepEqual(dupes, [], "tool titles must be unique");
  const sw = tools.find((t) => t.name === "switch_agenda");
  assert.equal(sw.annotations.destructiveHint, false);
});

test("tool kinds: unknown prefix is rejected, titles are derived from descriptions", () => {
  assert.equal(toolKind("list_issued_invoices"), "read");
  assert.equal(toolKind("get_current_agenda"), "read");
  assert.equal(toolKind("check_import_status"), "read");
  assert.equal(toolKind("switch_agenda"), "session");
  assert.equal(toolKind("delete_company"), "delete");
  assert.throws(() => toolKind("purge_everything"), /nemá známý prefix/);
  assert.equal(
    deriveTitle("Vypíše vydané faktury s filtrováním dle data, firmy, čísla dokladu."),
    "Vypíše vydané faktury",
  );
  assert.equal(deriveTitle("Smaže vydanou fakturu podle jejího ID."), "Smaže vydanou fakturu");
  assert.equal(deriveTitle("Smaže předkontaci (podvojné účetnictví)"), "Smaže předkontaci (podvojné účetnictví)");
  assert.equal(
    deriveTitle("Aktualizuje existující středisko v číselníku (identifikace dle zkratky)"),
    "Aktualizuje existující středisko v číselníku",
  );
  assert.equal(deriveTitle("Vypíše číselník měn (ISO kódy, země, kurzy). Filtruj dle kódu měny."), "Vypíše číselník měn");
});

test("server reports the package.json version", async () => {
  const { client, server } = await connectInMemory();
  assert.deepEqual(client.getServerVersion(), { name: "money-s3", version: pkg.version });
  await client.close();
  await server.close();
});

// ---------------------------------------------------------------------------
// HTTP session lifecycle
// ---------------------------------------------------------------------------

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0.0.0" } },
};

/** Start the HTTP transport on a free port with a counting server factory. */
async function startHttp(options = {}) {
  const stats = { created: 0, closed: 0, refs: [] };
  const handle = await startHttpTransport(
    () => {
      const s = createMcpServer(fakeClient);
      stats.created++;
      stats.refs.push(new WeakRef(s));
      s.server.onclose = () => stats.closed++;
      return s;
    },
    { port: 0, host: "127.0.0.1", ...options },
  );
  const url = `http://127.0.0.1:${handle.httpServer.address().port}/mcp`;
  return { handle, url, stats };
}

const HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

async function initSession(url, extraHeaders = {}) {
  const res = await fetch(url, { method: "POST", headers: { ...HEADERS, ...extraHeaders }, body: JSON.stringify(INIT) });
  await res.text();
  assert.equal(res.status, 200);
  const id = res.headers.get("mcp-session-id");
  assert.ok(id, "no session id");
  return id;
}

async function deleteSession(url, id) {
  const res = await fetch(url, { method: "DELETE", headers: { "mcp-session-id": id } });
  await res.text();
  return res.status;
}

/** Wait until the server has released every session (closing is asynchronous). */
const sessionsReleased = (handle, count = 0) =>
  waitFor(() => handle.sessionCount() === count, { message: `sessionCount() === ${count}` });

test("DELETE fully releases the session (server + transport closed)", async () => {
  const { handle, url, stats } = await startHttp();
  try {
    const id = await initSession(url);
    assert.equal(handle.sessionCount(), 1);
    assert.equal(await deleteSession(url, id), 200);
    await sessionsReleased(handle);
    await waitFor(() => stats.closed === 1, { message: "server closed" });
    // The session id is gone: the client gets 404 and must re-initialize
    const res = await fetch(url, {
      method: "POST",
      headers: { ...HEADERS, "mcp-session-id": id },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.code, -32001);
  } finally {
    await handle.close();
  }
});

test("idle sessions are closed after the TTL", async () => {
  // TTL generous enough that a slow CI runner cannot expire the first session
  // before the second one exists; then poll until both are gone.
  const { handle, url, stats } = await startHttp({ sessionTtlMs: 1000, cleanupIntervalMs: 50 });
  try {
    await initSession(url);
    await initSession(url);
    assert.equal(handle.sessionCount(), 2);
    const deadline = Date.now() + 10_000;
    while (handle.sessionCount() > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(handle.sessionCount(), 0);
    assert.equal(stats.closed, 2);
  } finally {
    await handle.close();
  }
});

test("requests that do not initialize a session do not leak servers", async () => {
  const { handle, url, stats } = await startHttp();
  try {
    // Non-initialize POST without a session id
    const r1 = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(r1.status, 400);
    await r1.text();
    // GET / DELETE without a session id never create a server
    const r2 = await fetch(url, { method: "GET", headers: { Accept: "text/event-stream" } });
    assert.equal(r2.status, 400);
    await r2.text();
    // Stale session id never creates a server
    const r3 = await fetch(url, {
      method: "POST",
      headers: { ...HEADERS, "mcp-session-id": "00000000-0000-0000-0000-000000000000" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(r3.status, 404);
    await r3.text();
    // The temporary server of the rejected POST is closed asynchronously
    await waitFor(() => stats.closed === 1, { message: "temporary server closed" });
    assert.equal(handle.sessionCount(), 0);
    assert.equal(stats.created, 1);
  } finally {
    await handle.close();
  }
});

test("session limit answers 503 instead of growing without bound", async () => {
  const { handle, url } = await startHttp({ maxSessions: 2 });
  try {
    await initSession(url);
    const second = await initSession(url);
    const res = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(INIT) });
    assert.equal(res.status, 503);
    await res.text();
    await deleteSession(url, second);
    await sessionsReleased(handle, 1);
    await initSession(url); // a slot is free again
    assert.equal(handle.sessionCount(), 2);
  } finally {
    await handle.close();
  }
});

/**
 * Start an initialize POST whose headers are sent at once but whose body waits
 * for `send()`. The server checks the session limit on the headers, so several
 * of these are deterministically "in flight" at the same time.
 */
function heldInitialize(url) {
  const body = JSON.stringify(INIT);
  const result = { status: undefined, sessionId: undefined };
  let req;
  const done = new Promise((resolve, reject) => {
    req = httpRequest(url, {
      method: "POST",
      headers: { ...HEADERS, "Content-Length": Buffer.byteLength(body) },
    });
    req.on("response", (res) => {
      result.status = res.statusCode;
      result.sessionId = res.headers["mcp-session-id"];
      res.resume();
      res.on("end", () => resolve(result));
    });
    req.on("error", reject);
    req.flushHeaders();
  });
  // abort() in a test's `finally` rejects `done` after the test may have
  // stopped listening — never let that become an unhandled rejection (#59)
  done.catch(() => {});
  return { result, done, send: () => req.end(body), abort: () => req.destroy() };
}

test("session limit holds for concurrent initialize requests (#32)", async () => {
  const N = 3;
  const { handle, url, stats } = await startHttp({ maxSessions: N });
  const held = Array.from({ length: N + 1 }, () => heldInitialize(url));
  try {
    // While N initializations are still in progress, the (N+1)-th is refused
    await waitFor(() => held.some((h) => h.result.status !== undefined), { message: "one request answered" });
    const rejected = held.filter((h) => h.result.status !== undefined);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].result.status, 503);
    for (const h of held) h.send();
    const results = await Promise.all(held.map((h) => h.done));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [...Array(N).fill(200), 503]);
    assert.equal(handle.sessionCount(), N);
    // The rejected request never built a server
    assert.equal(stats.created, N);
  } finally {
    for (const h of held) h.abort();
    await handle.close();
  }
});

test("a request that does not initialize a session gives its slot back (#32)", async () => {
  const { handle, url } = await startHttp({ maxSessions: 1 });
  try {
    const bad = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(bad.status, 400);
    await bad.text();
    await initSession(url); // the only slot is free
    assert.equal(handle.sessionCount(), 1);
    const full = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(INIT) });
    assert.equal(full.status, 503);
    await full.text();
  } finally {
    await handle.close();
  }
});

test("an open SSE stream keeps the session alive past the TTL (#32)", async () => {
  const { handle, url } = await startHttp({ sessionTtlMs: 300, cleanupIntervalMs: 20, maxIdleWithStreamMs: 60_000 });
  const stream = new AbortController();
  try {
    const sseId = await initSession(url);
    const sse = await fetch(url, {
      method: "GET",
      headers: { Accept: "text/event-stream", "mcp-session-id": sseId },
      signal: stream.signal,
    });
    assert.equal(sse.status, 200);
    // Control session created after the stream opened: it expires no earlier
    // than the SSE session would without the stream counting as activity
    const controlId = await initSession(url);
    assert.notEqual(controlId, sseId);
    await waitFor(() => handle.sessionCount() === 1, { message: "control session expired" });
    // The remaining session is the one with the open stream and still works
    const res = await fetch(url, {
      method: "POST",
      headers: { ...HEADERS, "mcp-session-id": sseId },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal(res.status, 200);
    await res.text();
    // Once the stream closes, the idle TTL applies again
    stream.abort();
    await sse.body?.cancel().catch(() => {});
    await sessionsReleased(handle);
  } finally {
    stream.abort();
    await handle.close();
  }
});

/**
 * Open a GET SSE stream with node:http. `read: false` pauses the response so
 * the client never reads — a half-open / stuck client. Collects what was read
 * and whether the server closed the stream.
 */
function openSseStream(url, sessionId, { read = true } = {}) {
  const state = { status: undefined, data: "", closed: false, res: undefined };
  const req = httpRequest(url, {
    method: "GET",
    headers: { Accept: "text/event-stream", "mcp-session-id": sessionId },
  });
  const opened = new Promise((resolve, reject) => {
    req.on("response", (res) => {
      state.status = res.statusCode;
      state.res = res;
      res.setEncoding("utf8");
      res.on("data", (chunk) => (state.data += chunk));
      res.on("close", () => (state.closed = true));
      res.on("error", () => {});
      if (!read) res.pause();
      resolve(state);
    });
    req.on("error", (error) => {
      state.closed = true;
      reject(error);
    });
  });
  req.end();
  return { state, opened, abort: () => req.destroy() };
}

test("open SSE streams get a keepalive comment (#32)", async () => {
  const { handle, url } = await startHttp({ sseKeepaliveMs: 20 });
  const id = await initSession(url);
  const sse = openSseStream(url, id);
  try {
    await sse.opened;
    assert.equal(sse.state.status, 200);
    await waitFor(() => (sse.state.data.match(/^:.*\n\n/gm) ?? []).length >= 2, { message: "two keepalive comments" });
    assert.equal(sse.state.closed, false);
  } finally {
    sse.abort();
    await handle.close();
  }
});

test("a half-open client with an open stream is closed after the idle cap (#32)", async () => {
  // The stream never reads; without the cap the session would live forever
  const { handle, url, stats } = await startHttp({
    sessionTtlMs: 200,
    maxIdleWithStreamMs: 800,
    cleanupIntervalMs: 20,
    sseKeepaliveMs: 20,
  });
  const sse = { abort: () => {} };
  try {
    const sseId = await initSession(url);
    Object.assign(sse, openSseStream(url, sseId, { read: false }));
    await sse.opened;
    assert.equal(sse.state.status, 200);
    // Control session created after the stream opened: it expires on the plain
    // TTL, the stream session outlives it (the stream still counts as activity)
    await initSession(url);
    await waitFor(() => handle.sessionCount() === 1, { message: "control session expired" });
    assert.equal(sse.state.closed, false, "stream closed before the cap");
    // …but the cap closes it without any help from the client
    await sessionsReleased(handle);
    await waitFor(() => sse.state.closed, { message: "server closed the stream" });
    assert.equal(stats.closed, 2);
  } finally {
    sse.abort();
    await handle.close();
  }
});

// SSE stream watchdog (#42): the ticks are driven by hand (interval of one
// hour, unref'd), so the tests are exact on any runner — no sleeps.
const WATCHDOG_INTERVAL_MS = 3_600_000;

/** A response stand-in whose drain state the test sets. */
function fakeStreamResponse() {
  const res = new EventEmitter();
  res.writableNeedDrain = false;
  res.destroyed = 0;
  res.destroy = () => {
    res.destroyed++;
  };
  return res;
}

test("SSE watchdog: an undrained write on two consecutive ticks destroys the stream (#42)", () => {
  const res = fakeStreamResponse();
  const dog = watchSseStream(res, WATCHDOG_INTERVAL_MS);
  try {
    dog.tick();
    assert.equal(res.destroyed, 0, "drained stream destroyed");
    res.writableNeedDrain = true;
    dog.tick();
    assert.equal(res.destroyed, 0, "destroyed after a single stalled tick (a slow client gets one interval)");
    dog.tick();
    assert.equal(res.destroyed, 1, "stalled across two ticks, not destroyed");
  } finally {
    dog.stop();
  }
});

test("SSE watchdog: a client that drains between ticks is never destroyed (#42)", () => {
  const res = fakeStreamResponse();
  const dog = watchSseStream(res, WATCHDOG_INTERVAL_MS);
  try {
    for (let i = 0; i < 10; i++) {
      res.writableNeedDrain = i % 2 === 0;
      dog.tick();
    }
    assert.equal(res.destroyed, 0);
  } finally {
    dog.stop();
  }
});

test("SSE watchdog: a write error destroys the response (#42)", () => {
  const res = fakeStreamResponse();
  destroyOnWriteError(res);
  res.emit("error", new Error("EPIPE"));
  assert.equal(res.destroyed, 1);
});

test("SSE watchdog: a real response to a client that does not read is destroyed (#42)", async () => {
  // A real ServerResponse; the raw client socket never reads, so a large write
  // stays buffered (writableNeedDrain) and the watchdog must close the socket.
  let watched;
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // One write far larger than the socket and kernel buffers can take.
    res.write(Buffer.alloc(64 * 1024 * 1024, "x"));
    watched = res;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const socket = netConnect(server.address().port, "127.0.0.1");
  socket.pause();
  socket.on("error", () => {});
  try {
    await once(socket, "connect");
    socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: text/event-stream\r\n\r\n");
    await waitFor(() => watched !== undefined, { message: "response started" });
    assert.equal(watched.writableNeedDrain, true, "write did not back up");
    const closed = once(watched, "close");
    const dog = watchSseStream(watched, WATCHDOG_INTERVAL_MS);
    dog.tick();
    assert.equal(watched.destroyed, false, "destroyed after one tick");
    dog.tick();
    await closed;
    dog.stop();
    assert.equal(watched.destroyed, true);
  } finally {
    socket.destroy();
    server.closeAllConnections?.();
    server.close();
  }
});

test("the idle cap may not be shorter than the session TTL", async () => {
  await assert.rejects(
    startHttp({ sessionTtlMs: 1000, maxIdleWithStreamMs: 500 }),
    /MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES/,
  );
});

test("requestTimeout drops a slow initialize but not a long SSE stream (#32)", async () => {
  // The timeouts leave a normal request a margin of a second (#59): on a busy
  // CI runner a stalled event loop (another session server being built) must
  // not turn an ordinary initialize into a 408. The slow request is still cut
  // by the timeout, and the SSE stream must outlive it by half again.
  const REQUEST_TIMEOUT_MS = 1_500;
  const { handle, url } = await startHttp({
    maxSessions: 2,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    headersTimeoutMs: 1_000,
    sseKeepaliveMs: 50,
  });
  let slow;
  const sse = { abort: () => {} };
  try {
    // The first session is opened before the slowloris exists — nothing races it
    const id = await initSession(url);
    // Slowloris: headers sent, body never — it holds a slot until the timeout.
    // The server reserves the slot synchronously in its request handler, which
    // runs before this listener: once "request" fired, the slot is taken.
    const arrived = once(handle.httpServer, "request");
    slow = heldInitialize(url);
    await arrived;
    const full = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(INIT) });
    assert.equal(full.status, 503, "slow initialize holds the second slot");
    await full.text();
    const outcome = await slow.done.then(
      (r) => r.status,
      () => "connection closed",
    );
    assert.ok(outcome === 408 || outcome === "connection closed", `slow request: ${outcome}`);
    // Its slot is free again
    await waitFor(
      async () => {
        const r = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(INIT) });
        await r.text();
        return r.status === 200;
      },
      { message: "slot released after the request timeout" },
    );

    // A GET SSE stream outlives the request timeout
    Object.assign(sse, openSseStream(url, id));
    await sse.opened;
    const started = Date.now();
    await waitFor(
      () => Date.now() - started > 1.5 * REQUEST_TIMEOUT_MS && (sse.state.data.match(/^:.*\n\n/gm) ?? []).length >= 5,
      { timeout: 10_000, message: "stream alive past 1.5× requestTimeout" },
    );
    assert.equal(sse.state.closed, false);
  } finally {
    slow?.abort();
    sse.abort();
    await handle.close();
  }
});

test("shutdown closes every open session", async () => {
  const { handle, url, stats } = await startHttp();
  await initSession(url);
  await initSession(url);
  await handle.close();
  assert.equal(handle.sessionCount(), 0);
  assert.equal(stats.closed, 2);
});

test("memory: heap returns to baseline after many sessions are closed", async (t) => {
  if (!gc) {
    t.skip(GC_UNAVAILABLE);
    return;
  }
  const { handle, url, stats } = await startHttp({ maxSessions: 1000 });
  try {
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 0));
        gc();
      }
    };
    // Warm up module-level caches so they are not counted as growth
    await deleteSession(url, await initSession(url));
    await settle();
    const baseline = process.memoryUsage().heapUsed;

    const N = 60;
    const ids = [];
    for (let i = 0; i < N; i++) ids.push(await initSession(url));
    assert.equal(handle.sessionCount(), N);
    await settle();
    const peak = process.memoryUsage().heapUsed;

    for (const id of ids) assert.equal(await deleteSession(url, id), 200);
    await sessionsReleased(handle);
    await waitFor(() => stats.closed === stats.created, { message: "every server closed" });
    await settle();
    const after = process.memoryUsage().heapUsed;

    assert.equal(handle.sessionCount(), 0);
    const alive = stats.refs.filter((r) => r.deref() !== undefined).length;
    assert.equal(alive, 0, `${alive} McpServer instances still reachable after DELETE`);
    const perSession = (peak - baseline) / N;
    // Released sessions must give back (almost) everything they took
    assert.ok(
      after - baseline < Math.max(5 * 1024 * 1024, (peak - baseline) * 0.2),
      `heap did not return to baseline: baseline ${baseline}, peak ${peak}, after ${after} (≈${Math.round(perSession / 1024)} KiB/session)`,
    );
  } finally {
    await handle.close();
  }
});

// ---------------------------------------------------------------------------
// Fail-closed binding and DNS rebinding protection (unchanged behaviour)
// ---------------------------------------------------------------------------

test("fail-closed: no token on a non-loopback address refuses to start", () => {
  assert.throws(() => assertSafeBinding("0.0.0.0", undefined), /MCP_AUTH_TOKEN/);
  assert.doesNotThrow(() => assertSafeBinding("0.0.0.0", "secret"));
  assert.doesNotThrow(() => assertSafeBinding("127.0.0.1", undefined));
});

test("loopback mode rejects foreign Host/Origin; token mode requires the bearer token", async () => {
  const open = await startHttp();
  try {
    const bad = await fetch(open.url, {
      method: "POST",
      headers: { ...HEADERS, Origin: "http://evil.example" },
      body: JSON.stringify(INIT),
    });
    assert.equal(bad.status, 403);
    await bad.text();
    assert.equal(open.stats.created, 0);
  } finally {
    await open.handle.close();
  }

  const secured = await startHttp({ authToken: "s3cret" });
  try {
    const noToken = await fetch(secured.url, { method: "POST", headers: HEADERS, body: JSON.stringify(INIT) });
    assert.equal(noToken.status, 401);
    await noToken.text();
    const id = await initSession(secured.url, { Authorization: "Bearer s3cret" });
    assert.ok(id);
  } finally {
    await secured.handle.close();
  }
});
