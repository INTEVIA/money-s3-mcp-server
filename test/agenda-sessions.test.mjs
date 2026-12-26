// Issue #1: the active agenda must be scoped to one MCP session.
// Runs the real HTTP transport against a fake Money S3 API (no network access
// outside 127.0.0.1, no real credentials). Requires `npm run build` first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { startHttpTransport } from "../dist/http.js";
import { createMcpServer, createSessionServer, createHttpSessionFactory } from "../dist/server.js";
import { MoneyS3Client } from "../dist/graphql/client.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { waitFor, exposeGc, GC_UNAVAILABLE } from "./support/timing.mjs";

const gc = exposeGc();

const AGENDA_DEFAULT = "00000000-0000-4000-8000-000000000000";
const AGENDA_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENDA_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGENDA_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Minimal valid Config — values are fake, the fake fetch never leaves the process. */
function makeConfig(overrides = {}) {
  return {
    domain: "fake",
    clientId: "fake",
    clientSecret: "fake",
    agendaGuid: undefined,
    username: undefined,
    password: undefined,
    isLocal: false,
    appId: "fake",
    importPollTimeoutMs: 5_000,
    importPollIntervalMs: 10,
    transport: "http",
    port: 0,
    host: "127.0.0.1",
    authToken: undefined,
    legislation: "CZ",
    maxPageSize: 50,
    ...overrides,
  };
}

const fakeAuth = { getToken: async () => "fake-token" };

/**
 * Fake Money S3 GraphQL API. Records every request with the AgendaId header it
 * carried; answers years / createJobOrder / importStatus.
 */
