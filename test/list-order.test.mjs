// Stable paging of list_* tools (#37): skip/take without a total order is not
// deterministic — records can repeat or vanish between pages. Every list_* tool
// therefore exposes sortBy/sortDirection and always sends `order`; yearly
// codebooks add their key and `year` as tie-breakers (the same shortcut exists
// once per accounting year). Real handlers from dist/ against the fake Money S3
// (scripts/fake-money.mjs) — no network, no real Money S3. Every list ends with
// a unique key (`id` where the …SortInput has it, #44; `id` + `year` for
// documents, whose IDs repeat across years, #62) so equal values page stably.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { validateRequest, schema } from "../scripts/contract-lib.mjs";
import { parse } from "graphql";
import { buildOrder, DOCUMENT_TIE_BREAKERS } from "../dist/helpers/filters.js";

/** list_* tools that legitimately send no order (the query has no `order` argument). */
const WITHOUT_ORDER = new Set([
  "list_years", // `years` returns a plain array, not a paged collection
]);

/** Yearly codebooks → their record key (tie-breaker before `year`). */
const YEARLY_KEYS = {
  list_centres: "shortCut",
  list_operations: "shortCut",
  list_bank_account_cash_boxes: "shortCut",
  list_account_charts: "account",
  list_account_assignments_acc: "shortCut",
  list_account_assignments_tr: "shortCut",
  list_account_movements: "shortCut",
  list_vat_accounting_accs: "shortCut",
  list_vat_accounting_trs: "shortCut",
  list_job_orders: "shortCut",
  list_numerical_series: "prefix",
};

/** The six tools of registerSimpleListTool() in src/tools/accounting.ts. */
const SIMPLE_LISTS = [
  "list_account_assignments_acc",
  "list_account_assignments_tr",
  "list_account_movements",
  "list_vat_accounting_accs",
  "list_vat_accounting_trs",
  "list_non_monetary_payments",
];

let fake;
let listTools;

before(async () => {
  fake = await startFake();
  listTools = (await fake.client.listTools()).tools.filter((t) => t.name.startsWith("list_"));
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const toolByName = (name) => listTools.find((t) => t.name === name);

/** Calls a list tool and returns its (single) list request. */
async function callList(name, args = {}) {
  fake.requests.length = 0;
  const r = await fake.call(name, args);
  assert.ok(!r.isError, `${name} ${JSON.stringify(args)}: ${r.content[0].text}`);
  assert.ok(fake.requests.length >= 1, `${name} sent no request`);
  return fake.requests[fake.requests.length - 1];
}

test("there are list_* tools to check", () => {
  assert.ok(listTools.length > 50, `only ${listTools.length} list_* tools`);
  for (const name of [...Object.keys(YEARLY_KEYS), ...SIMPLE_LISTS, ...WITHOUT_ORDER]) {
    assert.ok(toolByName(name), `${name} is not registered`);
  }
});

test("every list_* tool exposes sortBy and sortDirection (no list without ordering)", () => {
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    const { sortBy, sortDirection } = tool.inputSchema.properties;
    assert.ok(sortBy?.enum?.length > 0, `${tool.name} has no sortBy enum`);
    assert.ok(sortBy.enum.includes(sortBy.default), `${tool.name}: default sortBy not in the enum`);
    assert.deepEqual(sortDirection?.enum, ["ASC", "DESC"], `${tool.name} has no sortDirection`);
    assert.ok(["ASC", "DESC"].includes(sortDirection.default), `${tool.name}: sortDirection without default`);
  }
});

test("every list_* tool sends a schema-valid order by default", async () => {
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    const req = await callList(tool.name);
    const { sortBy, sortDirection } = tool.inputSchema.properties;
    assert.ok(Array.isArray(req.variables.order) && req.variables.order.length > 0, `${tool.name} sent no order`);
    assert.deepEqual(req.variables.order[0], { [sortBy.default]: sortDirection.default }, tool.name);
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], tool.name);
  }
});

