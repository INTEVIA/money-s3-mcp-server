// Copies of get_* with fields written by another path (#57, decisions 16 + 17):
//  - the exchange rate of order documents is a parameter written into
//    `currency` (like invoices, incl. the rule without currencyCode from #55);
//  - fields the input type writes by another path than their name
//    (`exchangeRate` → currency.exchangeRate, a document's `email` →
//    partnerAddress.email, `userField1` → userFields, an address's
//    `postalCode` / `country`, `partnerAddress.company.guid`) are never dropped
//    as read-only: mapped onto a parameter where the tool has one, otherwise
//    refused by create_* and compared with the stored record by update_*;
//  - flattened addresses (partnerAddress.businessAddress of invoices,
//    businessAddress of get_company, partnerAddress of order documents) are
//    mapped onto the flat parameters;
//  - messages name the parameter that writes the value instead of claiming
//    the tool does not write it (definitionSalePrices → salePrices).
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client; all data is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerCompanyTools } from "../dist/tools/companies.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerAccountingTools } from "../dist/tools/accounting.js";
import { registerEmployeeTools } from "../dist/tools/employees.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";
import { inputTypeAt } from "../dist/helpers/unknown-keys.js";
import { INPUT_TYPE_FIELDS } from "../dist/helpers/write-inputs.generated.js";
import { callToolOrInvalid } from "./support/validation.mjs";
import { kindOf, unwrap } from "./zod-schema.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const OTHER_GUID = "22222222-3333-4444-5555-666666666666";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