function createFakeMoney({ pendingPolls = 0, jitterMs = 0 } = {}) {
  const requests = [];
  const writes = [];
  const imports = new Map(); // import guid → { agenda, polls }

  const fetch = async (_url, init) => {
    const headers = new Headers(init.headers);
    const agenda = headers.get("AgendaId");
    const body = JSON.parse(init.body);
    const q = body.query;
    requests.push({ agenda, query: q });
    if (jitterMs) {
      // Random latency so requests of different sessions interleave in flight
      await new Promise((r) => setTimeout(r, Math.random() * jitterMs));
    }

    let data;
    if (q.includes("importStatus")) {
      const guid = body.variables.importGuid;
      const entry = imports.get(guid);
      entry.polls.push(agenda);
      const done = entry.polls.length > pendingPolls;
      data = {
        importStatus: { guid, state: done ? "OK" : "IN_PROCESS", stateInfo: null },
      };
    } else if (q.includes("createJobOrder")) {
      const guid = randomUUID();
      imports.set(guid, { agenda, polls: [] });
      writes.push({ agenda, guid, jobOrder: body.variables.jobOrder });
      data = { createJobOrder: { guid, isSuccess: true } };
    } else if (q.includes("years")) {
      // Echo the agenda the request was sent to, so the test sees what it "reads"
      data = { years: [{ id: 1, year: 2026, agenda }] };
    } else {
      data = {};
    }
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  return { fetch, requests, writes, imports };
}

async function connect(port) {
  const client = new Client({ name: "test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
  );
  await client.connect(transport);
  return { client, transport };
}

function text(result) {
  return result.content.map((c) => c.text).join("\n");
}

async function call(client, name, args = {}) {
  return client.callTool({ name, arguments: args });
}

async function currentAgenda(client) {
  const result = await call(client, "get_current_agenda");
  if (result.isError) return undefined;
  return JSON.parse(text(result)).agendaGuid;
}

test("two concurrent sessions each read and write in their own agenda", { timeout: 30_000 }, async (t) => {
  const money = createFakeMoney({ jitterMs: 15 });
  const config = makeConfig();
  const handle = await startHttpTransport(
    () => createSessionServer(config, fakeAuth, { fetch: money.fetch }),
    { port: 0, host: "127.0.0.1" },
  );
  t.after(() => handle.close());

  const a = await connect(handle.port);
  const b = await connect(handle.port);
  t.after(() => a.client.close());
  t.after(() => b.client.close());
  assert.equal(handle.sessionCount(), 2);

  // A selects its agenda, then B selects another one — the scenario from the issue
  assert.equal((await call(a.client, "switch_agenda", { agendaGuid: AGENDA_A })).isError, undefined);
  assert.equal((await call(b.client, "switch_agenda", { agendaGuid: AGENDA_B })).isError, undefined);

  // Each session still sees its own agenda
  assert.equal(await currentAgenda(a.client), AGENDA_A);
  assert.equal(await currentAgenda(b.client), AGENDA_B);

  // Reads go to the session's agenda
  const yearsA = JSON.parse(text(await call(a.client, "list_years")));
  const yearsB = JSON.parse(text(await call(b.client, "list_years")));
  assert.equal(yearsA.items[0].agenda, AGENDA_A);
  assert.equal(yearsB.items[0].agenda, AGENDA_B);

  // Writes go to the session's agenda — interleaved and concurrent
  const results = await Promise.all([
    call(a.client, "create_job_order", { shortCut: "A1" }),
    call(b.client, "create_job_order", { shortCut: "B1" }),
    call(a.client, "create_job_order", { shortCut: "A2" }),
    call(b.client, "create_job_order", { shortCut: "B2" }),
  ]);
  for (const r of results) {
    assert.equal(r.isError, undefined, text(r));
  }

  const byShortCut = Object.fromEntries(
    money.writes.map((w) => [w.jobOrder.shortCut, w.agenda]),
  );
  assert.deepEqual(byShortCut, {
    A1: AGENDA_A,
    A2: AGENDA_A,
    B1: AGENDA_B,
    B2: AGENDA_B,
  });
  // Import polling of each write hit the same agenda as the write itself
  for (const w of money.writes) {
    const { polls } = money.imports.get(w.guid);
    assert.ok(polls.length > 0);
    assert.ok(polls.every((p) => p === w.agenda), `polls ${polls} vs ${w.agenda}`);
  }

  // No data request ever went out without the correct agenda header
  for (const r of money.requests) {
    assert.ok([AGENDA_A, AGENDA_B].includes(r.agenda), `unexpected AgendaId ${r.agenda}`);
  }
});

test("a new session starts with MONEY_S3_AGENDA_GUID, regardless of other sessions", { timeout: 30_000 }, async (t) => {
  const money = createFakeMoney();
  const config = makeConfig({ agendaGuid: AGENDA_DEFAULT });
  const handle = await startHttpTransport(
    () => createSessionServer(config, fakeAuth, { fetch: money.fetch }),
    { port: 0, host: "127.0.0.1" },
  );
  t.after(() => handle.close());

  const a = await connect(handle.port);
  t.after(() => a.client.close());
  assert.equal(await currentAgenda(a.client), AGENDA_DEFAULT);
  await call(a.client, "switch_agenda", { agendaGuid: AGENDA_A });

  const b = await connect(handle.port);
  t.after(() => b.client.close());
  assert.equal(await currentAgenda(b.client), AGENDA_DEFAULT);
  assert.equal(await currentAgenda(a.client), AGENDA_A);

  const years = JSON.parse(text(await call(b.client, "list_years")));
  assert.equal(years.items[0].agenda, AGENDA_DEFAULT);
});

test("a new session without MONEY_S3_AGENDA_GUID has no agenda even if another session switched", { timeout: 30_000 }, async (t) => {
  const money = createFakeMoney();
  const config = makeConfig();
  const handle = await startHttpTransport(
    () => createSessionServer(config, fakeAuth, { fetch: money.fetch }),
    { port: 0, host: "127.0.0.1" },
  );
  t.after(() => handle.close());

  const a = await connect(handle.port);
  t.after(() => a.client.close());
  await call(a.client, "switch_agenda", { agendaGuid: AGENDA_A });

  const b = await connect(handle.port);
  t.after(() => b.client.close());
  assert.equal(await currentAgenda(b.client), undefined);

  const result = await call(b.client, "list_years");
  assert.equal(result.isError, true);
  assert.match(text(result), /Agenda není nastavena/);
  // The refused request never reached Money S3
  assert.equal(money.requests.length, 0);
});

test("switch_agenda during a running write does not redirect the write's import polling", { timeout: 30_000 }, async (t) => {
  const money = createFakeMoney({ pendingPolls: 5 });
  const config = makeConfig({ importPollIntervalMs: 20 });
  const handle = await startHttpTransport(
    () => createSessionServer(config, fakeAuth, { fetch: money.fetch }),
    { port: 0, host: "127.0.0.1" },
  );
  t.after(() => handle.close());

  const a = await connect(handle.port);
  t.after(() => a.client.close());
  await call(a.client, "switch_agenda", { agendaGuid: AGENDA_A });

  const write = call(a.client, "create_job_order", { shortCut: "PIN" });
  // Wait until the mutation reached Money, then switch within the same session
  const writeDeadline = Date.now() + 5_000;
  while (money.writes.length === 0) {
    assert.ok(Date.now() < writeDeadline, "the mutation never reached Money");
    await new Promise((r) => setTimeout(r, 5));
  }
  await call(a.client, "switch_agenda", { agendaGuid: AGENDA_C });
  const result = await write;
  assert.equal(result.isError, undefined, text(result));

  const [w] = money.writes;
  assert.equal(w.agenda, AGENDA_A);
  const { polls } = money.imports.get(w.guid);
  assert.ok(polls.length > 1);
  assert.ok(polls.every((p) => p === AGENDA_A), `polls ${polls}`);
  assert.equal(await currentAgenda(a.client), AGENDA_C);
});

/** Start the HTTP transport with a factory that keeps a WeakRef to every per-session client. */
async function startWithClientRefs(money, transportOptions = {}) {
  const config = makeConfig();
  const refs = [];
  const handle = await startHttpTransport(
    () => {
      // Same as createSessionServer, but keeps a WeakRef to the per-session client
      const client = new MoneyS3Client(config, fakeAuth, { fetch: money.fetch });
      refs.push(new WeakRef(client));
      return createMcpServer(client);
    },
    { port: 0, host: "127.0.0.1", ...transportOptions },
  );
  return { handle, refs };
}

const forceGc = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setImmediate(r));
    gc();
  }
};