test("every sortBy value of every list_* tool is schema-valid and goes first", async () => {
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    for (const sortBy of tool.inputSchema.properties.sortBy.enum) {
      const req = await callList(tool.name, { sortBy, sortDirection: "DESC" });
      assert.deepEqual(req.variables.order[0], { [sortBy]: "DESC" }, `${tool.name} sortBy=${sortBy}`);
      const fields = req.variables.order.map((o) => Object.keys(o)[0]);
      assert.equal(new Set(fields).size, fields.length, `${tool.name}: duplicate order field ${fields}`);
      assert.deepEqual(validateRequest(req.query, req.variables).errors, [], `${tool.name} sortBy=${sortBy}`);
    }
  }
});

test("all six simple accounting lists send the requested order", async () => {
  for (const name of SIMPLE_LISTS) {
    const tool = toolByName(name);
    for (const sortBy of tool.inputSchema.properties.sortBy.enum) {
      const req = await callList(name, { sortBy, sortDirection: "DESC" });
      assert.match(req.query, /\$order: \[I\w+SortInput!\]/, name);
      assert.deepEqual(req.variables.order[0], { [sortBy]: "DESC" }, `${name} sortBy=${sortBy}`);
      assert.deepEqual(validateRequest(req.query, req.variables).errors, [], `${name} sortBy=${sortBy}`);
    }
  }
});

for (const [name, key] of Object.entries(YEARLY_KEYS)) {
  test(`${name}: default order is ${key} then year (deterministic across years)`, async () => {
    const tool = toolByName(name);
    const req = await callList(name);
    const fields = req.variables.order.map((o) => Object.keys(o)[0]);
    const { sortBy } = tool.inputSchema.properties;
    assert.equal(fields[0], sortBy.default);
    assert.ok(fields.includes(key), `${name}: ${key} missing in order ${fields}`);
    assert.ok(fields.includes("year"), `${name}: year missing in order ${fields}`);
    assert.ok(fields.indexOf(key) < fields.indexOf("year"), `${name}: year must break ties after ${key}`);
  });

  test(`${name}: sortBy=year still breaks ties by ${key}`, async () => {
    const req = await callList(name, { sortBy: "year", sortDirection: "DESC" });
    assert.deepEqual(req.variables.order.slice(0, 2), [{ year: "DESC" }, { [key]: "ASC" }]);
  });
}

test("list_bank_account_cash_boxes and list_account_charts sort by their key by default (#37)", async () => {
  const boxes = await callList("list_bank_account_cash_boxes");
  assert.deepEqual(boxes.variables.order, [{ shortCut: "ASC" }, { year: "ASC" }]);
  const charts = await callList("list_account_charts", { year: 2026 });
  assert.deepEqual(charts.variables.order, [{ account: "ASC" }, { year: "ASC" }]);
  assert.deepEqual(charts.variables.where, { year: { eq: 2026 } });
});

test("list_account_charts describes the yearly key as the account number", () => {
  const { description } = toolByName("list_account_charts");
  assert.match(description, /stejné číslo účtu může být v několika letech/);
  assert.doesNotMatch(description, /stejná zkratka/);
  assert.match(toolByName("list_centres").description, /stejná zkratka může být v několika letech/);
});

test("buildOrder appends tie-breakers ascending, never repeating the primary field", () => {
  assert.deepEqual(buildOrder("shortCut", "DESC"), [{ shortCut: "DESC" }]);
  assert.deepEqual(buildOrder("shortCut", "DESC", ["shortCut", "year"]), [{ shortCut: "DESC" }, { year: "ASC" }]);
  assert.deepEqual(buildOrder("year", "DESC", ["shortCut", "year"]), [{ year: "DESC" }, { shortCut: "ASC" }]);
  assert.deepEqual(buildOrder("name", "ASC", ["id", "id"]), [{ name: "ASC" }, { id: "ASC" }]);
});

