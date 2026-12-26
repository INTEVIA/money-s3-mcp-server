// Issue #25: check_import_status and multi-step tools stay on the agenda of
// the original call. The real tool handlers from dist/ run against the fake
// Money S3 (scripts/fake-money.mjs); all data is synthetic, nothing talks to a
// real Money S3. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { startFake, AGENDA, IMPORT_GUID, defaultResponse } from "../scripts/fake-money.mjs";
import { MoneyS3Client } from "../dist/graphql/client.js";
import { defineTool, pinAgendaPerToolCall } from "../dist/helpers/tool.js";
import { importUnverifiedMessage, pendingStateHint } from "../dist/helpers/import-poller.js";
import { toolMutationResponse } from "../dist/helpers/response.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";

const OTHER_AGENDA = "00000000-0000-4000-8000-0000000000ee";

let fake;

before(async () => {
  fake = await startFake();
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content[0].text;
const isStatus = (req) => /importStatus/.test(req.query);

test("check_import_status with agendaGuid queries that agenda, not the active one", async () => {
  fake.m3.setAgendaGuid(OTHER_AGENDA);
  const r = await fake.call("check_import_status", { guid: IMPORT_GUID, agendaGuid: AGENDA });
  assert.ok(!r.isError, text(r));
  // status + report of the finished import (#75), both in that agenda
  assert.equal(fake.requests.length, 2);
  assert.deepEqual(fake.requests.map((req) => req.headers.agendaid), [AGENDA, AGENDA]);
  assert.equal(JSON.parse(text(r)).agendaGuid, AGENDA);
  // The session's active agenda is untouched
  assert.equal(fake.m3.getAgendaGuid(), OTHER_AGENDA);
});

test("check_import_status without agendaGuid uses the active agenda and names it", async () => {
  const r = await fake.call("check_import_status", { guid: IMPORT_GUID });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests[0].headers.agendaid, AGENDA);
  assert.equal(JSON.parse(text(r)).agendaGuid, AGENDA);
});

test("check_import_status rejects a non-UUID agendaGuid before sending anything", async () => {
  const r = await fake.call("check_import_status", { guid: IMPORT_GUID, agendaGuid: "nope" });
  assert.ok(r.isError);
  assert.equal(fake.requests.length, 0);
});

test("unknown import without agendaGuid hints at the agenda of the write", async () => {
  fake.respond = (req) => (isStatus(req) ? Response.json({ data: { importStatus: null } }) : undefined);
  const r = await fake.call("check_import_status", { guid: IMPORT_GUID });
  assert.ok(r.isError);
  assert.match(text(r), new RegExp(`v agendě ${AGENDA} neexistuje`));
  assert.match(text(r), /zadej její agendaGuid/);

  const pinned = await fake.call("check_import_status", { guid: IMPORT_GUID, agendaGuid: OTHER_AGENDA });
  assert.match(text(pinned), new RegExp(`v agendě ${OTHER_AGENDA} neexistuje`));
  assert.doesNotMatch(text(pinned), /zadej její agendaGuid/);
});

test("a pending import's hint names guid and agendaGuid for check_import_status", async () => {
  fake.respond = (req) =>
    isStatus(req)
      ? Response.json({ data: { importStatus: { guid: IMPORT_GUID, state: "UNPROCESSED", stateInfo: null } } })
      : undefined;
  const r = await fake.call("check_import_status", { guid: IMPORT_GUID, agendaGuid: AGENDA });
  assert.match(JSON.parse(text(r)).hint, new RegExp(`guid: ${IMPORT_GUID} a agendaGuid: ${AGENDA}`));
});

test("a successful write returns the agenda it went to", async () => {
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(!r.isError, text(r));
  assert.equal(JSON.parse(text(r)).agendaGuid, AGENDA);
});

test("a successful update returns the agenda it went to (#36)", async () => {
  const r = await fake.call("update_centre", { shortCut: "S1", name: "Nový název", year: 2026 });
  assert.ok(!r.isError, text(r));
  assert.equal(JSON.parse(text(r)).agendaGuid, AGENDA);
});

// agendaGuid in the success response of the guarded update and delete paths
// (#42): executeGuardedUpdate() and executeGuardedDelete() each resolve the
// agenda themselves. The active agenda is not the default one, so a hard-coded
// or stale agenda would show up in the response or in a request header.
const GUARDED_WRITES = [
  ["update_issued_invoice (executeGuardedUpdate)", "update_issued_invoice", { guid: "00000000-0000-4000-8000-000000000007", description: "Nový popis" }],
  ["delete_issued_invoice (executeGuardedDelete, yearly)", "delete_issued_invoice", { id: 7, year: 2026 }],
  ["delete_company (executeGuardedDelete)", "delete_company", { id: 7 }],
];

for (const [label, name, args] of GUARDED_WRITES) {
  test(`a successful ${label} returns the agenda it went to (#42)`, async () => {
    fake.m3.setAgendaGuid(OTHER_AGENDA);
    const r = await fake.call(name, args);
    assert.ok(!r.isError, text(r));
    const body = JSON.parse(text(r));
    assert.equal(body.success, true);
    assert.equal(body.agendaGuid, OTHER_AGENDA);
    assert.ok(fake.requests.some((req) => /mutation/.test(req.query)), `${name} sent no mutation`);
    for (const req of fake.requests) assert.equal(req.headers.agendaid, OTHER_AGENDA, req.query);
  });
}

test("a rejected write (ERROR) still names guid, state and agendaGuid (#36)", async () => {
  fake.respond = (req) =>
    isStatus(req)
      ? Response.json({ data: { importStatus: { guid: IMPORT_GUID, state: "ERROR", stateInfo: "Neplatná zkratka" } } })
      : undefined;
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError);
  assert.match(text(r), /^Chyba: Import selhal \(ERROR\): Neplatná zkratka/);
  const body = JSON.parse(text(r).slice(text(r).indexOf("{")));
  assert.deepEqual(body, { agendaGuid: AGENDA, guid: IMPORT_GUID, state: "ERROR", stateInfo: "Neplatná zkratka" });
});

