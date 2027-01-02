// get_* that look one record up by a key (#58): never `take: 1` + `items[0]`.
//  - get_job_order: job orders are kept per accounting year and the shortcut
//    repeats across years — without `year` a shortcut found in several years
//    is refused with the candidates; with `year` the filter carries it.
//  - get_company / get_article / get_warehouse_stock / get_employee: the ID is
//    unique by the schema (no `year`), two records are read anyway and more
//    than one match is refused.
//  - a key given with `year` that exists only in another year: the refusal
//    names the year(s) where it exists (also for invoices / accounting
//    documents, #56, and order / in-store documents, #20).
//  - get_issued_invoice / get_received_invoice: cut items carry the notice
//    that forbids using them for update_* (DETAIL_ITEMS_TRUNCATED_HINT).
// The real handlers from dist/ run against the fake Money S3
// (scripts/fake-money.mjs); every request is validated against
// docs/schema.graphql. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";
import { waitFor } from "./support/timing.mjs";

const response = await import(new URL("../dist/helpers/response.js", import.meta.url));
const { setMaxOutputChars, DEFAULT_MAX_OUTPUT_CHARS } = response;
const { OTHER_YEARS_UNCHECKED_HINT } = await import(new URL("../dist/helpers/document-detail.js", import.meta.url));
const { CALL_CANCELLED_READ_MESSAGE } = await import(new URL("../dist/helpers/cancellation.js", import.meta.url));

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
afterEach(() => setMaxOutputChars(DEFAULT_MAX_OUTPUT_CHARS));

const text = (r) => r.content[0].text;

/** Answer every query of `root` with the records matching `where.year` (when filtered). */
function records(root, list, totalCount) {
  fake.respond = (req) => {
    const year = req.variables?.where?.year?.eq;
    const matching = year === undefined ? list : list.filter((r) => r.year === year);
    return defaultResponse(req.query, req.variables, {
      [root]: { totalCount: totalCount ?? matching.length, items: matching.slice(0, req.variables?.take ?? matching.length) },
    });
  };
}