// #44: every list_* must end its order with a unique key, otherwise records
// with equal sort values (same date…) repeat or vanish between pages. Lists
// whose …SortInput has `id` must break ties by `id`; the others declare their
// unique key combination here.
const UNIQUE_KEYS = {
  list_agendas: ["folder"],
  list_job_orders: ["shortCut", "year"],
  list_job_order_types: ["shortCut"],
  list_eshops: ["guid"],
  // IActivitySortInput has no id/guid — best effort, documented in the tool description.
  list_activities: ["dateOfStart", "timeOfStart", "documentNumber", "yearFolder", "lastChange"],
  list_currencies: ["code"],
  list_centres: ["shortCut", "year"],
  list_operations: ["shortCut", "year"],
  list_numerical_series: ["prefix", "year", "number", "name"],
  list_bank_account_cash_boxes: ["shortCut", "year"],
  list_vat_classifications: ["shortCut"],
  list_account_charts: ["account", "year"],
  list_countries: ["code"],
  list_constant_symbols: ["code"],
  list_exchange_lists: ["date", "sequence"],
  list_price_levels: ["shortCut"],
  list_vat_purposes: ["shortCut"],
  list_address_keys: ["shortCut"],
  list_shippings: ["shortCut"],
  list_banks: ["code", "shortCut"],
  list_combined_nomenclatures: ["code"],
  list_municipality_postal_codes: ["postalCode", "municipality", "post"],
  list_warehouse_stocks: ["shortCut", "warehouse.id"],
  list_account_assignments_acc: ["shortCut", "year"],
  list_account_assignments_tr: ["shortCut", "year"],
  list_account_movements: ["shortCut", "year"],
  list_vat_accounting_accs: ["shortCut", "type", "year"],
  list_vat_accounting_trs: ["shortCut", "type", "year"],
  list_non_monetary_payments: ["code"],
};

/** Order entry → dotted field path ({ warehouse: { id: "ASC" } } → "warehouse.id"). */
function orderPath(entry) {
  const path = [];
  let cur = entry;
  while (cur && typeof cur === "object") {
    const [key] = Object.keys(cur);
    path.push(key);
    cur = cur[key];
  }
  return path.join(".");
}

test("every list_* tool breaks ties by a unique key for every sortBy value (#44)", async () => {
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    const req = await callList(tool.name);
    const type = schema.getType(req.query.match(/\$order: \[(\w+)!\]/)[1]);
    const hasId = "id" in type.getFields();
    const unique = hasId ? ["id"] : UNIQUE_KEYS[tool.name];
    assert.ok(unique, `${tool.name}: ${type.name} has no id — declare its unique key in UNIQUE_KEYS`);
    if (hasId) assert.equal(UNIQUE_KEYS[tool.name], undefined, `${tool.name}: has id, drop it from UNIQUE_KEYS`);
    for (const sortBy of tool.inputSchema.properties.sortBy.enum) {
      for (const sortDirection of ["ASC", "DESC"]) {
        const r = await callList(tool.name, { sortBy, sortDirection });
        const paths = r.variables.order.map(orderPath);
        for (const key of unique) {
          assert.ok(paths.includes(key), `${tool.name} sortBy=${sortBy}: ${key} missing in order ${paths}`);
        }
        assert.deepEqual(validateRequest(r.query, r.variables).errors, [], `${tool.name} sortBy=${sortBy}`);
      }
    }
  }
});

test("document lists sort by id last when sorting by a non-unique field (#44)", async () => {
  const invoices = await callList("list_issued_invoices", { sortBy: "dateOfIssue", sortDirection: "DESC" });
  assert.deepEqual(invoices.variables.order, [{ dateOfIssue: "DESC" }, { id: "ASC" }, { year: "ASC" }]);
  const xml = await callList("list_xml_transfer_definitions");
  assert.deepEqual(xml.variables.order, [{ shortCut: "ASC" }, { id: "ASC" }]);
  const byId = await callList("list_companies", { sortBy: "id", sortDirection: "DESC" });
  assert.deepEqual(byId.variables.order, [{ id: "DESC" }]);
  const stocks = await callList("list_warehouse_stocks");
  assert.deepEqual(stocks.variables.order.slice(1), [{ shortCut: "ASC" }, { warehouse: { id: "ASC" } }]);
});

