// get_* of invoices and accounting documents by ID (#56). Document IDs repeat
// across accounting years, so an ID without `year` can match several documents.
// The tools must read more than one record with totalCount and refuse an
// ambiguous ID (asking for `year`) instead of returning an arbitrary match that
// an agent would copy into update_* — the update would then modify a document
// of a different year. The real handlers from dist/ run against the fake
// Money S3 (scripts/fake-money.mjs); every request is validated against
// docs/schema.graphql. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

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

function records(root, list, totalCount = list.length) {
  fake.respond = (req) => defaultResponse(req.query, req.variables, { [root]: { totalCount, items: list } });
}

function assertSchemaValid() {
  assert.ok(fake.requests.length > 0, "no request sent");
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

const GETS = [
  { name: "get_issued_invoice", root: "issuedInvoices" },
  { name: "get_received_invoice", root: "receivedInvoices" },
  { name: "get_cash_voucher", root: "cashVouchers" },
  { name: "get_bank_statement", root: "bankStatements" },
  { name: "get_internal_document", root: "internalDocuments" },
  { name: "get_liability", root: "liabilities" },
  { name: "get_receivable", root: "receivables" },
];

for (const g of GETS) {
  test(`${g.name}: an ID repeated across years without year is refused with the candidates`, async () => {
    records(g.root, [
      { id: 42, year: 2025, documentNumber: "D2025-42" },
      { id: 42, year: 2026, documentNumber: "D2026-42" },
    ]);
    const r = await fake.call(g.name, { id: 42 });
    assert.ok(r.isError, `${g.name} returned an arbitrary match: ${text(r)}`);
    assert.match(text(r), /není jednoznačný/);
    assert.match(text(r), /Zadej year/);
    assert.match(text(r), /2025/);
    assert.match(text(r), /2026/);
    assert.match(text(r), /D2025-42/);
    // More than one record is read and the total is selected.
    const req = fake.requests[0];
    assert.ok(req.variables.take >= 2, `${g.name} take ${req.variables.take}`);
    assert.match(req.query, /totalCount/);
    assert.deepEqual(req.variables.where, { id: { eq: 42 } });
    assertSchemaValid();
  });

  test(`${g.name}: totalCount above the read records still counts as ambiguous`, async () => {
    records(g.root, [{ id: 42, year: 2026 }], 3);
    const r = await fake.call(g.name, { id: 42 });
    assert.ok(r.isError);
    assert.match(text(r), /odpovídá 3 /);
  });

  test(`${g.name}: a unique ID (with or without year) returns the document`, async () => {
    records(g.root, [{ id: 42, year: 2026, documentNumber: "D2026-42" }]);
    let r = await fake.call(g.name, { id: 42 });
    assert.ok(!r.isError, text(r));
    assert.equal(JSON.parse(text(r)).documentNumber, "D2026-42");

    fake.requests.length = 0;
    r = await fake.call(g.name, { id: 42, year: 2026 });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(fake.requests[0].variables.where, { id: { eq: 42 }, year: { eq: 2026 } });
    assertSchemaValid();
  });

  test(`${g.name}: a missing document is refused`, async () => {
    records(g.root, [], 0);
    const r = await fake.call(g.name, { id: 42, year: 2026 });
    assert.ok(r.isError);
    assert.match(text(r), /ID 42/);
    assert.match(text(r), /nalezen/);
  });
}

test("descriptions and year parameter of the get_* tools explain the ambiguity", async () => {
  const { tools } = await fake.client.listTools();
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const g of GETS) {
    const tool = byName.get(g.name);
    assert.ok(tool, `${g.name} not registered`);
    assert.match(tool.description, /opakují/, g.name);
    assert.match(tool.inputSchema.properties.year.description, /nejednoznačný/, g.name);
  }
});