for (const [state, extraResult] of [
  ["OK", {}],
  ["ERROR", { stateInfo: "Chyba" }],
  ["TIMEOUT", { stateInfo: "Neověřeno", lastState: "UNPROCESSED" }],
  ["UNKNOWN", { stateInfo: "Neověřeno" }],
]) {
  test(`extra with colliding keys never overrides guid/state (${state}, #36)`, () => {
    const result = { success: state === "OK", state, guid: IMPORT_GUID, ...extraResult };
    const r = toolMutationResponse(result, { guid: "fake", state: "fake", success: false, note: "x" });
    const t = text(r);
    const body = JSON.parse(t.slice(t.indexOf("{")));
    assert.equal(body.guid, IMPORT_GUID);
    assert.equal(body.state, state);
    assert.equal(body.note, "x");
    if (state === "OK") assert.equal(body.success, true);
    if (state === "TIMEOUT") assert.equal(body.lastState, "UNPROCESSED");
  });
}

test("executeMutationWithCheck: agendaGuid in extra never overrides the real agenda (#36)", async () => {
  const client = {
    getAgendaGuid: () => AGENDA,
    async mutate() {
      return { createThing: { guid: IMPORT_GUID, isSuccess: true } };
    },
    async waitForImport(guid) {
      return { success: true, state: "OK", guid };
    },
  };
  const r = await executeMutationWithCheck(client, "mutation { createThing }", {}, "createThing", {
    extra: { agendaGuid: OTHER_AGENDA, guid: "fake" },
  });
  const body = JSON.parse(text(r));
  assert.equal(body.agendaGuid, AGENDA);
  assert.equal(body.guid, IMPORT_GUID);
});

test("a write whose import times out names guid and agendaGuid, even after switch_agenda", async () => {
  fake.respond = (req) => {
    if (/^\s*mutation\b/.test(req.query)) {
      // The agent switches the agenda while the write is still being verified.
      fake.m3.setAgendaGuid(OTHER_AGENDA);
      return undefined;
    }
    return isStatus(req)
      ? Response.json({ data: { importStatus: { guid: IMPORT_GUID, state: "IN_PROCESS", stateInfo: null } } })
      : undefined;
  };
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError);
  assert.match(text(r), /NEPOSÍLEJ zápis znovu/);
  assert.match(text(r), new RegExp(`check_import_status s guid: ${IMPORT_GUID} a agendaGuid: ${AGENDA}`));
  // Every request of the write (mutation + polling) went to the original agenda
  assert.ok(fake.requests.length > 1);
  assert.ok(fake.requests.every((req) => req.headers.agendaid === AGENDA));
});