const fake = {
  queries: [],
  mutations: [],
  /** Fields of the stored record (merged into every lookup answer). */
  stored: {},
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    this.queries.push({ query, variables });
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    // Key checks of create_* (#69): the key is free.
    if (/query CreateKeyCheck_/.test(query)) return { [root]: { totalCount: 0, items: [] } };
    const item = { __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID, code: "HL", ...this.stored };
    return { [root]: { totalCount: 1, items: [item] } };
  },
  async mutate(mutation, variables) {
    this.mutations.push({ mutation, variables });
    const key = mutation.match(/\{\s*(\w+)\(/)[1];
    return { [key]: { guid: GUID, isSuccess: true } };
  },
  async waitForImport(guid) {
    return { success: true, state: "OK", guid };
  },
  formatError(error) {
    return error instanceof Error ? error : new Error(String(error));
  },
};

const registered = new Map();
let client;

before(async () => {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  const originalRegisterTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    registered.set(name, config.inputSchema);
    return originalRegisterTool(name, config, handler);
  };
  for (const register of [
    registerImportStatusTools, registerAgendaTools, registerCodebookTools, registerInvoiceTools,
    registerCompanyTools, registerDocumentTools, registerWarehouseTools, registerOrderTools,
    registerAccountingTools, registerEmployeeTools,
  ]) {
    register(server, fake);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
});
after(() => client?.close());
beforeEach(() => {
  fake.queries.length = 0;
  fake.mutations.length = 0;
  fake.stored = {};
});

const call = (name, args) => callToolOrInvalid(client, name, args);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const sent = () => Object.values(fake.mutations[0].variables).find((v) => v && typeof v === "object");

const ORDER_TOOLS = ["received_order", "issued_order", "received_offer", "issued_offer", "received_inquiry", "issued_inquiry"];
const INVOICE = { dateOfIssue: "2026-01-15", dateOfTaxing: "2026-01-15", dateOfMaturity: "2026-01-29" };

// ---------------------------------------------------------------------------
// Exchange rate of order documents
// ---------------------------------------------------------------------------

for (const entity of ORDER_TOOLS) {
  test(`create_${entity}: exchangeRate / exchangeRateAmount go into currency with currencyCode`, async () => {
    const r = await call(`create_${entity}`, { dateOfIssue: "2026-01-15", currencyCode: "EUR", exchangeRate: 26.5, exchangeRateAmount: 1 });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(sent().currency, { code: "EUR", exchangeRate: 26.5, exchangeRateAmount: 1 });
  });

  test(`create_${entity}: a rate without currencyCode is refused, the domestic 0 / 1 of a CZK copy left out`, async () => {
    const bad = await call(`create_${entity}`, { dateOfIssue: "2026-01-15", exchangeRate: 26.5 });
    assert.ok(bad.isError, text(bad));
    assert.match(text(bad), /exchangeRate se zapisuje jen spolu s currencyCode/);
    assert.equal(fake.mutations.length, 0);

    const domestic = await call(`create_${entity}`, { dateOfIssue: "2026-01-15", exchangeRate: 1, exchangeRateAmount: 1 });
    assert.ok(!domestic.isError, text(domestic));
    assert.equal("currency" in sent(), false);
  });

  test(`update_${entity}: a rate without currencyCode is compared with the stored one`, async () => {
    fake.stored = { exchangeRate: 25, exchangeRateAmount: 1 };
    const bad = await call(`update_${entity}`, { documentNumber: "D1", description: "x", exchangeRate: 24 });
    assert.ok(bad.isError, text(bad));
    assert.match(text(bad), /Kurz se liší od uloženého: exchangeRate \(uloženo 25, zadáno 24\)/);
    assert.equal(fake.mutations.length, 0);
    assert.ok(fake.queries.some((q) => /\bexchangeRate\b/.test(q.query)), "the lookup reads the stored rate");

    const same = await call(`update_${entity}`, { documentNumber: "D1", description: "x", exchangeRate: 25, exchangeRateAmount: 1 });
    assert.ok(!same.isError, text(same));
    assert.deepEqual(sent(), { documentNumber: "D1", description: "x" });

    fake.mutations.length = 0;
    const withCurrency = await call(`update_${entity}`, { documentNumber: "D1", currencyCode: "EUR", exchangeRate: 24 });
    assert.ok(!withCurrency.isError, text(withCurrency));
    assert.deepEqual(sent().currency, { code: "EUR", exchangeRate: 24 });
  });
}

// ---------------------------------------------------------------------------
// Fields written by another path, without a parameter: refused / compared
// ---------------------------------------------------------------------------

test("create_cash_voucher: exchangeRate of a get_* copy is refused with the path Money writes it by; 1 (CZK) is left out", async () => {
  const bad = await call("create_cash_voucher", { isExpense: false, exchangeRate: 25.2 });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Pole exchangeRate vrací get_cash_voucher, ale create_cash_voucher ho nezapisuje — nic se neodeslalo\. Money ho zapisuje jako currency\.exchangeRate/);
  assert.equal(fake.mutations.length, 0);

  const domestic = await call("create_cash_voucher", { isExpense: false, exchangeRate: 1, exchangeRateAmount: 1 });
  assert.ok(!domestic.isError, text(domestic));
  assert.equal(fake.mutations.length, 1);
});

test("update_cash_voucher: a changed exchangeRate is refused, the stored one left out", async () => {
  fake.stored = { exchangeRate: 25.2 };
  const bad = await call("update_cash_voucher", { guid: GUID, description: "x", exchangeRate: 24 });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Pole exchangeRate \(uloženo 25\.2, zadáno 24\) nejde přes update_cash_voucher změnit/);
  assert.match(text(bad), /Money ho zapisuje jako currency\.exchangeRate/);
  assert.equal(fake.mutations.length, 0);

  const same = await call("update_cash_voucher", { guid: GUID, description: "x", exchangeRate: 25.2 });
  assert.ok(!same.isError, text(same));
  assert.equal("exchangeRate" in sent(), false);
});

