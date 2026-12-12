// MCP SDK integration tests (issue #7): registerTool + annotations, server
// version and the HTTP session lifecycle (DELETE, TTL, stale sessions, limit,
// memory release). Runs against dist/ (`npm test` builds first). Nothing here
// talks to Money S3 — the tools are only listed, never called.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/server.js";
import { startHttpTransport, assertSafeBinding } from "../dist/http.js";
import { toolKind, deriveTitle, TOOL_ANNOTATIONS } from "../dist/helpers/tool.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");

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

  assert.ok(tools.length >= 180, `expected the full tool catalogue, got ${tools.length}`);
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

const tick = () => new Promise((r) => setTimeout(r, 20));

test("DELETE fully releases the session (server + transport closed)", async () => {
  const { handle, url, stats } = await startHttp();
  try {
    const id = await initSession(url);
    assert.equal(handle.sessionCount(), 1);
    assert.equal(await deleteSession(url, id), 200);
    await tick();
    assert.equal(handle.sessionCount(), 0);
    assert.equal(stats.closed, 1);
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
    await tick();
    assert.equal(handle.sessionCount(), 0);
    assert.equal(stats.created, 1);
    assert.equal(stats.closed, 1);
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
    await tick();
    await initSession(url); // a slot is free again
    assert.equal(handle.sessionCount(), 2);
  } finally {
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

test("memory: heap returns to baseline after many sessions are closed", async () => {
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
    await tick();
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
