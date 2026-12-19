// End-to-end tests: the real tool handlers from dist/ run through an in-memory
// MCP client against a fake Money S3 (scripts/fake-money.mjs). All data is
// synthetic; nothing talks to a real Money S3. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { startFake, AGENDA, TOKEN, errorResponse, defaultResponse } from "../scripts/fake-money.mjs";
import { callsFor, validateRequest } from "../scripts/contract-lib.mjs";

let fake;
let tools;

before(async () => {
  fake = await startFake();
  tools = (await fake.client.listTools()).tools;
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content[0].text;
// Update tools read the record first (#5); the write is the mutation request.
const mutationRequest = () => fake.requests.find((req) => /^\s*mutation\b/.test(req.query));

// The tool catalogue snapshot (#31): name → title of every registered tool. It
// is the single place that fixes the number of tools — other tests only check
// "the whole catalogue" (> 150). Titles are derived from the Czech descriptions
// (deriveTitle()), so the snapshot also catches a heuristic that suddenly cuts
// titles differently. After adding a tool or changing a description, review the
// diff of: UPDATE_SNAPSHOTS=1 npm test
const SNAPSHOT_URL = new URL("./tool-titles.snapshot.json", import.meta.url);

test("tool names and titles match the catalogue snapshot", () => {
  const actual = Object.fromEntries([...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => [t.name, t.title]));
  if (process.env.UPDATE_SNAPSHOTS === "1") {
    writeFileSync(SNAPSHOT_URL, `${JSON.stringify(actual, null, 2)}\n`);
    console.error(`UPDATE_SNAPSHOTS=1: snapshot aktualizován (${Object.keys(actual).length} nástrojů), tento běh ho neověřoval — zkontrolujte git diff test/tool-titles.snapshot.json`);
  }
  const expected = JSON.parse(readFileSync(SNAPSHOT_URL, "utf8"));
  const added = Object.keys(actual).filter((n) => !(n in expected));
  const removed = Object.keys(expected).filter((n) => !(n in actual));
  assert.deepEqual({ added, removed }, { added: [], removed: [] }, "tool catalogue changed — run UPDATE_SNAPSHOTS=1 npm test and review the diff");
  assert.deepEqual(actual, expected, "tool titles changed — run UPDATE_SNAPSHOTS=1 npm test and review the diff");
});

test("registers uniquely named tools with Czech descriptions", () => {
  const expectedCount = Object.keys(JSON.parse(readFileSync(SNAPSHOT_URL, "utf8"))).length;
  assert.equal(tools.length, expectedCount);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  for (const t of tools) {
    assert.match(t.name, /^[a-z_]+$/, t.name);
    assert.ok((t.description ?? "").length > 10, `${t.name} has no description`);
    // Czech: at least one diacritic or a common Czech word in the description
    assert.match(t.description, /[áčďéěíňóřšťúůýž]|\b(pro|dle|podle|nebo|a)\b/i, `${t.name}: description is not Czech`);
  }
});

test("every tool succeeds and sends schema-valid requests with auth + agenda headers", async () => {
  for (const tool of tools) {
    for (const { label, args } of callsFor(tool).slice(0, 2)) {
      fake.requests.length = 0;
      fake.m3.setAgendaGuid(AGENDA);
      const r = await fake.call(tool.name, args);
      if (label === "required" && r.isError && fake.requests.length === 0) continue; // refused locally
      assert.ok(!r.isError, `${tool.name} (${label}): ${text(r)}`);
      for (const req of fake.requests) {
        assert.equal(req.method, "POST");
        assert.equal(new URL(req.url).pathname, "/graphql/");
        assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
        if (tool.name !== "list_agendas") assert.ok(req.headers.agendaid, `${tool.name}: AgendaId header missing`);
        assert.deepEqual(validateRequest(req.query, req.variables).errors, [], `${tool.name} (${label})`);
      }
    }
  }
});

test("mutation with isSuccess=false is an error and is not polled", async () => {
  fake.respond = (req) =>
    /mutation/.test(req.query) ? Response.json({ data: { createCentre: { guid: AGENDA, isSuccess: false } } }) : undefined;
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError);
  assert.match(text(r), /nebyl přijat do fronty importu/);
  assert.equal(fake.requests.filter((req) => /importStatus/.test(req.query)).length, 0, "importStatus must not be polled");
  assert.equal(fake.requests.filter((req) => /mutation/.test(req.query)).length, 1);
});

test("import that ends in ERROR is reported as a tool error with stateInfo", async () => {
  fake.respond = (req) =>
    /importStatus/.test(req.query)
      ? Response.json({ data: { importStatus: { guid: AGENDA, state: "ERROR", stateInfo: "Neplatná zkratka" } } })
      : undefined;
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError);
  assert.match(text(r), /Import selhal \(ERROR\): Neplatná zkratka/);
});