/** Wait until the collector has released every per-session client (finalization is asynchronous). */
const clientsReleased = (refs) =>
  waitFor(
    async () => {
      await forceGc();
      return refs.every((r) => r.deref() === undefined);
    },
    { message: `${refs.filter((r) => r.deref() !== undefined).length} of ${refs.length} per-session clients still reachable` },
  );

test("per-session clients are released when sessions are closed by DELETE", { timeout: 30_000 }, async (t) => {
  if (!gc) {
    t.skip(GC_UNAVAILABLE);
    return;
  }
  const money = createFakeMoney();
  // Default idle TTL (30 min): no session can expire while the test uses it.
  const { handle, refs } = await startWithClientRefs(money);
  t.after(() => handle.close());

  // Warm-up round so lazy module state does not count as growth
  {
    const w = await connect(handle.port);
    await w.transport.terminateSession();
    await w.client.close();
  }
  await waitFor(() => handle.sessionCount() === 0, { message: "warm-up session released" });
  await forceGc();
  const baseline = process.memoryUsage().heapUsed;

  const SESSIONS = 40;
  for (let i = 0; i < SESSIONS; i++) {
    const s = await connect(handle.port);
    await call(s.client, "switch_agenda", { agendaGuid: i % 2 ? AGENDA_A : AGENDA_B });
    await call(s.client, "list_years");
    await s.transport.terminateSession(); // DELETE /mcp
    await s.client.close();
  }

  await waitFor(() => handle.sessionCount() === 0, { message: "sessionCount() === 0" });
  await clientsReleased(refs);

  // Heap returns close to the baseline (generous bound; a leak of 40 McpServers
  // with ~190 tools each would be far above it)
  const growth = process.memoryUsage().heapUsed - baseline;
  assert.ok(growth < 8 * 1024 * 1024, `heap grew by ${growth} bytes`);
});

