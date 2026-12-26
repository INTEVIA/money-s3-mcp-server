// Document detail with items (#20): get_* of order documents, in-store
// documents and stock-taking documents return the header with ALL items, so the
// agent can read them before update_* replaces the items as a whole. The real
// tool handlers from dist/ run against the fake Money S3
// (scripts/fake-money.mjs); every request is validated — document AND
// variables — against docs/schema.graphql. All data is synthetic; nothing
// talks to a real Money S3. Run with `npm test`.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const response = await import(new URL("../dist/helpers/response.js", import.meta.url));
const { setMaxOutputChars, DEFAULT_MAX_OUTPUT_CHARS } = response;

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
const data = (r) => JSON.parse(text(r));

function assertSchemaValid() {
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

/** Answer the detail query with the given records (raw values, the rest is mocked). */
function records(root, list, totalCount = list.length) {
  fake.respond = (req) => defaultResponse(req.query, req.variables, { [root]: { totalCount, items: list } });
}

const ORDER_GETS = [
  { name: "get_received_order", root: "receivedOrders", update: "update_received_order" },
  { name: "get_issued_order", root: "issuedOrders", update: "update_issued_order" },
  { name: "get_received_offer", root: "receivedOffers", update: "update_received_offer" },
  { name: "get_issued_offer", root: "issuedOffers", update: "update_issued_offer" },
  { name: "get_received_inquiry", root: "receivedInquiries", update: "update_received_inquiry" },
  { name: "get_issued_inquiry", root: "issuedInquiries", update: "update_issued_inquiry" },
];

const IN_STORE_GETS = [
  { name: "get_received_slip", root: "receivedSlips", update: "update_received_slip", itemsFrom: "create_received_slip" },
  { name: "get_issued_slip", root: "issuedSlips", update: "update_issued_slip", itemsFrom: "create_issued_slip" },
  { name: "get_sale_slip", root: "saleSlips", update: "update_sale_slip", itemsFrom: "create_sale_slip" },
  { name: "get_transfer_note", root: "transferNotes", update: "update_transfer_note", itemsFrom: "create_transfer_note" },
  { name: "get_received_delivery_note", root: "receivedDeliveryNotes", update: "update_received_delivery_note", itemsFrom: "create_received_delivery_note" },
  { name: "get_issued_delivery_note", root: "issuedDeliveryNotes", update: "update_issued_delivery_note", itemsFrom: "create_issued_delivery_note" },
];

const orderItem = (n) => ({
  description: `Položka ${n}`,
  amount: n,
  unitPriceHc: 100 * n,
  vatRate: 21,
  priceType: "WITHOUT_VAT",
  discountPercentage: 5,
  centre: { shortCut: "STR1", name: "Středisko" },
  jobOrder: { shortCut: "ZAK1", name: "Zakázka" },
  operation: { shortCut: "CIN1", name: "Činnost" },
  warehouse: { id: 1, name: "Hlavní", code: "HL" },
  article: { id: 7, guid: "00000000-0000-4000-8000-000000000007", description: "Artikl", shortcut: "ART" },
});

/**
 * Item parameters of an update_* tool that get_* cannot return: stock item
 * `purchasePrice` has no output field on IStockItem (documented in both tool
 * descriptions and CLAUDE.md).
 */
const NOT_READABLE_ITEM_PARAMS = new Set(["purchasePrice"]);

/**
 * Reference parameters of item inputs → the path of the value in the get_*
 * item (warehouseCode → warehouse.code, articleGuid → article.guid,
 * centreShortCut → centre.shortCut, …). Any other parameter is a plain field.
 */
const REF_SUFFIXES = [
  ["ShortCut", "shortCut"],
  ["Code", "code"],
  ["Guid", "guid"],
];

function itemPathFor(param) {
  for (const [suffix, field] of REF_SUFFIXES) {
    if (param.endsWith(suffix) && param.length > suffix.length) {
      return [param.slice(0, -suffix.length), field];
    }
  }
  return [param];
}

let toolList;
/** Item parameters of `update` from tools/list, each with its path in the get_* item. */
async function updateItemFields(update) {
  toolList ??= (await fake.client.listTools()).tools;
  const tool = toolList.find((t) => t.name === update);
  assert.ok(tool, `${update} not registered`);
  const items = tool.inputSchema.properties.items;
  const props = (items?.items ?? items?.anyOf?.find((a) => a.items)?.items)?.properties;
  assert.ok(props && Object.keys(props).length > 5, `${update}: item schema not found in inputSchema`);
  return Object.keys(props)
    .filter((param) => !NOT_READABLE_ITEM_PARAMS.has(param))
    .map((param) => ({ param, path: itemPathFor(param) }));
}

test("item field mapping: reference parameters map to their get_* field (#42)", () => {
  assert.deepEqual(itemPathFor("warehouseCode"), ["warehouse", "code"]);
  assert.deepEqual(itemPathFor("articleGuid"), ["article", "guid"]);
  assert.deepEqual(itemPathFor("centreShortCut"), ["centre", "shortCut"]);
  assert.deepEqual(itemPathFor("jobOrderShortCut"), ["jobOrder", "shortCut"]);
  assert.deepEqual(itemPathFor("operationShortCut"), ["operation", "shortCut"]);
  assert.deepEqual(itemPathFor("shortCut"), ["shortCut"]);
  assert.deepEqual(itemPathFor("amountUnit"), ["amountUnit"]);
});

const DOCUMENT_GETS = [
  ...ORDER_GETS.map((g) => ({ ...g, itemsKey: "items" })),
  ...IN_STORE_GETS.map((g) => ({ ...g, itemsKey: "stockItems" })),
];

for (const g of DOCUMENT_GETS) {
  test(`${g.name}: by documentNumber returns header and all items, request is schema-valid`, async () => {
    records(g.root, [{ id: 5, year: 2026, documentNumber: "D001", [g.itemsKey]: [orderItem(1), orderItem(2)] }]);
    const r = await fake.call(g.name, { documentNumber: " D001 " });
    assert.ok(!r.isError, text(r));
    const doc = data(r);
    assert.equal(doc.documentNumber, "D001");
    assert.equal(doc[g.itemsKey].length, 2);
    assert.equal(doc[g.itemsKey][1].unitPriceHc, 200);
    assert.equal(doc[g.itemsKey][0].vatRate, 21);
    assert.equal(doc[g.itemsKey][0].centre.shortCut, "STR1");
    assert.equal(doc.outputTruncated, undefined);
    assert.equal(fake.requests.length, 1);
    const [req] = fake.requests;
    assert.match(req.query, new RegExp(`\\b${g.root}\\(`));
    assert.deepEqual(req.variables.where, { documentNumber: { eq: "D001" } });
    assert.equal(req.variables.take, 2);
    assert.equal(req.headers.agendaid, AGENDA);
    assertSchemaValid();
  });

  test(`${g.name}: the default (mocked) answer selects every item field the update needs`, async () => {
    // The fields come from the published inputSchema of update_* (#42), so a
    // new item field of the update cannot be forgotten in the get_* selection.
    // In-store update_* take no items (#24): the items of a copy go to create_*.
    const expected = await updateItemFields(g.itemsFrom ?? g.update);
    const r = await fake.call(g.name, { id: 5, year: 2026 });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(fake.requests[0].variables.where, { id: { eq: 5 }, year: { eq: 2026 } });
    const item = data(r)[g.itemsKey][0];
    for (const { param, path } of expected) {
      let value = item;
      for (const key of path) value = value?.[key];
      assert.ok(value !== undefined, `${g.name}: item field ${path.join(".")} (for ${g.update} items[].${param}) missing`);
    }
    assertSchemaValid();
  });

  test(`${g.name}: missing or blank key is refused without a request`, async () => {
    for (const args of [{}, { documentNumber: "   " }, { year: 2026 }]) {
      const r = await fake.call(g.name, args);
      assert.ok(r.isError, JSON.stringify(args));
      assert.match(text(r), /^Chyba: /);
    }
    assert.equal(fake.requests.length, 0);
  });

  test(`${g.name}: unknown document is a Czech error`, async () => {
    records(g.root, []);
    const r = await fake.call(g.name, { documentNumber: "NENI" });
    assert.ok(r.isError);
    assert.match(text(r), /nebyl nalezen/);
    assert.match(text(r), /NENI/);
  });

  test(`${g.name}: a document number repeated across years is refused with the candidates`, async () => {
    records(g.root, [
      { id: 5, year: 2025, documentNumber: "D001" },
      { id: 9, year: 2026, documentNumber: "D001" },
    ]);
    const r = await fake.call(g.name, { documentNumber: "D001" });
    assert.ok(r.isError);
    assert.match(text(r), /není jednoznačný/);
    assert.match(text(r), /year/);
    assert.match(text(r), /"year":2025/);
    assert.match(text(r), /"id":9/);
  });

  test(`${g.name}: over the output limit the items are cut with a notice forbidding their use for ${g.update}`, async () => {
    setMaxOutputChars(5_000);
    const items = Array.from({ length: 60 }, (_, i) => orderItem(i + 1));
    records(g.root, [{ id: 5, year: 2026, documentNumber: "D001", [g.itemsKey]: items }]);
    const r = await fake.call(g.name, { documentNumber: "D001" });
    assert.ok(!r.isError, text(r));
    assert.ok(text(r).length <= 5_000);
    const doc = data(r);
    assert.ok(doc[g.itemsKey].length < 60);
    assert.equal(doc.outputTruncated.fields[g.itemsKey].totalCount, 60);
    assert.match(doc.outputTruncated.message, /NEÚPLNÉ/);
    assert.match(doc.outputTruncated.message, /update_\*/);
  });
}

test("get_stock_taking_document: returns the counted items, key = stockTakingId + stockTakingDocumentId", async () => {
  records("stockTakingDocuments", [
    {
      id: 3,
      stockTakingId: 11,
      stockTakingDocumentId: 2,
      year: 2026,
      items: [
        { description: "Šroub", inventoryAmount: 12 },
        { description: "Matice", inventoryAmount: 30 },
      ],
    },
  ]);
  const r = await fake.call("get_stock_taking_document", { stockTakingId: 11, stockTakingDocumentId: 2, year: 2026 });
  assert.ok(!r.isError, text(r));
  const doc = data(r);
  assert.equal(doc.items.length, 2);
  assert.equal(doc.items[1].inventoryAmount, 30);
  assert.deepEqual(fake.requests[0].variables.where, {
    stockTakingId: { eq: 11 },
    stockTakingDocumentId: { eq: 2 },
    year: { eq: 2026 },
  });
  assertSchemaValid();
});

test("get_stock_taking_document: missing and ambiguous documents are refused", async () => {
  records("stockTakingDocuments", []);
  let r = await fake.call("get_stock_taking_document", { stockTakingId: 11, stockTakingDocumentId: 2 });
  assert.ok(r.isError);
  assert.match(text(r), /nebyl nalezen/);

  records("stockTakingDocuments", [
    { id: 3, stockTakingId: 11, stockTakingDocumentId: 2, year: 2025 },
    { id: 4, stockTakingId: 11, stockTakingDocumentId: 2, year: 2026 },
  ]);
  r = await fake.call("get_stock_taking_document", { stockTakingId: 11, stockTakingDocumentId: 2 });
  assert.ok(r.isError);
  assert.match(text(r), /není jednoznačný/);
  // The tool has no id parameter: the refusal advises only year, with the years found (#61)
  assert.match(text(r), /Zadej year \(např\. 2025 nebo 2026\)\./);
  assert.doesNotMatch(text(r), /\bnebo id\b/);
});

test("#61: document get_* with an id parameter still advise year or id", async () => {
  const { tools } = await fake.client.listTools();
  const stockTaking = tools.find((t) => t.name === "get_stock_taking_document");
  assert.equal("id" in stockTaking.inputSchema.properties, false, "get_stock_taking_document has no id (else advise it)");
  for (const g of [...ORDER_GETS, ...IN_STORE_GETS]) {
    const tool = tools.find((t) => t.name === g.name);
    assert.ok("id" in tool.inputSchema.properties, `${g.name} takes id`);
    records(g.root, [
      { id: 3, year: 2025, documentNumber: "D001" },
      { id: 4, year: 2026, documentNumber: "D001" },
    ]);
    const r = await fake.call(g.name, { documentNumber: "D001" });
    assert.ok(r.isError, g.name);
    assert.match(text(r), /Zadej year nebo id\./, g.name);
  }
});

test("get tools are read-only and every update_* with items points to its get_* tool", async () => {
  const { tools } = await fake.client.listTools();
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const g of IN_STORE_GETS) {
    const get = byName.get(g.name);
    assert.equal(get.annotations?.readOnlyHint, true, g.name);
    // Money ignores items of a stock document update (#24): the get_* says so.
    assert.match(get.description, new RegExp(`${g.update} nemění`), g.name);
    assert.equal(byName.get(g.update).inputSchema.properties.items, undefined, g.update);
  }
  for (const g of ORDER_GETS) {
    const get = byName.get(g.name);
    assert.ok(get, `${g.name} not registered`);
    assert.equal(get.annotations?.readOnlyHint, true, g.name);
    assert.ok(get.description.includes(g.update), `${g.name} description does not name ${g.update}`);
    const update = byName.get(g.update);
    assert.ok(update.description.includes(g.name), `${g.update} description does not name ${g.name}`);
    assert.match(update.inputSchema.properties.items.description, /get_\*/, `${g.update} items description`);
  }
  assert.equal(byName.get("get_stock_taking_document")?.annotations?.readOnlyHint, true);
});

test("on a CZ agenda the detail queries carry no SK-only field (no legislation retry)", async () => {
  const cz = await startFake({ legislation: "CZ" });
  try {
    for (const g of DOCUMENT_GETS) {
      cz.requests.length = 0;
      const r = await cz.call(g.name, { id: 1 });
      assert.ok(!r.isError, `${g.name}: ${text(r)}`);
      assert.equal(cz.requests.length, 1, `${g.name} was retried after a legislation error`);
    }
  } finally {
    await cz.close();
  }
});