test("buildOrder turns a dotted tie-breaker into a nested sub-sort", () => {
  assert.deepEqual(buildOrder("description", "DESC", ["shortCut", "warehouse.id"]), [
    { description: "DESC" },
    { shortCut: "ASC" },
    { warehouse: { id: "ASC" } },
  ]);
  assert.deepEqual(buildOrder("id", "ASC", ["id"]), [{ id: "ASC" }]);
});

// #62: document IDs repeat across accounting years, so `id` alone is not a
// unique key. Every list whose …SortInput has both `id` and `year` breaks ties
// by `id` and then `year` — otherwise two documents with the same id and the
// same sort value (same date, documentNumber repeated across years) page
// nondeterministically when listing without a year filter.
test("document lists break ties by id and then year when the sort input has year (#62)", async () => {
  assert.deepEqual([...DOCUMENT_TIE_BREAKERS], ["id", "year"]);
  const checked = [];
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    const req = await callList(tool.name);
    const type = schema.getType(req.query.match(/\$order: \[(\w+)!\]/)[1]);
    const fields = type.getFields();
    if (!("id" in fields && "year" in fields)) continue;
    checked.push(tool.name);
    for (const sortBy of tool.inputSchema.properties.sortBy.enum) {
      const r = await callList(tool.name, { sortBy, sortDirection: "DESC" });
      const paths = r.variables.order.map(orderPath);
      const expected = [sortBy, ...DOCUMENT_TIE_BREAKERS.filter((f) => f !== sortBy)];
      assert.deepEqual(paths, expected, `${tool.name} sortBy=${sortBy}: order ${paths}`);
    }
  }
  for (const name of ["list_received_orders", "list_repairs", "list_received_slips", "list_production_notes",
    "list_issued_invoices", "list_cash_vouchers", "list_internal_documents", "list_stock_takings"]) {
    assert.ok(checked.includes(name), `${name} not covered (${checked})`);
  }
});

test("list_received_orders by dateOfIssue: id then year after the primary field (#62)", async () => {
  const r = await callList("list_received_orders", { sortBy: "dateOfIssue", sortDirection: "DESC" });
  assert.deepEqual(r.variables.order, [{ dateOfIssue: "DESC" }, { id: "ASC" }, { year: "ASC" }]);
  const byYear = await callList("list_journal_accs", { sortBy: "year", sortDirection: "DESC" });
  assert.deepEqual(byYear.variables.order, [{ year: "DESC" }, { id: "ASC" }]);
});

/** Field names selected directly under `items { … }` of the query's collection. */
function itemsSelection(query) {
  const op = parse(query).definitions[0];
  const root = op.selectionSet.selections[0];
  const items = root.selectionSet?.selections.find((s) => s.name?.value === "items");
  return { root: root.name.value, fields: new Set(items?.selectionSet.selections.map((s) => s.name.value) ?? []) };
}

// #62: get_*/delete_* need `year` to tell apart a document whose id or number
// repeats across years — so every list whose records have `year` must return it.
test("every list_* tool whose records have year selects year (#62)", async () => {
  const queryFields = schema.getQueryType().getFields();
  const checked = [];
  for (const tool of listTools) {
    if (WITHOUT_ORDER.has(tool.name)) continue;
    const req = await callList(tool.name);
    const { root, fields } = itemsSelection(req.query);
    const collection = queryFields[root];
    if (!collection) continue;
    let ctype = collection.type;
    while (ctype.ofType) ctype = ctype.ofType;
    const itemsField = ctype.getFields?.().items;
    if (!itemsField) continue;
    let node = itemsField.type;
    while (node.ofType) node = node.ofType;
    if (!node.getFields || !("year" in node.getFields())) continue;
    checked.push(tool.name);
    assert.ok(fields.has("year"), `${tool.name}: ${node.name} has year, but the list does not select it`);
  }
  for (const name of ["list_received_orders", "list_issued_inquiries", "list_services", "list_repairs",
    "list_received_slips", "list_issued_slips", "list_sale_slips", "list_transfer_notes",
    "list_received_delivery_notes", "list_issued_delivery_notes", "list_production_notes",
    "list_numerical_series"]) {
    assert.ok(checked.includes(name), `${name} not covered (${checked})`);
  }
});
