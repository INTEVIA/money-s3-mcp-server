// Issue #24 (verified 2026-12-17 in the TEST agenda 019 with warehouse MCP and
// article MCPT24): how Money S3 treats articles, stock documents and orders
// with stock items on import.
//  - An article is paired by catalogue, bar code or PLU (whichever matches),
//    never by GUID or shortcut: every `article: { guid }` of a write gets the
//    article's keys; an article without any key is refused, nothing is sent.
//  - update_article pairs the same way (pairByMode "any"): keys left out are
//    sent as stored, at least one stored key must stay unchanged.
//  - An order document with a stock item: Money keeps its items and changes only
//    description / note / texts before and after the items — items and every
//    other field are refused before anything is sent.
// The real handlers from dist/ run against the fake Money S3; every request is
// validated against docs/schema.graphql. All data is synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const ARTICLE = "24242424-2424-4242-a424-242424242424";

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

const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const mutations = () => fake.requests.filter((r) => /^\s*mutation/.test(r.query));
const sentInput = () => {
  const [m] = mutations();
  assert.ok(m, "no mutation sent");
  return Object.entries(m.variables).find(([k]) => k !== "definitionXMLTransfer")[1];
};

/** Answer `query <name>` with `root` items; everything else as the fake does. */
function answer(map) {
  fake.respond = (req) => {
    for (const [name, [root, items]] of Object.entries(map)) {
      if (new RegExp(`query\\s+${name}\\b`).test(req.query)) {
        const list = typeof items === "function" ? items(req.variables) : items;
        return defaultResponse(req.query, req.variables, { [root]: { totalCount: list.length, items: list } });
      }
    }
    return undefined;
  };
}

function assertSchemaValid() {
  for (const req of fake.requests) assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
}

// ── article references ────────────────────────────────────────────────────