test("import that never finishes times out with a check_import_status hint", async () => {
  fake.respond = (req) =>
    /importStatus/.test(req.query)
      ? Response.json({ data: { importStatus: { guid: AGENDA, state: "IN_PROCESS", stateInfo: null } } })
      : undefined;
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError);
  // #2: a timeout is not a failure — the write is still queued; say so and forbid re-sending.
  assert.match(text(r), /nebyl dokončen.*IN_PROCESS.*NEPOSÍLEJ zápis znovu.*check_import_status/s);
  assert.doesNotMatch(text(r), /selhal/);
});

test("GraphQL errors come back as readable Czech tool errors", async () => {
  fake.respond = () => errorResponse("Something broke");
  const r = await fake.call("list_centres", {});
  assert.ok(r.isError);
  assert.match(text(r), /^Chyba: GraphQL chyba: Something broke/);
});

test("401 refreshes the token and retries once", async () => {
  let first = true;
  const tokensBefore = fake.tokenRequests.length;
  fake.respond = () => {
    if (!first) return undefined;
    first = false;
    return new Response("unauthorized", { status: 401 });
  };
  const r = await fake.call("list_centres", {});
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.tokenRequests.length, tokensBefore + 1, "token must be refreshed");
});

test("without an agenda, data tools refuse and list_agendas still works", async () => {
  fake.m3.setAgendaGuid(undefined);
  const r = await fake.call("list_centres", {});
  assert.ok(r.isError);
  assert.match(text(r), /switch_agenda/);
  assert.equal(fake.requests.length, 0);

  const a = await fake.call("list_agendas", {});
  assert.ok(!a.isError, text(a));
  assert.equal(fake.requests.at(-1).headers.agendaid, undefined);
});

test("switch_agenda changes the AgendaId header", async () => {
  const other = "00000000-0000-4000-8000-0000000000dd";
  await fake.call("switch_agenda", { agendaGuid: other });
  await fake.call("list_centres", {});
  assert.equal(fake.requests.at(-1).headers.agendaid, other);
});

// --- Regressions for fields the contract check found broken (#6) ------------

test("order document update identifies by documentNumber and sends no id/year", async () => {
  const r = await fake.call("update_issued_order", { documentNumber: "OBV-1", note: "x" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(mutationRequest().variables.issuedOrder, { documentNumber: "OBV-1", note: "x" });
});

test("order document partnerIco filter resolves the company and filters by company.id (#15)", async () => {
  // The fake answers the company lookup with one synthetic company (id 1);
  // the document query then filters on partnerAddress.company.id, never on
  // the non-existent partnerAddress.identificationNumber.
  const r = await fake.call("list_issued_orders", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 2);
  assert.deepEqual(fake.requests[0].variables.where, { identificationNumber: { eq: "12345678" } });
  assert.deepEqual(fake.requests[1].variables.where, { partnerAddress: { company: { id: { eq: 1 } } } });
  for (const req of fake.requests) assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
});

test("update_wage sends year and month as strings (UpdateWage)", async () => {
  const r = await fake.call("update_wage", { personalNumber: "7", year: 2026, month: 3, note: "x" });
  assert.ok(!r.isError, text(r));
  const { wage } = mutationRequest().variables;
  assert.equal(wage.year, "2026");
  assert.equal(wage.month, "3");
});

test("create_wage sends year and month as numbers (WageInput)", async () => {
  const r = await fake.call("create_wage", { personalNumber: "7", year: 2026, month: 3 });
  assert.ok(!r.isError, text(r));
  const { wage } = mutationRequest().variables;
  assert.strictEqual(wage.year, 2026);
  assert.strictEqual(wage.month, 3);
});

test("in-store document update requires the item list", async () => {
  const r = await fake.call("update_received_slip", { documentNumber: "PR-1" });
  assert.ok(r.isError);
  assert.equal(fake.requests.length, 0);
});

test("codebook enums are validated before sending", async () => {
  const r = await fake.call("create_account_chart", { account: "211", type: "rozvahovy" });
  assert.ok(r.isError);
  assert.equal(fake.requests.length, 0);
  const ok = await fake.call("create_account_chart", { account: "211", type: "BALANCE_SHEET" });
  assert.ok(!ok.isError, text(ok));
});

test("fake answers follow the schema (sanity check of the harness)", async () => {
  const res = defaultResponse('{ importStatus(importGuid: "00000000-0000-4000-8000-000000000001") { guid state } }');
  const body = await res.json();
  assert.equal(body.data.importStatus.state, "OK");
  // The fake transport rejects invalid documents before executing them.
  assert.ok(validateRequest("{ centres { items { nope } } }").errors.length);
  assert.ok(validateRequest("query Q($g: UUID!) { importStatus(importGuid: $g) { state } }", { g: "nope" }).errors.length);
});