function assertSchemaValid() {
  assert.ok(fake.requests.length > 0, "no request sent");
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

// ---------------------------------------------------------------------------
// get_job_order
// ---------------------------------------------------------------------------

test("get_job_order: a shortcut repeated across years without year is refused with the candidates", async () => {
  records("jobOrders", [
    { id: 1, year: 2025, shortCut: "Z1", name: "Stavba 2025" },
    { id: 7, year: 2026, shortCut: "Z1", name: "Stavba 2026" },
  ]);
  const r = await fake.call("get_job_order", { shortCut: "Z1" });
  assert.ok(r.isError, `an arbitrary job order returned: ${text(r)}`);
  assert.match(text(r), /není jednoznačná/);
  assert.match(text(r), /Zadej year \(např\. 2025 nebo 2026\)/);
  assert.match(text(r), /Stavba 2025/);
  const req = fake.requests[0];
  assert.ok(req.variables.take >= 2, `take ${req.variables.take}`);
  assert.match(req.query, /totalCount/);
  assert.deepEqual(req.variables.where, { shortCut: { eq: "Z1" } });
  assertSchemaValid();
});

test("get_job_order: with year the filter carries it and the job order of that year is returned", async () => {
  records("jobOrders", [
    { id: 1, year: 2025, shortCut: "Z1", name: "Stavba 2025" },
    { id: 7, year: 2026, shortCut: "Z1", name: "Stavba 2026" },
  ]);
  const r = await fake.call("get_job_order", { shortCut: "Z1", year: 2026 });
  assert.ok(!r.isError, text(r));
  assert.equal(JSON.parse(text(r)).name, "Stavba 2026");
  assert.deepEqual(fake.requests[0].variables.where, { shortCut: { eq: "Z1" }, year: { eq: 2026 } });
  assertSchemaValid();
});

test("get_job_order: a shortcut found in one year only is returned without year", async () => {
  records("jobOrders", [{ id: 7, year: 2026, shortCut: "Z1", name: "Stavba" }]);
  const r = await fake.call("get_job_order", { shortCut: "Z1" });
  assert.ok(!r.isError, text(r));
  assert.equal(JSON.parse(text(r)).id, 7);
});

test("get_job_order: a shortcut given with a year it does not exist in names the years it exists in", async () => {
  records("jobOrders", [
    { id: 1, year: 2024, shortCut: "Z1" },
    { id: 7, year: 2025, shortCut: "Z1" },
  ]);
  const r = await fake.call("get_job_order", { shortCut: "Z1", year: 2026 });
  assert.ok(r.isError);
  assert.match(text(r), /nebyla nalezena/);
  assert.match(text(r), /V roce 2026 neexistuje, existuje ale v letech 2024, 2025/);
  assert.match(text(r), /zadej správný year \(2024 nebo 2025\), nebo year vynech/);
  assert.deepEqual(fake.requests[1].variables.where, { shortCut: { eq: "Z1" } });
  assertSchemaValid();
});

test("get_job_order: a shortcut missing in every year is refused without a year hint", async () => {
  records("jobOrders", []);
  const r = await fake.call("get_job_order", { shortCut: "Z9", year: 2026 });
  assert.ok(r.isError);
  assert.match(text(r), /nebyla nalezena/);
  assert.doesNotMatch(text(r), /existuje ale/);
});

test("get_job_order: the year parameter is described", async () => {
  const { tools } = await fake.client.listTools();
  const tool = tools.find((t) => t.name === "get_job_order");
  assert.match(tool.description, /opakuje/);
  assert.match(tool.inputSchema.properties.year.description, /nejednoznačnou/);
  assert.equal(tool.inputSchema.properties.year.minimum, 1990);
});

// ---------------------------------------------------------------------------
// get_* by an ID unique in the agenda
// ---------------------------------------------------------------------------

const BY_ID = [
  { name: "get_company", root: "companies" },
  { name: "get_article", root: "articles" },
  { name: "get_warehouse_stock", root: "warehouseStocks" },
  { name: "get_employee", root: "employees" },
];

for (const g of BY_ID) {
  test(`${g.name}: reads two records with totalCount and refuses more than one match`, async () => {
    records(g.root, [{ id: 42 }, { id: 42 }]);
    const r = await fake.call(g.name, { id: 42 });
    assert.ok(r.isError, `${g.name} returned an arbitrary match: ${text(r)}`);
    assert.match(text(r), /ID 42 odpovídá 2 .* není jednoznačný/);
    const req = fake.requests[0];
    assert.ok(req.variables.take >= 2, `${g.name} take ${req.variables.take}`);
    assert.match(req.query, /totalCount/);
    assert.deepEqual(req.variables.where, { id: { eq: 42 } });
    assertSchemaValid();
  });

  test(`${g.name}: a unique ID returns the record, a missing one is refused`, async () => {
    records(g.root, [{ id: 42 }]);
    const r = await fake.call(g.name, { id: 42 });
    assert.ok(!r.isError, text(r));
    assert.equal(JSON.parse(text(r)).id, 42);

    records(g.root, []);
    const missing = await fake.call(g.name, { id: 43 });
    assert.ok(missing.isError);
    assert.match(text(missing), /ID 43/);
  });
}

// ---------------------------------------------------------------------------
// A key given with year that exists in another year (documents)
// ---------------------------------------------------------------------------

for (const g of [
  { name: "get_issued_invoice", root: "issuedInvoices", args: { id: 42 } },
  { name: "get_cash_voucher", root: "cashVouchers", args: { id: 42 } },
  { name: "get_received_order", root: "receivedOrders", args: { documentNumber: "OP1" } },
  { name: "get_received_slip", root: "receivedSlips", args: { documentNumber: "OP1" } },
]) {
  test(`${g.name}: a document given with a year it does not exist in names the year it exists in`, async () => {
    records(g.root, [{ id: 42, year: 2025, documentNumber: "OP1" }]);
    const r = await fake.call(g.name, { ...g.args, year: 2026 });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /nalezen/);
    assert.match(text(r), /V roce 2026 neexistuje, existuje ale v roce 2025 – zadej správný year \(2025\), nebo year vynech/);
    assertLightOtherYearsQuery(g.root);
    assertSchemaValid();
  });

  test(`${g.name}: a failed read of the other years keeps „not found“ and says the years were not checked (#59)`, async () => {
    fake.respond = (req) => {
      if (/OtherYears_/.test(req.query)) throw new Error("fetch failed");
      return defaultResponse(req.query, req.variables, { [g.root]: { totalCount: 0, items: [] } });
    };
    const r = await fake.call(g.name, { ...g.args, year: 2026 });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /nalezen/);
    assert.ok(text(r).includes(OTHER_YEARS_UNCHECKED_HINT), text(r));
    assert.doesNotMatch(text(r), /fetch failed/);
  });
}

/**
 * The second read (#59) asks only for `totalCount items { id year }` of the
 * same root — no header, no items of the documents.
 */