test("create_warehouse_stock: the article goes with its catalogue / bar code / PLU, not only the GUID", async () => {
  answer({ ArticlePairingKeys: ["articles", [{ guid: `{${ARTICLE.toUpperCase()}}`, catalogue: "MCPT24-1", barCode: "", plu: "2424" }]] });
  const r = await fake.call("create_warehouse_stock", { articleGuid: ARTICLE, warehouseCode: "MCP" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sentInput().article, { guid: ARTICLE, catalogue: "MCPT24-1", plu: "2424" });
  const lookup = fake.requests.find((q) => /ArticlePairingKeys/.test(q.query));
  assert.deepEqual(lookup.variables.where, { guid: { in: [ARTICLE] } });
  assertSchemaValid();
});

test("an article without catalogue, bar code and PLU is refused before the write", async () => {
  answer({ ArticlePairingKeys: ["articles", [{ guid: ARTICLE, catalogue: "", barCode: "", plu: "" }]] });
  const r = await fake.call("create_received_order", {
    dateOfIssue: "2026-12-17",
    items: [{ description: "Zboží", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 1 }],
  });
  assert.ok(r.isError);
  assert.match(text(r), /nemá katalogové číslo, čárový kód ani PLU/);
  assert.match(text(r), /nic se do Money neodeslalo/);
  assert.equal(mutations().length, 0);
});

test("an unknown article GUID is refused before the write", async () => {
  answer({ ArticlePairingKeys: ["articles", []] });
  const r = await fake.call("create_received_slip", {
    dateOfIssue: "2026-12-17",
    items: [{ description: "Zboží", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 1 }],
  });
  assert.ok(r.isError);
  assert.match(text(r), /v agendě není/);
  assert.equal(mutations().length, 0);
});

test("order items: each article reference gets its keys (one read for all items)", async () => {
  const other = "35353535-3535-4353-a535-353535353535";
  answer({
    ArticlePairingKeys: ["articles", (v) => v.where.guid.in.map((guid, i) => ({ guid, catalogue: `K${i + 1}`, barCode: "", plu: "" }))],
  });
  const r = await fake.call("create_received_order", {
    dateOfIssue: "2026-12-17",
    items: [
      { description: "A", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 1 },
      { description: "B", warehouseCode: "MCP", articleGuid: other, amount: 1 },
      { description: "C", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 2 },
    ],
  });
  assert.ok(!r.isError, text(r));
  const items = sentInput().items;
  assert.deepEqual(items.map((i) => i.article.catalogue), ["K1", "K2", "K1"]);
  assert.equal(fake.requests.filter((q) => /ArticlePairingKeys/.test(q.query)).length, 1);
});

// ── update_article ────────────────────────────────────────────────────────

const storedArticle = (fields) => answer({ Lookup_articles: ["articles", [{ id: 1, guid: ARTICLE, catalogue: "", barCode: "", plu: "", ...fields }]] });

test("update_article by GUID sends the stored catalogue Money pairs by", async () => {
  storedArticle({ catalogue: "MCPT24-1" });
  const r = await fake.call("update_article", { guid: ARTICLE, note: "x" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sentInput(), { guid: ARTICLE, note: "x", catalogue: "MCPT24-1" });
  assertSchemaValid();
});

test("update_article may change one key while another stored key pairs the article", async () => {
  storedArticle({ catalogue: "MCPT24-1", barCode: "2424242424241" });
  const r = await fake.call("update_article", { guid: ARTICLE, catalogue: "MCPT24-2" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sentInput(), { guid: ARTICLE, catalogue: "MCPT24-2", barCode: "2424242424241" });
});

test("update_article changing its only key, or of an article without keys, is refused", async () => {
  storedArticle({ catalogue: "MCPT24-1" });
  const changed = await fake.call("update_article", { guid: ARTICLE, catalogue: "MCPT24-2" });
  assert.ok(changed.isError);
  assert.match(text(changed), /aspoň jeden z nich beze změny/);
  storedArticle({});
  const none = await fake.call("update_article", { guid: ARTICLE, note: "x" });
  assert.ok(none.isError);
  assert.match(text(none), /nemá katalogové číslo, čárový kód ani PLU/);
  assert.equal(mutations().length, 0);
});

// ── orders with stock items ───────────────────────────────────────────────

const STOCK_ITEM = { warehouse: { id: 1 }, article: { id: 1 } };
const storedOrder = (items) =>
  answer({ Lookup_receivedOrders: ["receivedOrders", [{ id: 23, year: 2026, documentNumber: "OP1", items }]] });

test("order with a stock item: description / note / texts are sent without items (Money keeps them)", async () => {
  storedOrder([STOCK_ITEM]);
  const r = await fake.call("update_received_order", { documentNumber: "OP1", description: "D", note: "N" });
  assert.ok(!r.isError, text(r));
  const input = sentInput();
  assert.equal(input.items, undefined);
  assert.equal(input.note, "N");
  assertSchemaValid();
});

test("order with a stock item: items are refused (Money ignores them)", async () => {
  storedOrder([STOCK_ITEM]);
  const r = await fake.call("update_received_order", {
    documentNumber: "OP1",
    items: [{ description: "X", amount: 1, unitPriceHc: 1, vatRate: 21, priceType: "WITHOUT_VAT" }],
  });
  assert.ok(r.isError);
  assert.match(text(r), /skladové položky.*položky při opravě nemění/);
  assert.equal(mutations().length, 0);
});

test("order with a stock item: a header field Money ignores (dates, symbol, customer number) is refused", async () => {
  storedOrder([STOCK_ITEM]);
  for (const change of [{ dateOfSettleBy: "2026-12-30" }, { variableSymbol: "24" }, { receivedDocumentNumber: "OBJ-1" }]) {
    fake.requests.length = 0;
    const r = await fake.call("update_received_order", { documentNumber: "OP1", ...change });
    assert.ok(r.isError, JSON.stringify(change));
    assert.match(text(r), /mění jen popis, poznámku a texty/);
    assert.equal(mutations().length, 0);
  }
});

test("order without a stock item: a header-only update of a document with items stays refused (unverified)", async () => {
  storedOrder([{ warehouse: null, article: null }]);
  const r = await fake.call("update_received_order", { documentNumber: "OP1", note: "N" });
  assert.ok(r.isError);
  assert.match(text(r), /není u tohoto typu dokladu ověřené/);
  assert.equal(mutations().length, 0);
});

// ── invoices with stock items (verified 2026-12-17, #24) ──────────────────
// Money keeps the items and stock movements of such an invoice and changes only
// the description and the texts before / after the items (issued) or the
// description and the note (received); everything else is ignored. Invoices
// without a stock item keep sending their items back (replaced-blocks.test.mjs).

const GUID_FV = "fa000000-0000-4000-8000-000000000001";
const STOCK_LINE = { type: "STOCK", stockItem: { __typename: "IssuedInvoiceStockItem" }, description: "Zboží", amount: 2, unitPriceHc: 150, vatRate: 21, priceType: "WITHOUT_VAT", sequence: 1 };
const NORMAL_LINE = { type: "NORMAL", stockItem: null, description: "Služba", amount: 1, unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT", sequence: 2 };
const storedInvoice = (kind, items) => {
  const root = `${kind}Invoices`;
  answer({ [`Lookup_${root}`]: [root, [{ id: 31, year: 2026, guid: GUID_FV, documentNumber: "FV31", isDeleted: false, items }]] });
};

for (const [kind, allowed, ignored] of [
  ["issued", { description: "D", invoiceTextBeforePrices: "Před", invoiceTextBehindPrices: "Za" }, { note: undefined, dateOfMaturity: "2027-01-15", variableSymbol: "111" }],
  ["received", { description: "D", note: "N" }, { invoiceTextBeforePrices: undefined, dateOfMaturity: "2027-01-15", variableSymbol: "111" }],
]) {
  const tool = `update_${kind}_invoice`;
  test(`${tool} with a stock item: ${Object.keys(allowed).join(" / ")} are sent without items (Money keeps them)`, async () => {
    storedInvoice(kind, [STOCK_LINE, NORMAL_LINE]);
    const r = await fake.call(tool, { guid: GUID_FV, ...allowed });
    assert.ok(!r.isError, text(r));
    const input = sentInput();
    assert.equal(input.items, undefined, "stored items must not be sent back");
    for (const [k, v] of Object.entries(allowed)) assert.equal(input[k], v, k);
    assertSchemaValid();
  });

  test(`${tool} with a stock item: items are refused (Money ignores them)`, async () => {
    storedInvoice(kind, [STOCK_LINE]);
    const r = await fake.call(tool, { guid: GUID_FV, items: [{ description: "X", amount: 1, unitPriceHc: 1, vatRate: 21, priceType: "WITHOUT_VAT" }] });
    assert.ok(r.isError);
    assert.match(text(r), /skladové položky.*položky při opravě nemění/);
    assert.equal(mutations().length, 0);
  });

  test(`${tool} with a stock item: a header field Money ignores is refused`, async () => {
    storedInvoice(kind, [STOCK_LINE]);
    for (const [key, value] of Object.entries(ignored)) {
      if (value === undefined) continue;
      fake.requests.length = 0;
      const r = await fake.call(tool, { guid: GUID_FV, [key]: value });
      assert.ok(r.isError, key);
      assert.match(text(r), new RegExp(`mění jen .*${key} by se neprojevilo`), key);
      assert.equal(mutations().length, 0, key);
    }
  });
}
