// list_* of codebooks kept per accounting year (#29): an optional `year` filter
// that maps to `where.year.eq`, the "all years without year" note in the
// description, and schema-valid requests (where/order declared in the query,
// sortable fields from the …SortInput). Real handlers from dist/ against the fake
// Money S3 (scripts/fake-money.mjs) — no network, no real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parse } from "graphql";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

/** tool → GraphQL root field of its list query. */
const YEARLY_LISTS = {
  list_centres: "centres",
  list_operations: "operations",
  list_bank_account_cash_boxes: "bankAccountCashBoxes",
  list_account_charts: "accountCharts",
  list_account_assignments_acc: "accountAssignmentAccs",
  list_account_assignments_tr: "accountAssignmentTrs",
  list_account_movements: "accountMovements",
  list_vat_accounting_accs: "vatAccountingAccs",
  list_vat_accounting_trs: "vatAccountingTrs",
};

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

const toolByName = (name) => tools.find((t) => t.name === name);

/** Whether the root field of the request selects `year` on its items. */
function selectsYear(query, root) {
  const op = parse(query).definitions[0];
  const rootField = op.selectionSet.selections.find((s) => s.name.value === root);
  const items = rootField?.selectionSet?.selections.find((s) => s.name.value === "items");
  return Boolean(items?.selectionSet?.selections.some((s) => s.name?.value === "year"));
}

for (const [name, root] of Object.entries(YEARLY_LISTS)) {
  test(`${name}: optional year 1990–2100 and the all-years note`, () => {
    const tool = toolByName(name);
    assert.ok(tool, `${name} is not registered`);
    const year = tool.inputSchema.properties.year;
    assert.ok(year, `${name} has no year parameter`);
    assert.equal(year.type, "integer");
    assert.equal(year.minimum, 1990);
    assert.equal(year.maximum, 2100);
    assert.ok(!(tool.inputSchema.required ?? []).includes("year"), `${name}: year must be optional`);
    assert.match(tool.description, /bez year vrací záznamy všech účetních let/);
  });

  test(`${name}: year goes to where.year.eq, request is schema-valid and selects year`, async () => {
    const r = await fake.call(name, { year: 2025 });
    assert.ok(!r.isError, r.content[0].text);
    assert.equal(fake.requests.length, 1);
    const [req] = fake.requests;
    assert.deepEqual(req.variables.where?.year, { eq: 2025 });
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
    assert.ok(selectsYear(req.query, root), `${name} does not return year`);
  });

  test(`${name}: without year no year filter is sent (all years)`, async () => {
    const r = await fake.call(name, {});
    assert.ok(!r.isError, r.content[0].text);
    const [req] = fake.requests;
    assert.equal(req.variables.where?.year, undefined);
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  });

  test(`${name}: year outside 1990–2100 or fractional is refused locally`, async () => {
    for (const year of [1989, 2101, 2025.5]) {
      fake.requests.length = 0;
      const r = await fake.call(name, { year });
      assert.ok(r.isError, `${name} accepted year ${year}`);
      assert.equal(fake.requests.length, 0);
    }
  });
}

test("list_centres combines shortCut and year filters", async () => {
  await fake.call("list_centres", { shortCut: "STR", year: 2026 });
  assert.deepEqual(fake.requests[0].variables.where, { shortCut: { eq: "STR" }, year: { eq: 2026 } });
});

test("list_account_charts combines account and year filters", async () => {
  await fake.call("list_account_charts", { account: "211", year: 2026 });
  assert.deepEqual(fake.requests[0].variables.where, { account: { eq: "211" }, year: { eq: 2026 } });
});

test("simple accounting lists send the requested order (declared in the query)", async () => {
  for (const sortBy of ["shortCut", "year", "description"]) {
    fake.requests.length = 0;
    await fake.call("list_account_movements", { sortBy, sortDirection: "DESC" });
    const [req] = fake.requests;
    assert.match(req.query, /\$order: \[IAccountMovementSortInput!\]/);
    assert.deepEqual(req.variables.order[0], { [sortBy]: "DESC" });
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  }
  fake.requests.length = 0;
  await fake.call("list_vat_accounting_accs", { sortBy: "type" });
  assert.deepEqual(validateRequest(fake.requests[0].query, fake.requests[0].variables).errors, []);
});

test("list_non_monetary_payments has no year (not kept per year) and sorts by code", async () => {
  const tool = toolByName("list_non_monetary_payments");
  assert.equal(tool.inputSchema.properties.year, undefined);
  const r = await fake.call("list_non_monetary_payments", {});
  assert.ok(!r.isError, r.content[0].text);
  const [req] = fake.requests;
  assert.deepEqual(req.variables.order, [{ code: "ASC" }]);
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
});