test("create_issued_order: email / phoneNumber / userField1 of get_issued_order are refused, not dropped", async () => {
  const r = await call("create_issued_order", { dateOfIssue: "2026-01-15", email: "a@example.invalid", phoneNumber: "123", userField1: "U1" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole email vrací get_issued_order, ale create_issued_order ho nezapisuje — nic se neodeslalo\. Money ho zapisuje jako partnerAddress\.email/);
  assert.match(text(r), /Pole phoneNumber .* partnerAddress\.phoneNumber/);
  assert.match(text(r), /Pole userField1 .* userFields/);
  assert.equal(fake.mutations.length, 0);
});

test("update_issued_order: email / userField1 equal to the stored record are left out, a changed one refused", async () => {
  fake.stored = { email: "a@example.invalid", userField1: "U1" };
  const same = await call("update_issued_order", { documentNumber: "OV1", description: "x", email: "a@example.invalid", userField1: "U1" });
  assert.ok(!same.isError, text(same));
  assert.deepEqual(sent(), { documentNumber: "OV1", description: "x" });

  fake.mutations.length = 0;
  const bad = await call("update_issued_order", { documentNumber: "OV1", description: "x", userField1: "U2" });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Pole userField1 \(uloženo "U1", zadáno "U2"\) nejde přes update_issued_order změnit/);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// Invoices: partnerAddress.company.guid, flattened business address, email
// ---------------------------------------------------------------------------

for (const kind of ["issued", "received"]) {
  test(`create_${kind}_invoice: a get_* partnerAddress (company.guid, businessAddress) is mapped onto the flat parameters`, async () => {
    const r = await call(`create_${kind}_invoice`, {
      ...INVOICE,
      partnerAddress: {
        identificationNumber: "12345678",
        company: { id: 5, guid: OTHER_GUID },
        businessAddress: { name: "Firma s.r.o.", street: "Hlavní 1", municipality: "Praha", postalCode: "11000", country: "Česká republika" },
      },
    });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(sent().partnerAddress, {
      guid: OTHER_GUID,
      identificationNumber: "12345678",
      businessAddress: {
        name: "Firma s.r.o.",
        street: "Hlavní 1",
        municipality: "Praha",
        municipalityPostalCode: { postalCode: "11000" },
        countryName: "Česká republika",
      },
    });
  });

  test(`update_${kind}_invoice: a changed company.guid is sent (re-linking), a contradicting partnerAddress.guid refused`, async () => {
    const r = await call(`update_${kind}_invoice`, { guid: GUID, partnerAddress: { company: { id: 5, guid: OTHER_GUID } } });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(sent().partnerAddress, { guid: OTHER_GUID });

    fake.mutations.length = 0;
    const bad = await call(`update_${kind}_invoice`, { guid: GUID, partnerAddress: { guid: GUID, company: { guid: OTHER_GUID } } });
    assert.ok(bad.isError, text(bad));
    assert.match(text(bad), /partnerAddress\.company\.guid .* se liší od parametru partnerAddress\.guid/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`update_${kind}_invoice: a changed partner name from businessAddress is written, not refused`, async () => {
    const r = await call(`update_${kind}_invoice`, { guid: GUID, partnerAddress: { businessAddress: { name: "Nová firma" } } });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(sent().partnerAddress, { businessAddress: { name: "Nová firma" } });
  });

  test(`create_${kind}_invoice: the document's email / phoneNumber go into partnerAddress`, async () => {
    const r = await call(`create_${kind}_invoice`, { ...INVOICE, email: "a@example.invalid", phoneNumber: "123", partnerAddress: { identificationNumber: "1" } });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(sent().partnerAddress, { identificationNumber: "1", email: "a@example.invalid", phoneNumber: "123" });

    fake.mutations.length = 0;
    const bad = await call(`create_${kind}_invoice`, { ...INVOICE, email: "a@example.invalid", partnerAddress: { email: "b@example.invalid" } });
    assert.ok(bad.isError, text(bad));
    assert.match(text(bad), /Pole email .* se liší od parametru partnerAddress\.email/);
    assert.equal(fake.mutations.length, 0);
  });
}

// ---------------------------------------------------------------------------
// Company: businessAddress of get_company → name / street / municipality / countryName
// ---------------------------------------------------------------------------

test("create_company: businessAddress of get_company is mapped onto the flat parameters", async () => {
  const r = await call("create_company", {
    businessAddress: { name: "Firma s.r.o.", street: "Hlavní 1", municipality: "Praha", countryName: "Česká republika" },
    identificationNumber: "12345678",
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().businessAddress, { name: "Firma s.r.o.", street: "Hlavní 1", municipality: "Praha", countryName: "Česká republika" });
});

test("update_company: a changed businessAddress.name is written (the issue's reproduction), not refused", async () => {
  fake.stored = { businessAddress: { name: "Stará firma" } };
  const r = await call("update_company", { guid: GUID, businessAddress: { name: "Nová firma" } });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().businessAddress, { name: "Nová firma" });
});

// ---------------------------------------------------------------------------
// Order documents: partnerAddress of get_* → partnerName / partnerIdentificationNumber
// ---------------------------------------------------------------------------

test("update_received_order: partnerAddress.businessAddress.name / identificationNumber are written, the street compared", async () => {
  fake.stored = { partnerAddress: { company: { id: 3 } } };
  const r = await call("update_received_order", {
    documentNumber: "OP1",
    partnerAddress: { company: { id: 3 }, identificationNumber: "12345678", businessAddress: { name: "Nová firma" } },
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().partnerAddress, { identificationNumber: "12345678", businessAddress: { name: "Nová firma" } });

  fake.mutations.length = 0;
  fake.stored = { partnerAddress: { businessAddress: { street: "Stará 1" } } };
  const bad = await call("update_received_order", {
    documentNumber: "OP1",
    partnerAddress: { businessAddress: { name: "Nová firma", street: "Nová 2" } },
  });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Pole partnerAddress\.businessAddress\.street \(uloženo "Stará 1", zadáno "Nová 2"\) nejde přes update_received_order změnit/);
  assert.equal(fake.mutations.length, 0);
});

test("create_issued_order: a get_* partnerAddress with a postal code it cannot write is refused with the input path", async () => {
  const r = await call("create_issued_order", {
    dateOfIssue: "2026-01-15",
    partnerAddress: { businessAddress: { name: "Firma", postalCode: "11000" } },
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole partnerAddress\.businessAddress\.postalCode .* nezapisuje — nic se neodeslalo\. Money ho zapisuje jako partnerAddress\.businessAddress\.municipalityPostalCode\.postalCode/);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// Walked addresses: only what get_* returns there is a read-only part (#57 review)
// ---------------------------------------------------------------------------

test("create_company / update_company: a key get_company does not return in businessAddress is refused, not dropped", async () => {
  for (const [name, args] of [
    ["create_company", {}],
    ["update_company", { guid: GUID }],
  ]) {
    fake.mutations.length = 0;
    const unknown = await call(name, { ...args, businessAddress: { name: "N", foo: "x" } });
    assert.ok(unknown.isError, text(unknown));
    assert.match(text(unknown), /Neznámé pole businessAddress\.foo — nic se neodeslalo/);
    assert.equal(fake.mutations.length, 0);

    // get_company has no postal code in businessAddress: a changed PSČ must not vanish silently
    fake.stored = { businessAddress: { name: "N", postalCode: "12000" } };
    const postal = await call(name, { ...args, businessAddress: { name: "N", postalCode: "11000" } });
    assert.ok(postal.isError, text(postal));
    assert.match(text(postal), /Neznámé pole businessAddress\.postalCode — nic se neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  }
});

test("create_issued_invoice: an unknown key in partnerAddress.businessAddress is refused, not dropped", async () => {
  const r = await call("create_issued_invoice", {
    ...INVOICE,
    items: [{ description: "Zboží", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" }],
    partnerAddress: { businessAddress: { name: "N", foo: "x" } },
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole partnerAddress\.businessAddress\.foo — nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

test("create_issued_order / update_issued_order: unknown keys in partnerAddress and its businessAddress are refused", async () => {
  for (const [name, args] of [
    ["create_issued_order", { dateOfIssue: "2026-01-15" }],
    ["update_issued_order", { documentNumber: "OV1" }],
  ]) {
    fake.mutations.length = 0;
    const r = await call(name, { ...args, partnerAddress: { businessAddress: { name: "N", foo: "x" }, bar: 1 } });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /Neznámé pole partnerAddress\.businessAddress\.foo — nic se neodeslalo/);
    assert.match(text(r), /Neznámé pole partnerAddress\.bar — nic se neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  }
});

// ---------------------------------------------------------------------------
// Messages name the parameter that writes the value
// ---------------------------------------------------------------------------

test("create_warehouse_stock: definitionSalePrices of get_warehouse_stock is refused with a hint to salePrices", async () => {
  const r = await call("create_warehouse_stock", {
    articleGuid: GUID,
    warehouseCode: "HL",
    definitionSalePrices: [{ salePricesMethod: "CUSTOM", salePrices: [{ price: 10 }] }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole definitionSalePrices vrací get_warehouse_stock, ale create_warehouse_stock ho v této podobě nezapisuje — nic se neodeslalo\. Hodnotu zadej parametrem salePrices\./);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// Regression: no read-only key is writable by a nested path unnoticed
// ---------------------------------------------------------------------------

/**
 * Read-only keys whose name also appears as a field of a nested input object
 * of the same level, reviewed one by one (#57): none of them is the same data
 * written by another path. Key = `<level>:<key> → <nested input fields>`.
 *
 * Limitation: the test matches only the same name exactly one level deeper
 * (`field.sub`). A field written under another name (`address` →
 * `businessAddress`) or by a deeper path (`postalCode` →
 * `municipalityPostalCode.postalCode`) is not found here — such cases are
 * listed by hand in WRITTEN_THROUGH and covered by their own tests above.
 */
const REVIEWED_NOT_WRITTEN_THROUGH = {
  // A document's own bar code — not the items' bar codes
  "<top>:barCode → items.barCode": "čárový kód dokladu, ne položek",
  "<top>:barCode → items.barCode,proformaItems.barCode": "čárový kód dokladu, ne položek",
  // Warehouse stock: data of the article card, written by update_article
  "<top>:barCode → article.barCode": "údaj karty artiklu (update_article)",
  "<top>:catalogue → article.catalogue": "údaj karty artiklu (update_article)",
  "<top>:description → article.description": "údaj karty artiklu (update_article)",
  "<top>:mainMeasureUnit → article.mainMeasureUnit": "údaj karty artiklu (update_article)",
  "<top>:plu → article.plu": "údaj karty artiklu (update_article)",
  "<top>:shortCut → accountAssignmentPurchaseAcc.shortCut,accountAssignmentPurchaseTr.shortCut,accountAssignmentSaleAcc.shortCut,accountAssignmentSaleTr.shortCut,article.shortCut,operations.shortCut,warehouseGroup.shortCut":
    "zkratka zásoby = zkratka artiklu (update_article), ostatní jsou odkazy na jiné záznamy",
  // The record's own identifiers — not those of referenced records
  "<top>:guid → deliveryAddress.guid,partnerAddress.guid,transferWarehouse.guid": "GUID dokladu, ne adresy / skladu",
  "<top>:id → eshop.id,priceLists.id": "ID firmy, ne e-shopu / ceníku",
  // Invoice: the payment document number of the invoice, not of its payments (read only, decision 14)
  "<top>:paymentDocumentNumber → payments.paymentDocumentNumber": "údaj faktury, úhrady se nezapisují (rozhodnutí 14)",
  // Stock items: article card data and the item's own type
  "items:barCode → article.barCode,serialNumbers.barCode": "údaj karty artiklu / sériových čísel",
  "items:catalogue → article.catalogue": "údaj karty artiklu (update_article)",
  "items:plu → article.plu": "údaj karty artiklu (update_article)",
  "items:shortCut → article.shortCut,centre.shortCut,jobOrder.shortCut,operation.shortCut,priceLevel.shortCut": "zkratka artiklu, ostatní jsou odkazy",
  "items:warranty → article.warranty": "údaj karty artiklu (update_article)",
  "items:warrantyType → article.warrantyType": "údaj karty artiklu (update_article)",
  "items:type → relatedDocuments.type": "typ položky, ne souvisejícího dokladu",
};

function objectsIn(schema, path, out = []) {
  const s = unwrap(schema);
  switch (kindOf(s)) {
    case "object":
      out.push({ path, schema: s });
      for (const [k, v] of Object.entries(s.shape)) objectsIn(v, [...path, k], out);
      break;
    case "array":
      objectsIn(s._zod.def.element, [...path, 0], out);
      break;
    case "union":
      for (const o of s._zod.def.options) objectsIn(o, path, out);
      break;
    default:
      break;
  }
  return out;
}

test("#57 every read-only key is checked against the nested input types of its level (nothing writable dropped unnoticed)", () => {
  const found = new Set();
  for (const [name, schema] of registered) {
    if (!/^(create|update)_/.test(name)) continue;
    for (const { path, schema: obj } of objectsIn(schema, [])) {
      const rules = obj.levelRules;
      if (!rules) continue;
      const fields = INPUT_TYPE_FIELDS[inputTypeAt(name, path)] ?? {};
      for (const key of rules.readOnly) {
        if (key === "__typename") continue;
        const nested = [];
        for (const [field, type] of Object.entries(fields)) {
          for (const sub of Object.keys(INPUT_TYPE_FIELDS[type] ?? {})) {
            if (sub.toLowerCase() === key.toLowerCase()) nested.push(`${field}.${sub}`);
          }
        }
        if (nested.length === 0) continue;
        const level = path.filter((p) => typeof p === "string").join(".") || "<top>";
        const id = `${level}:${key} → ${nested.join(",")}`;
        found.add(id);
        assert.ok(
          id in REVIEWED_NOT_WRITTEN_THROUGH,
          `${name}: ${id} — read-only, but a nested input field has its name. ` +
            "If it is the same data, add it to WRITTEN_THROUGH (helpers/unknown-keys.ts) or map it onto a parameter; " +
            "otherwise review it into REVIEWED_NOT_WRITTEN_THROUGH.",
        );
      }
    }
  }
  for (const id of Object.keys(REVIEWED_NOT_WRITTEN_THROUGH)) assert.ok(found.has(id), `stale review entry: ${id}`);
});

test("create_cash_voucher: partnerAddress of get_cash_voucher → partnerName / partnerIco, the street refused", async () => {
  const r = await call("create_cash_voucher", {
    isExpense: false,
    partnerAddress: { identificationNumber: "12345678", address: { name: "Firma" } },
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().partnerAddress, { businessAddress: { name: "Firma" }, identificationNumber: "12345678" });

  fake.mutations.length = 0;
  const bad = await call("create_cash_voucher", {
    isExpense: false,
    partnerAddress: { address: { name: "Firma", street: "Hlavní 1" } },
  });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Pole partnerAddress\.address\.street vrací get_cash_voucher, ale create_cash_voucher ho nezapisuje — nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// Review !55 (#58): address-book link, input paths in hints, reference keys
// ---------------------------------------------------------------------------

// Every order-document update_* (#59): orders, offers and inquiries, received and issued
for (const [name, args] of [
  ["update_received_order", { documentNumber: "OP1" }],
  ["update_issued_order", { documentNumber: "OV1" }],
  ["update_received_offer", { documentNumber: "NP1" }],
  ["update_issued_offer", { documentNumber: "NV1" }],
  ["update_received_inquiry", { documentNumber: "PP1" }],
  ["update_issued_inquiry", { documentNumber: "PV1" }],
]) {
  test(`${name}: partnerAddress.company of a get_* copy is compared with the stored link, a different one refused`, async () => {
    fake.stored = { partnerAddress: { company: { id: 3 } } };
    const same = await call(name, { ...args, description: "x", partnerAddress: { company: { id: 3 }, businessAddress: { name: "Firma" } } });
    assert.ok(!same.isError, text(same));
    assert.deepEqual(sent().partnerAddress, { businessAddress: { name: "Firma" } });
    assert.ok(fake.queries.some((q) => /partnerAddress\s*\{[^}]*company\s*\{\s*id/.test(q.query)), "the lookup reads the stored link");

    fake.mutations.length = 0;
    const other = await call(name, { ...args, description: "x", partnerAddress: { company: { id: 5 }, businessAddress: { name: "Firma" } } });
    assert.ok(other.isError, text(other));
    assert.match(text(other), /Pole partnerAddress\.company \(uloženo \{"id":3\}, zadáno \{"id":5\}\) nejde přes .* změnit — nic se neodeslalo/);
    assert.match(text(other), /Vazbu dokladu na firmu z adresáře \(company\) přes update změnit nejde/);
    assert.equal(fake.mutations.length, 0);
  });
}

test("create_received_order: partnerAddress.company of a get_* copy is left out (a new document, no link parameter)", async () => {
  const r = await call("create_received_order", { dateOfIssue: "2026-01-15", partnerAddress: { company: { id: 3 }, businessAddress: { name: "Firma" } } });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().partnerAddress, { businessAddress: { name: "Firma" } });
});

for (const name of ["create_received_slip", "create_issued_order"]) {
  test(`${name}: street / municipality of a get_* partnerAddress are refused with the input path Money writes them by`, async () => {
    const args = name === "create_issued_order" ? { dateOfIssue: "2026-01-15" } : {};
    const r = await call(name, { ...args, partnerAddress: { businessAddress: { name: "Firma", street: "Hlavní 1", municipality: "Praha" } } });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /Pole partnerAddress\.businessAddress\.street .* nezapisuje — nic se neodeslalo\. Money ho zapisuje jako partnerAddress\.businessAddress\.street, pro to ale nástroj nemá parametr/);
    assert.match(text(r), /Pole partnerAddress\.businessAddress\.municipality .* Money ho zapisuje jako partnerAddress\.businessAddress\.municipality/);
    assert.equal(fake.mutations.length, 0);
  });
}

test("create_cash_voucher: the hint names the input path (address is written as businessAddress)", async () => {
  const r = await call("create_cash_voucher", { isExpense: false, partnerAddress: { address: { name: "Firma", street: "Hlavní 1" } } });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole partnerAddress\.address\.street .* Money ho zapisuje jako partnerAddress\.businessAddress\.street/);
});

test("update_issued_invoice: partnerAddress.company without guid names the parameter at its full path", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, partnerAddress: { company: { id: 5 } } });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole partnerAddress\.company nemá vyplněný klíč \(guid\) — nic se neodeslalo\. Odkaz zadej parametrem partnerAddress\.guid\./);
  assert.equal(fake.mutations.length, 0);
});

test("an unknown key inside an ordinary reference (centre: { shortCut, foo }) is refused, not dropped", async () => {
  for (const [name, args] of [
    ["create_issued_invoice", { ...INVOICE, items: [{ description: "Zboží", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" }] }],
    ["update_issued_invoice", { guid: GUID }],
  ]) {
    fake.mutations.length = 0;
    const r = await call(name, { ...args, centre: { shortCut: "S1", foo: "x" } });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /Neznámé pole centre\.foo — nic se neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  }
});
