// Blocks Money S3 replaces as a whole on update (#72, src/helpers/replaced-blocks.ts):
//  - an update that leaves out items / VAT summary / accounting lines sends the
//    stored ones back (verified in the TEST agenda: without them Money deletes them),
//  - a stored block that cannot be sent back without loss refuses the update, nothing is sent,
//  - after the import the document is read again; a kept block that changed is an
//    error that still names the import GUID; an unreadable document is a warning,
//  - the document number Money pairs the import by is filled from the record found (#74),
//  - every converter writes only fields of its input type and names every field it leaves out,
//  - every mutation sent here (with realistic sent-back blocks) is valid against docs/schema.graphql.
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import {
  invoiceBlocks,
  postedDocumentBlocks,
  cashVoucherBlocks,
  applyReplacedBlocks,
  sameValue,
} from "../dist/helpers/replaced-blocks.js";
import { INPUT_TYPE_FIELDS } from "../dist/helpers/write-inputs.generated.js";
import { validateRequest } from "../scripts/contract-lib.mjs";

const GUID = "00000000-0000-4000-8000-000000000001";
const IMPORT = "00000000-0000-4000-8000-0000000000ff";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

const fake = {
  stored: {},
  after: undefined,
  failReadBack: false,
  importState: "OK",
  queries: [],
  mutations: [],
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    this.queries.push({ query, variables });
    if (/importStatus/.test(query)) return { importStatus: { guid: IMPORT, state: this.importState, stateInfo: null } };
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    const readBack = this.mutations.length > 0;
    if (readBack && this.failReadBack) throw new Error("spojení přerušeno");
    const record = readBack && this.after !== undefined ? this.after : this.stored;
    return {
      [root]: {
        totalCount: 1,
        items: [{ __typename: "X", id: 7, year: 2026, isDeleted: false, guid: GUID, documentNumber: "D0001", ...record }],
      },
    };
  },
  async mutate(mutation, variables) {
    this.mutations.push({ mutation, variables });
    const key = mutation.match(/\{\s*(\w+)\(/)[1];
    return { [key]: { guid: IMPORT, isSuccess: true } };
  },
  async waitForImport(guid) {
    return { success: this.importState !== "ERROR", state: this.importState, guid };
  },
  formatError(error) {
    return error instanceof Error ? error : new Error(String(error));
  },
};

let client;
let server;

before(async () => {
  server = new McpServer({ name: "test", version: "0.0.0" });
  for (const register of [registerInvoiceTools, registerDocumentTools, registerOrderTools, registerWarehouseTools]) {
    register(server, fake);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

after(async () => {
  await client?.close();
  await server?.close();
});

beforeEach(() => {
  fake.stored = {};
  fake.after = undefined;
  fake.failReadBack = false;
  fake.importState = "OK";
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
  return { ok: !res.isError, text };
}

/** Record input of the single mutation sent (validated against the schema). */
function sentInput() {
  assert.equal(fake.mutations.length, 1, "exactly one mutation was sent");
  const { mutation, variables } = fake.mutations[0];
  assert.deepEqual(validateRequest(mutation, variables).errors, [], JSON.stringify(variables));
  const { definitionXMLTransfer, ...rest } = fake.mutations[0].variables;
  void definitionXMLTransfer;
  return Object.values(rest)[0];
}

const NOTHING_SENT = /Nic se do Money neodeslalo/;

/** A stored invoice item as get_issued_invoice reads it (plain, non-stock). */
function storedItem(overrides = {}) {
  return {
    type: "NORMAL",
    description: "Položka A",
    note: "",
    amount: 2,
    vatRate: 21,
    unitPriceHc: 100,
    unitPrice: 0,
    priceType: "WITHOUT_VAT",
    discountPercentage: 10,
    sequence: 1,
    operation: null,
    vatClassification: { shortCut: "19Ř01,02" },
    centre: { shortCut: "S1" },
    jobOrder: null,
    accountAssignment: { accountAssignmentAcc: { shortCut: "P503" }, accountAssignmentTr: { shortCut: "P503" } },
    vatSpecialRegime: "UNDEFINED",
    vatRateSpecialRegime: 0,
    stockItem: null,
    amountUnit: "ks",
    catalogue: "KAT-A",
    isDeposit: false,
    isTaxed: false,
    warrantyType: "UNDEFINED",
    warranty: 0,
    isInverse: false,
    barCode: "",
    shortCut: "",
    plu: "",
    weight: 0,
    dateOfDepositTax: "0001-01-01",
    serialNumber: "",
    dateOfExpiration: "0001-01-01",
    reverseChargeCode: null,
    isCosts: false,
    isNotDepositRateDifference: false,
    docIdDepositRateDifference: 0,
    transactionType: "",
    countryOfOrigin: null,
    dateOfPurchase: "0001-01-01",
    supplier: null,
    depositItem: null,
    ...overrides,
  };
}

const SUMMARY = [
  { vatRate: 21, totalWithoutVat: 1000, totalVat: 210 },
  { vatRate: 0, totalWithoutVat: 0, totalVat: 0 },
  { vatRate: 12, totalWithoutVat: 200, totalVat: 24 },
];

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

for (const name of ["update_issued_invoice", "update_received_invoice"]) {
  test(`${name}: a header-only update sends the stored items back, in their order, without placeholders`, async () => {
    fake.stored = {
      items: [storedItem({ description: "B", sequence: 2, priceType: "WITH_VAT", vatRate: 12 }), storedItem()],
      proformaItems: [],
      vatRateSummaryHc: SUMMARY,
    };
    const res = await call(name, { guid: GUID, description: "Nový popis" });
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.equal(input.description, "Nový popis");
    assert.deepEqual(input.items.map((i) => i.description), ["Položka A", "B"], "ordered by sequence");
    assert.deepEqual(input.items[0], {
      description: "Položka A",
      amount: 2,
      vatRate: 21,
      unitPriceHc: 100,
      priceType: "WITHOUT_VAT",
      discountPercentage: 10,
      sequence: 1,
      vatClassification: { shortCut: "19Ř01,02" },
      centre: { shortCut: "S1" },
      accountAssignment: { shortCut: "P503" },
      amountUnit: "ks",
      catalogue: "KAT-A",
    });
    assert.equal("vatRateSummaryHc" in input, false, "with items Money recalculates the VAT summary");
    const data = JSON.parse(res.text);
    assert.deepEqual(data.preserved, { "položky": 2 });
    assert.equal(data.preservedVerified, true);
  });

  test(`${name}: items given by the caller replace the stored ones (nothing is added)`, async () => {
    fake.stored = { items: [storedItem(), storedItem({ sequence: 2 })], proformaItems: [], vatRateSummaryHc: SUMMARY };
    const res = await call(name, {
      guid: GUID,
      items: [{ description: "Jediná", amount: 1, unitPriceHc: 5, vatRate: 21, priceType: "WITHOUT_VAT" }],
    });
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.deepEqual(input.items.map((i) => i.description), ["Jediná"]);
    assert.equal(JSON.parse(res.text).preserved, undefined);
  });

  test(`${name}: an invoice without items keeps its VAT summary (domestic currency)`, async () => {
    fake.stored = { items: [], proformaItems: [], vatRateSummaryHc: SUMMARY, vatRateSummary: [{ vatRate: 21, totalWithoutVat: 0, totalVat: 0 }] };
    const res = await call(name, { guid: GUID, variableSymbol: "123" });
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.deepEqual(input.vatRateSummaryHc, [
      { vatRate: 0, totalWithoutVat: 0, totalVat: 0 },
      { vatRate: 12, totalWithoutVat: 200, totalVat: 24 },
      { vatRate: 21, totalWithoutVat: 1000, totalVat: 210 },
    ]);
    assert.equal("vatRateSummary" in input, false, "an all-zero summary in the document currency is not sent");
    assert.equal("items" in input, false);
  });

  test(`${name}: identified by GUID only, the stored document number is sent (Money pairs by it, #74)`, async () => {
    fake.stored = { documentNumber: "FV2026007", items: [storedItem()], proformaItems: [] };
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, true, res.text);
    assert.equal(sentInput().documentNumber, "FV2026007");
    assert.equal(sentInput().guid, GUID);
  });

  // A stock item makes Money keep the items and change only a few header fields (#24): no items are sent back.
  for (const [what, overrides] of [["a stock item", { type: "STOCK" }], ["an item linked to a stock", { stockItem: { __typename: "IStockItem" } }]]) {
    test(`${name}: an item with ${what} — a description-only update is sent without items (Money keeps them, #24)`, async () => {
      fake.stored = { items: [storedItem(), storedItem({ sequence: 2, ...overrides })], proformaItems: [] };
      const res = await call(name, { guid: GUID, description: "x" });
      assert.equal(res.ok, true, res.text);
      assert.equal(sentInput().items, undefined);
    });
  }

  const lossy = [
    ["a deduction of an advance", { depositItem: { depositDocumentId: 5 } }, /odpočet zálohy/],
    ["a rate-difference link of an advance", { docIdDepositRateDifference: 3 }, /kurzový rozdíl/],
    ["an Intrastat transaction code", { transactionType: "11" }, /Intrastat/],
    ["a country of origin", { countryOfOrigin: { code: "DE" } }, /zemi původu/],
    ["a cost flag", { isCosts: true }, /náklad/],
    ["a user price", { isUserPrice: true }, /uživatelskou cenu/],
    ["different předkontace for Acc and Tr", { accountAssignment: { accountAssignmentAcc: { shortCut: "A" }, accountAssignmentTr: { shortCut: "B" } } }, /jednu/],
  ];
  for (const [what, overrides, message] of lossy) {
    test(`${name}: an item with ${what} refuses a header-only update, nothing is sent`, async () => {
      fake.stored = { items: [storedItem(), storedItem({ sequence: 2, ...overrides })], proformaItems: [] };
      const res = await call(name, { guid: GUID, description: "x" });
      assert.equal(res.ok, false, res.text);
      assert.match(res.text, message);
      assert.match(res.text, /Položka 2/);
      assert.match(res.text, NOTHING_SENT);
      assert.equal(fake.mutations.length, 0);
    });
  }

  test(`${name}: proforma items refuse an update (Money would delete them), even with items given`, async () => {
    fake.stored = { items: [], proformaItems: [{ __typename: "IProformaItem" }] };
    const res = await call(name, {
      guid: GUID,
      items: [{ description: "X", amount: 1, unitPriceHc: 5, vatRate: 21, priceType: "WITHOUT_VAT" }],
    });
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /zálohové \(proforma\) položky/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: a different document number is refused — Money pairs by it and would import a copy (#74)`, async () => {
    fake.stored = { documentNumber: "FV2026007", items: [storedItem()], proformaItems: [] };
    const res = await call(name, { guid: GUID, documentNumber: "FV2026999", description: "x" });
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /založilo nový záznam — tuto hodnotu přes update změnit nejde/);
    assert.match(res.text, NOTHING_SENT);
    assert.equal(fake.mutations.length, 0);

    const same = await call(name, { guid: GUID, documentNumber: "fv2026007", description: "x" });
    assert.equal(same.ok, true, "the same number in another case pairs the same document");
  });

  test(`${name}: a currency change with kept items (prices at the old rate) is refused`, async () => {
    fake.stored = { items: [storedItem()], proformaItems: [] };
    const res = await call(name, { guid: GUID, currencyCode: "EUR", exchangeRate: 25 });
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /mění měnu nebo kurz/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: stored attachments do not refuse the update (Money keeps them, verified)`, async () => {
    fake.stored = { items: [storedItem()], proformaItems: [], attachedDocuments: [{ __typename: "IAttachedDocument" }] };
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, true, res.text);
  });

  for (const field of name === "update_issued_invoice" ? ["userFields", "paymentMeans"] : ["userFields"]) {
    test(`${name}: stored ${field} (keeping not verified) refuse the update`, async () => {
      fake.stored = { items: [storedItem()], proformaItems: [], [field]: [{ __typename: "X" }] };
      const res = await call(name, { guid: GUID, description: "x" });
      assert.equal(res.ok, false, res.text);
      assert.match(res.text, new RegExp(`\\(${field}\\)`));
      assert.equal(fake.mutations.length, 0);
    });
  }

  test(`${name}: items renumbered by Money after the write are not a difference`, async () => {
    fake.stored = { items: [storedItem({ sequence: 2 }), storedItem({ description: "B", sequence: 5 })], proformaItems: [] };
    fake.after = { items: [storedItem({ sequence: 1 }), storedItem({ description: "B", sequence: 2 })], proformaItems: [] };
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, true, res.text);
    assert.equal(JSON.parse(res.text).preservedVerified, true);
  });

  test(`${name}: a kept block that differs after the write is an error that still names the import`, async () => {
    fake.stored = { items: [storedItem()], proformaItems: [] };
    fake.after = { items: [], proformaItems: [] };
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /se po zápisu liší/);
    assert.match(res.text, /položky \(items\): před zápisem/);
    assert.match(res.text, /NEOPAKUJ/);
    assert.match(res.text, new RegExp(IMPORT));
    assert.equal(fake.mutations.length, 1);
  });

  test(`${name}: a document that cannot be read back is a warning, the write is reported as done`, async () => {
    fake.stored = { items: [storedItem()], proformaItems: [] };
    fake.failReadBack = true;
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, true, res.text);
    const data = JSON.parse(res.text);
    assert.match(data.warning, /nepodařilo znovu načíst/);
    assert.equal(data.guid, IMPORT);
    assert.equal(data.preservedVerified, undefined);
  });

  test(`${name}: a failed import is not read back`, async () => {
    fake.stored = { items: [storedItem()], proformaItems: [] };
    fake.importState = "ERROR";
    const res = await call(name, { guid: GUID, description: "x" });
    assert.equal(res.ok, false);
    assert.match(res.text, /Import selhal/);
    const reads = fake.queries.filter((q) => /Lookup_/.test(q.query));
    assert.equal(reads.length, 1, "only the read before the write");
  });
}

// ---------------------------------------------------------------------------
// Accounting documents
// ---------------------------------------------------------------------------

const ACCOUNTING_LINE = {
  description: "Vyúčtování mzdy - Duben 2026",
  amount: 10115,
  pairingSymbol: "042026",
  identificationNumber: "",
  note: "",
  priceType: "BASE",
  vatRate: 0,
  accountDebits: { account: "331000" },
  accountCredits: { account: "379000" },
  centre: null,
  jobOrder: null,
  operation: null,
  company: null,
};

for (const [name, args] of [
  ["update_liability", { documentNumber: "ZA26029", note: "x" }],
  ["update_receivable", { documentNumber: "PO26001", note: "x" }],
  ["update_internal_document", { documentNumber: "ID26001", note: "x" }],
]) {
  test(`${name}: VAT summary, accounting lines and „nezaúčtovat“ are sent back (TEST agenda: else 0 Kč, unposted)`, async () => {
    fake.stored = {
      vatRateSummaryHc: [{ vatRate: 0, totalWithoutVat: 10115, totalVat: 0 }],
      vatRateSummary: [],
      accountingItemsAcc: [ACCOUNTING_LINE],
      normalItems: [],
      isNotAccounting: false,
    };
    const res = await call(name, args);
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.deepEqual(input.vatRateSummaryHc, [{ vatRate: 0, totalWithoutVat: 10115, totalVat: 0 }]);
    assert.deepEqual(input.accountingItemsAcc, [
      {
        description: "Vyúčtování mzdy - Duben 2026",
        accountDebits: { account: "331000" },
        accountCredits: { account: "379000" },
        amount: 10115,
        pairingSymbol: "042026",
        priceType: "BASE",
        vatRate: 0,
      },
    ]);
    assert.equal(input.isNotAccounting, false);
    assert.equal("vatRateSummary" in input, false);
  });

  test(`${name}: a new předkontace with kept accounting lines is refused; without lines the flag is left to Money`, async () => {
    fake.stored = { vatRateSummaryHc: [{ vatRate: 0, totalWithoutVat: 10115, totalVat: 0 }], accountingItemsAcc: [ACCOUNTING_LINE], normalItems: [], isNotAccounting: true };
    const refused = await call(name, { ...args, accountAssignmentShortCut: "P1", vatClassificationShortCut: "19Ř00P" });
    assert.equal(refused.ok, false, refused.text);
    assert.match(refused.text, /mění předkontaci/);
    assert.equal(fake.mutations.length, 0);

    fake.stored = { ...fake.stored, accountingItemsAcc: [] };
    const res = await call(name, { ...args, accountAssignmentShortCut: "P1", vatClassificationShortCut: "19Ř00P" });
    assert.equal(res.ok, true, res.text);
    assert.equal("isNotAccounting" in sentInput(), false);
  });

  test(`${name}: accounting lines Money rewrote unreadably after the write → error with the GUID, never a throw`, async () => {
    fake.stored = { accountingItemsAcc: [ACCOUNTING_LINE], normalItems: [], isNotAccounting: false };
    fake.after = { accountingItemsAcc: [{ ...ACCOUNTING_LINE, description: "" }], normalItems: [], isNotAccounting: false };
    const res = await call(name, args);
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /nelze porovnat/);
    assert.match(res.text, new RegExp(IMPORT));
  });

  test(`${name}: items the update cannot write refuse the update, nothing is sent`, async () => {
    fake.stored = { normalItems: [{ __typename: "X" }], accountingItemsAcc: [], isNotAccounting: false };
    const res = await call(name, args);
    assert.equal(res.ok, false, res.text);
    assert.match(res.text, /položky \(normalItems\)/);
    assert.match(res.text, NOTHING_SENT);
    assert.equal(fake.mutations.length, 0);
  });
}

test("update_bank_statement: accounting lines the update cannot write refuse it; a summary-only document keeps its summary", async () => {
  fake.stored = { normalItems: [], accountingItemsAcc: [ACCOUNTING_LINE], accountingItemsTr: [], vatRateSummaryHc: SUMMARY };
  const refused = await call("update_bank_statement", { documentNumber: "BV001", description: "x" });
  assert.equal(refused.ok, false, refused.text);
  assert.match(refused.text, /účetní položky \(rozúčtování\) \(accountingItemsAcc\)/);
  assert.equal(fake.mutations.length, 0);

  fake.stored = { normalItems: [], accountingItemsAcc: [], accountingItemsTr: [], vatRateSummaryHc: SUMMARY, isNotAccounting: true };
  const res = await call("update_bank_statement", { documentNumber: "BV001", description: "x" });
  assert.equal(res.ok, true, res.text);
  assert.equal(sentInput().vatRateSummaryHc.length, 3);
  assert.equal(sentInput().isNotAccounting, true);
});

test("update_cash_voucher: items and both kinds of accounting lines are sent back, the document number is filled in (#74)", async () => {
  fake.stored = {
    documentNumber: "PD26002",
    normalItems: [
      {
        sequence: 1, description: "Známky", unitPriceHc: 620, unitPrice: 0, priceType: "WITHOUT_VAT", vatRate: 0,
        amountUnit: "", amount: 1, note: "", reverseChargeRange: 0, reverseChargeCode: "",
        accountAssignment: { accountAssignmentAcc: { shortCut: "V501" }, accountAssignmentTr: null },
        vatClassification: null, centre: null, jobOrder: null, operation: null,
      },
    ],
    accountingItemsAcc: [],
    accountingItemsTr: [{ ...ACCOUNTING_LINE, accountDebits: undefined, accountCredits: undefined, pairingSymbol: undefined, variableSymbol: "1", accountMovement: { shortCut: "PV" } }],
    vatRateSummaryHc: SUMMARY,
    isNotAccounting: false,
  };
  const res = await call("update_cash_voucher", { guid: GUID, description: "x" });
  assert.equal(res.ok, true, res.text);
  const input = sentInput();
  assert.equal(input.documentNumber, "PD26002");
  assert.deepEqual(input.normalItems, [
    { sequence: 1, description: "Známky", unitPriceHc: 620, priceType: "WITHOUT_VAT", vatRate: 0, amount: 1, accountAssignment: { shortCut: "V501" } },
  ]);
  assert.deepEqual(input.accountingItemsTr[0].accountMovement, { shortCut: "PV" });
  assert.equal("vatRateSummaryHc" in input, false, "with items Money recalculates the VAT summary");
});

// ---------------------------------------------------------------------------
// Unverified types
// ---------------------------------------------------------------------------

for (const name of [
  "update_received_order",
  "update_issued_order",
  "update_received_offer",
  "update_issued_offer",
  "update_received_inquiry",
  "update_issued_inquiry",
]) {
  test(`${name}: a document with items refuses an update without items; with items it is sent`, async () => {
    fake.stored = { items: [{ __typename: "IOrderDocumentItem" }] };
    const refused = await call(name, { documentNumber: "OP001", description: "x" });
    assert.equal(refused.ok, false, refused.text);
    assert.match(refused.text, /pošli v items kompletní položky/);
    assert.equal(fake.mutations.length, 0);

    const res = await call(name, {
      documentNumber: "OP001",
      items: [{ description: "X", amount: 1, unitPriceHc: 5, vatRate: 21, priceType: "WITHOUT_VAT" }],
    });
    assert.equal(res.ok, true, res.text);

    fake.mutations.length = 0;
    fake.stored = { items: [] };
    const empty = await call(name, { documentNumber: "OP001", description: "x" });
    assert.equal(empty.ok, true, "a document without items has nothing to lose");
  });
}

test("update_stock_taking_document: a document with items refuses the update (the tool cannot send items)", async () => {
  fake.stored = { items: [{ __typename: "IStockTakingDocumentItem" }] };
  const res = await call("update_stock_taking_document", { stockTakingId: 1, stockTakingDocumentId: 2, note: "x" });
  assert.equal(res.ok, false, res.text);
  assert.match(res.text, /položky/);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// Converters vs input types
// ---------------------------------------------------------------------------

/**
 * Input fields a converter never writes, with the reason. A new field in the
 * input type fails the test until it is converted or listed here.
 */
const NOT_WRITTEN = {
  IssuedInvoiceItemInput: {
    priceAfterDiscount: "not readable (no counterpart in IIssuedInvoiceItem)",
    eetRegime: "not readable",
    relatedDocuments: "not readable on items",
    isFinalDeposit: "not readable on items (only in depositItem, which refuses)",
    stockItem: "a stock item refuses the update",
  },
  ReceivedInvoiceItemInput: {
    priceAfterDiscount: "not readable",
    eetRegime: "not readable",
    relatedDocuments: "not readable on items",
    isFinalDeposit: "not readable on items",
    stockItem: "a stock item refuses the update",
  },
};

/** Every field a stored record can fill, so the converter emits all it supports. */
function fullItem() {
  return storedItem({
    note: "n", operation: { shortCut: "O" }, jobOrder: { shortCut: "Z" }, unitPrice: 4, vatSpecialRegime: "USED_GOODS",
    vatRateSpecialRegime: 21, isDeposit: true, isTaxed: true, warrantyType: "MONTHS", warranty: 24, isInverse: true,
    barCode: "123", shortCut: "SC", plu: "7", weight: 1.5, dateOfDepositTax: "2026-01-02", serialNumber: "SN",
    dateOfExpiration: "2026-02-03", reverseChargeCode: { code: "1" }, dateOfPurchase: "2026-01-01", supplier: { guid: GUID },
  });
}

for (const [kind, type] of [["issued", "IssuedInvoiceItemInput"], ["received", "ReceivedInvoiceItemInput"]]) {
  test(`${type}: the converter writes every field of the input type except the documented ones`, () => {
    const block = invoiceBlocks(kind).find((b) => b.field === "items");
    const [item] = block.apply({}, { items: [fullItem()] });
    const fields = Object.keys(INPUT_TYPE_FIELDS[type]);
    for (const key of Object.keys(item)) assert.ok(fields.includes(key), `${key} is not a field of ${type}`);
    const missing = fields.filter((f) => !(f in item) && !(f in NOT_WRITTEN[type]));
    assert.deepEqual(missing, [], `fields of ${type} neither written nor listed in NOT_WRITTEN`);
  });
}

test("NormalItemInput / accounting line inputs: converters write every field of the input type", () => {
  const voucher = {
    normalItems: [{
      sequence: 1, description: "D", unitPriceHc: 1, unitPrice: 2, priceType: "WITH_VAT", vatRate: 21, amountUnit: "ks",
      amount: 1, note: "n", reverseChargeRange: 5, reverseChargeCode: "1",
      accountAssignment: { accountAssignmentAcc: { shortCut: "A" } }, vatClassification: { shortCut: "V" },
      centre: { shortCut: "S" }, jobOrder: { shortCut: "Z" }, operation: { shortCut: "O" },
    }],
    accountingItemsAcc: [{ ...ACCOUNTING_LINE, note: "n", identificationNumber: "1", centre: { shortCut: "S" }, jobOrder: { shortCut: "Z" }, operation: { shortCut: "O" }, company: { guid: GUID } }],
    accountingItemsTr: [{ description: "T", amount: 1, variableSymbol: "1", identificationNumber: "1", note: "n", priceType: "VAT", vatRate: 21, accountMovement: { shortCut: "M" }, centre: { shortCut: "S" }, jobOrder: { shortCut: "Z" }, operation: { shortCut: "O" }, company: { guid: GUID } }],
    isNotAccounting: false,
  };
  const { variables } = applyReplacedBlocks({ input: "cashVoucher", blocks: cashVoucherBlocks() }, { cashVoucher: {} }, voucher);
  const input = variables.cashVoucher;
  for (const [field, type] of [["normalItems", "NormalItemInput"], ["accountingItemsAcc", "AccountingItemAccInput"], ["accountingItemsTr", "AccountingItemTrInput"]]) {
    assert.deepEqual(Object.keys(input[field][0]).sort(), Object.keys(INPUT_TYPE_FIELDS[type]).sort(), `${field} ↔ ${type}`);
  }
  for (const type of ["LiabilityAccountingItemAccInputType", "ReceivableAccountingItemAccInputType", "InternalDocumentAccountingItemAccInputType"]) {
    const { variables: posted } = applyReplacedBlocks({ input: "d", blocks: postedDocumentBlocks() }, { d: {} }, { ...voucher, normalItems: [] });
    assert.deepEqual(Object.keys(posted.d.accountingItemsAcc[0]).sort(), Object.keys(INPUT_TYPE_FIELDS[type]).sort(), type);
  }
});

test("sameValue: decimals equal within rounding, lists by length and order", () => {
  assert.equal(sameValue(5.3907, 5.3908), true);
  assert.equal(sameValue(1, 1.01), false);
  assert.equal(sameValue([1, 2], [2, 1]), false);
  assert.equal(sameValue({ a: 1 }, { a: 1, b: undefined }), true);
});