test("hint helpers include the agenda only when it is known", () => {
  const msg = importUnverifiedMessage(IMPORT_GUID, "timeout", AGENDA);
  assert.match(msg, new RegExp(`v agendě ${AGENDA}`));
  assert.match(msg, new RegExp(`agendaGuid: ${AGENDA}`));
  assert.doesNotMatch(importUnverifiedMessage(IMPORT_GUID, "timeout"), /agendaGuid/);
  assert.match(pendingStateHint("IN_PROCESS", IMPORT_GUID, AGENDA), new RegExp(`agendaGuid: ${AGENDA}`));
  assert.doesNotMatch(pendingStateHint("UNPROCESSED", IMPORT_GUID), /agendaGuid/);
});

test("list_agendas never sends AgendaId, even with an active agenda", async () => {
  const r = await fake.call("list_agendas");
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].headers.agendaid, undefined);
});

test("partner IČO filter stays in one agenda when switch_agenda runs between its steps", async () => {
  fake.respond = (req) => {
    if (!/\bFindCompanyIdsByIco\b/.test(req.query)) return undefined;
    fake.m3.setAgendaGuid(OTHER_AGENDA);
    return defaultResponse(req.query, req.variables, { companies: { totalCount: 1, items: [{ id: 7 }] } });
  };
  const r = await fake.call("list_issued_orders", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests.map((req) => req.headers.agendaid), [AGENDA, AGENDA]);
});

// ── Generic pinning through defineTool (any multi-step tool) ────────────────

function pinnedHarness() {
  const seen = [];
  const fetch = async (_url, init) => {
    seen.push(new Headers(init.headers).get("AgendaId"));
    return Response.json({ data: { years: [] } });
  };
  const config = {
    domain: "fake", clientId: "fake", clientSecret: "fake", appId: "fake",
    agendaGuid: AGENDA, isLocal: false, importPollTimeoutMs: 50, importPollIntervalMs: 10,
    transport: "stdio", port: 0, host: "127.0.0.1", maxPageSize: 50,
  };
  const client = new MoneyS3Client(config, { getToken: async () => "t" }, { fetch });
  const handlers = new Map();
  const server = { registerTool(name, _config, cb) { handlers.set(name, cb); } };
  pinAgendaPerToolCall(server, client);
  return { client, server, handlers, seen };
}

test("defineTool pins the agenda for the whole call of a multi-step tool", async () => {
  const { client, server, handlers, seen } = pinnedHarness();
  defineTool(server, "list_two_steps", "Testovací nástroj se dvěma kroky", { n: z.number().optional() }, async () => {
    await client.query("query { years { id } }");
    client.setAgendaGuid(OTHER_AGENDA); // concurrent switch_agenda in the same session
    await client.query("query { years { id } }");
    return { content: [{ type: "text", text: String(client.getAgendaGuid()) }] };
  });
  const r = await handlers.get("list_two_steps")({});
  assert.deepEqual(seen, [AGENDA, AGENDA]);
  assert.equal(r.content[0].text, AGENDA);
  // After the call the session works with the switched agenda
  await client.query("query { years { id } }");
  assert.equal(seen[2], OTHER_AGENDA);
});

test("concurrent calls of one session each keep the agenda they started with", async () => {
  const { client, server, handlers, seen } = pinnedHarness();
  let release;
  const gate = new Promise((r) => { release = r; });
  defineTool(server, "list_slow", "Testovací pomalý nástroj", {}, async () => {
    await gate;
    await client.query("query { years { id } }");
    return { content: [{ type: "text", text: "ok" }] };
  });
  const first = handlers.get("list_slow")({});
  client.setAgendaGuid(OTHER_AGENDA);
  const second = handlers.get("list_slow")({});
  release();
  await Promise.all([first, second]);
  assert.deepEqual([...seen].sort(), [AGENDA, OTHER_AGENDA].sort());
});

test("switch_agenda itself is not pinned", async () => {
  const { client, server, handlers } = pinnedHarness();
  defineTool(server, "switch_test", "Testovací přepnutí agendy", {}, async () => {
    client.setAgendaGuid(OTHER_AGENDA);
    return { content: [{ type: "text", text: String(client.getAgendaGuid()) }] };
  });
  const r = await handlers.get("switch_test")({});
  assert.equal(r.content[0].text, OTHER_AGENDA);
});

test("an explicit RequestOptions.agendaGuid still wins over the pinned agenda", async () => {
  const { client, seen } = pinnedHarness();
  await client.runWithPinnedAgenda(() => client.query("query { years { id } }", {}, { agendaGuid: OTHER_AGENDA }));
  assert.deepEqual(seen, [OTHER_AGENDA]);
});