test("an abandoned session is closed by the idle TTL and its client released", { timeout: 30_000 }, async (t) => {
  if (!gc) {
    t.skip(GC_UNAVAILABLE);
    return;
  }
  const money = createFakeMoney();
  // One session only, so nothing else can be swept while it is in use; the TTL
  // only has to outlast the gap between two calls of that one session.
  const { handle, refs } = await startWithClientRefs(money, { sessionTtlMs: 1_000, cleanupIntervalMs: 25 });
  t.after(() => handle.close());

  const s = await connect(handle.port);
  assert.equal((await call(s.client, "switch_agenda", { agendaGuid: AGENDA_A })).isError, undefined);
  assert.equal((await call(s.client, "list_years")).isError, undefined);
  await s.client.close(); // abandoned: no DELETE, only the TTL sweep can end it
  assert.equal(handle.sessionCount(), 1);

  await waitFor(() => handle.sessionCount() === 0, { timeout: 10_000, message: "idle session swept" });
  await clientsReleased(refs);
});

test("many sessions on different agendas, fully concurrent, never cross agendas", { timeout: 30_000 }, async (t) => {
  const money = createFakeMoney({ jitterMs: 10 });
  const config = makeConfig({ agendaGuid: AGENDA_DEFAULT });
  const handle = await startHttpTransport(
    () => createSessionServer(config, fakeAuth, { fetch: money.fetch }),
    { port: 0, host: "127.0.0.1" },
  );
  t.after(() => handle.close());

  const agendas = [AGENDA_A, AGENDA_B, AGENDA_C];
  const sessions = await Promise.all(agendas.map(() => connect(handle.port)));
  t.after(() => Promise.all(sessions.map((s) => s.client.close())));

  // Every session switches and immediately fires reads and writes, all at once,
  // while the others are switching too.
  await Promise.all(
    sessions.map(async (s, i) => {
      await call(s.client, "switch_agenda", { agendaGuid: agendas[i] });
      const results = await Promise.all([
        call(s.client, "list_years"),
        call(s.client, "create_job_order", { shortCut: `S${i}-1` }),
        call(s.client, "list_years"),
        call(s.client, "create_job_order", { shortCut: `S${i}-2` }),
      ]);
      for (const r of results) {
        assert.equal(r.isError, undefined, text(r));
      }
      for (const r of [results[0], results[2]]) {
        assert.equal(JSON.parse(text(r)).items[0].agenda, agendas[i]);
      }
    }),
  );

  assert.equal(money.writes.length, 6);
  for (const w of money.writes) {
    const i = Number(w.jobOrder.shortCut[1]);
    assert.equal(w.agenda, agendas[i], `${w.jobOrder.shortCut} written to ${w.agenda}`);
    assert.ok(money.imports.get(w.guid).polls.every((p) => p === agendas[i]));
  }
  // Nothing went to the default agenda: every session had switched first
  assert.ok(money.requests.every((r) => agendas.includes(r.agenda)));
});

test("HTTP session factory (used by index.ts) creates a client per session, never one shared client", async (t) => {
  // Regression guard for the merge with the SDK refactoring (#7): every call of
  // the factory index.ts hands to startHttpTransport() must build its own
  // MoneyS3Client, so switch_agenda in one session cannot move another one.
  const money = createFakeMoney();
  const factory = createHttpSessionFactory(makeConfig({ agendaGuid: AGENDA_DEFAULT }), fakeAuth, { fetch: money.fetch });
  const connectInMemory = async () => {
    const server = factory();
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    t.after(async () => {
      await client.close();
      await server.close();
    });
    return client;
  };
  const first = await connectInMemory();
  const second = await connectInMemory();
  await call(first, "switch_agenda", { agendaGuid: AGENDA_A });
  assert.equal(await currentAgenda(first), AGENDA_A);
  assert.equal(await currentAgenda(second), AGENDA_DEFAULT);
  const years = JSON.parse(text(await call(second, "list_years")));
  assert.equal(years.items[0].agenda, AGENDA_DEFAULT);
});