function assertLightOtherYearsQuery(root) {
  const hint = fake.requests.filter((req) => /OtherYears_/.test(req.query));
  assert.equal(hint.length, 1, "one read of the other years");
  const query = hint[0].query.replace(/\s+/g, " ");
  assert.match(query, new RegExp(`query OtherYears_${root}\\b`));
  assert.match(query, new RegExp(`${root}\\([^)]*\\) \\{ totalCount items \\{ id year \\} \\}`), query);
  assert.ok(!/\.\.\.|fragment/.test(query), `fragments in ${query}`);
  assert.equal(hint[0].variables.where.year, undefined);
}

test("get_job_order: the other years are read by the lightweight query (#59)", async () => {
  records("jobOrders", [{ id: 1, year: 2025, shortCut: "Z1" }]);
  const r = await fake.call("get_job_order", { shortCut: "Z1", year: 2026 });
  assert.ok(r.isError);
  assertLightOtherYearsQuery("jobOrders");
  assertSchemaValid();
});

test("get_job_order: a failed read of the other years keeps „not found“ (#59)", async () => {
  fake.respond = (req) => {
    if (/OtherYears_/.test(req.query)) throw new Error("fetch failed");
    return defaultResponse(req.query, req.variables, { jobOrders: { totalCount: 0, items: [] } });
  };
  const r = await fake.call("get_job_order", { shortCut: "Z1", year: 2026 });
  assert.ok(r.isError);
  assert.equal(text(r), `Chyba: Zakázka se zkratkou 'Z1' v roce 2026 nebyla nalezena.${OTHER_YEARS_UNCHECKED_HINT}`);
});

test("get_job_order: a call cancelled before the other years are read stays cancelled (#59)", async () => {
  let release;
  const opened = new Promise((r) => {
    release = r;
  });
  let reached = false;
  fake.respond = async (req) => {
    if (/GetJobOrder/.test(req.query)) {
      reached = true;
      await opened;
      return defaultResponse(req.query, req.variables, { jobOrders: { totalCount: 0, items: [] } });
    }
    return undefined;
  };
  // defineTool() runs every handler through runWithPinnedAgenda() (#25): capture its promise
  const original = fake.m3.runWithPinnedAgenda;
  let handler;
  fake.m3.runWithPinnedAgenda = function (fn) {
    fake.m3.runWithPinnedAgenda = original;
    handler = original.call(this, fn);
    return handler;
  };
  const controller = new AbortController();
  const call = fake.client.callTool({ name: "get_job_order", arguments: { shortCut: "Z1", year: 2026 } }, undefined, {
    signal: controller.signal,
  });
  await waitFor(() => reached, { message: "detail query sent" });
  controller.abort("agent zrušil volání");
  await assert.rejects(call);
  release();
  const result = await handler;
  assert.ok(result.isError);
  assert.equal(text(result), `Chyba: ${CALL_CANCELLED_READ_MESSAGE}`);
  assert.equal(fake.requests.filter((req) => /OtherYears_/.test(req.query)).length, 0, "no read after the cancel");
});

test("get_job_order: the candidates of an ambiguous shortcut are listed by candidate() (#59)", async () => {
  records("jobOrders", [
    { id: 1, year: 2025, shortCut: "Z1", name: "A", note: "interní" },
    { id: 7, year: 2026, shortCut: "Z1", name: "B", note: "interní" },
  ]);
  const r = await fake.call("get_job_order", { shortCut: "Z1" });
  assert.ok(r.isError);
  assert.match(text(r), /Nalezené: \[\{"id":1,"year":2025,"shortCut":"Z1","name":"A"\},\{"id":7,"year":2026,"shortCut":"Z1","name":"B"\}\]/);
});

// ---------------------------------------------------------------------------
// Invoices: cut items carry the notice (#58)
// ---------------------------------------------------------------------------

for (const g of [
  { name: "get_issued_invoice", root: "issuedInvoices" },
  { name: "get_received_invoice", root: "receivedInvoices" },
]) {
  test(`${g.name}: over the output limit the items are cut with a notice forbidding their use for update_*`, async () => {
    setMaxOutputChars(5_000);
    const items = Array.from({ length: 60 }, (_, i) => ({ description: `Položka ${i + 1} ${"x".repeat(80)}`, amount: 1 }));
    records(g.root, [{ id: 42, year: 2026, items }]);
    const r = await fake.call(g.name, { id: 42 });
    assert.ok(!r.isError, text(r));
    const doc = JSON.parse(text(r));
    assert.ok(doc.items.length < 60);
    assert.match(doc.outputTruncated.message, /NEÚPLNÉ/);
    assert.match(doc.outputTruncated.message, /update_\*/);
  });
}
