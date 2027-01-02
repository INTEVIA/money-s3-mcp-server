// Data from get_* in write arguments (#50, decision 16; #51, #53):
//  - references returned by get_* (centre { shortCut }, warehouse { code },
//    article { guid }, accountAssignment { accountAssignmentAcc { shortCut } },
//    priceLevel { shortCut }, …) are mapped onto the write parameter
//    (centreShortCut, warehouseCode, articleGuid, …) and really sent — items of
//    an update replace the whole list, so a dropped reference would vanish from
//    the document; a reference and its parameter with different values are
//    refused, nothing is sent,
//  - a field that differs from a parameter only in case (`shortcut` of
//    get_article → `shortCut`, #51) is mapped the same way,
//  - null / empty values from get_* are left out, also for parameters (#53),
//  - only read-only fields (no counterpart in the mutation's input type, derived
//    from docs/schema.graphql into src/helpers/write-inputs.generated.ts) are
//    dropped whatever their value; writable data without a parameter is refused.
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client; all data is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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
import { isEmptyValue, levelRulesOf } from "../dist/helpers/unknown-keys.js";
import { MUTATION_INPUT_TYPES } from "../dist/helpers/write-inputs.generated.js";
import { MUTATION_DEFINITION_DEFAULTS } from "../dist/helpers/definition-xml-transfer.js";
import { callToolOrInvalid } from "./support/validation.mjs";
import { kindOf, unwrap } from "./zod-schema.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const ARTICLE = "99999999-8888-4777-8666-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";
const REGISTER = [
  registerImportStatusTools, registerAgendaTools, registerCodebookTools, registerInvoiceTools,
  registerCompanyTools, registerDocumentTools, registerWarehouseTools, registerOrderTools,
  registerAccountingTools, registerEmployeeTools,
];

const fake = {
  queries: [],
  mutations: [],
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
    return { [root]: { totalCount: 1, items: [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID, code: "HL", catalogue: "KAT-1" }] } };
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
  for (const register of REGISTER) register(server, fake);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
});
after(() => client?.close());
beforeEach(() => {
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

const call = (name, args) => callToolOrInvalid(client, name, args);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
/** Record input of the single mutation sent. */
function sent() {
  assert.equal(fake.mutations.length, 1, "exactly one mutation");
  const variables = fake.mutations[0].variables;
  return Object.entries(variables).find(([key]) => key !== "definitionXMLTransfer")[1];
}

const INVOICE_UPDATES = ["update_issued_invoice", "update_received_invoice"];
const ORDER_UPDATES = [
  "update_received_order", "update_issued_order", "update_received_offer",
  "update_issued_offer", "update_received_inquiry", "update_issued_inquiry",
];
const IN_STORE_UPDATES = [
  "update_received_slip", "update_issued_slip", "update_sale_slip",
  "update_transfer_note", "update_received_delivery_note", "update_issued_delivery_note",
];
const baseArgs = (name) => (INVOICE_UPDATES.includes(name) ? { guid: GUID } : { documentNumber: "D0001" });
const ITEM = { description: "Zboží", amount: 2, unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT" };

/** Unwrap optional / default / array / effects down to the object schema. */
function objectAt(schema, key) {
  let s = schema.shape[key];
  for (;;) {
    s = unwrap(s);
    if (kindOf(s) === "array") s = s._zod.def.element;
    else return s;
  }
}

/**
 * A get_*-like value for every reference of a level: `{ centre: { shortCut:
 * "V-centreShortCut", name: "Popis" }, accountAssignment: { accountAssignmentAcc:
 * { shortCut: … } }, … }`, plus the expected sent value per reference.
 */
function referenceRecord(rules) {
  const record = {};
  const expected = [];
  for (const [key, refs] of rules.references) {
    for (const ref of refs) {
      const value = ref.param.endsWith("Guid") ? ARTICLE : `V-${ref.param}`;
      let node = (record[key] ??= { name: "Popis odkazovaného záznamu", id: 77 });
      for (const part of ref.path.slice(1, -1)) node = node[part] ??= {};
      // Two read paths for one parameter (Acc / Tr) get the same value
      node[ref.path.at(-1)] = value;
      expected.push({ key, leaf: ref.path.at(-1), path: ref.path, value, param: ref.param });
    }
  }
  return { record, expected };
}

/** Numeric parameters among the references (exchangeRateAmount) get a number. */
function fixNumbers(schema, record, expected) {
  for (const e of expected) {
    if (kindOf(unwrap(schema.shape[e.param])) === "number") {
      e.value = 3;
      const node = record[e.key];
      if (node && e.leaf in node) node[e.leaf] = 3;
    }
  }
}

// ---------------------------------------------------------------------------
// The issue's reproductions
// ---------------------------------------------------------------------------

test("#50 update_received_order: item references from get_received_order are sent (centre, job order, operation, warehouse, article, price level)", async () => {
  const item = {
    ...ITEM,
    sequence: null,
    centre: { shortCut: "STR1", name: "Středisko" },
    jobOrder: { shortCut: "Z1", name: "Zakázka" },
    operation: { shortCut: "C1", name: "Činnost" },
    warehouse: { id: 3, code: "HL", name: "Hlavní sklad" },
    article: { id: 9, guid: ARTICLE, description: "Šroub", shortcut: "SR01" },
    priceLevel: { shortCut: "VO", name: "Velkoobchod" },
    dateOfSettled: null,
    __typename: "OrderDocumentItem",
  };
  const r = await call("update_received_order", { documentNumber: "OP001", items: [item] });
  assert.ok(!r.isError, text(r));
  const [sentItem] = sent().items;
  assert.deepEqual(sentItem.centre, { shortCut: "STR1" });
  assert.deepEqual(sentItem.jobOrder, { shortCut: "Z1" });
  assert.deepEqual(sentItem.operation, { shortCut: "C1" });
  assert.deepEqual(sentItem.warehouse, { code: "HL" });
  // The article goes with its catalogue: Money pairs it by catalogue / bar code / PLU, not by GUID (#24).
  assert.deepEqual(sentItem.article, { guid: ARTICLE, catalogue: "KAT-1" });
  assert.deepEqual(sentItem.priceLevel, { shortCut: "VO" });
  assert.equal(sentItem.description, "Zboží");
});

test("#50 create_issued_invoice: the header centre { shortCut } from get_issued_invoice is sent", async () => {
  const r = await call("create_issued_invoice", {
    dateOfIssue: "2026-01-15", dateOfTaxing: "2026-01-15", dateOfMaturity: "2026-01-29",
    centre: { shortCut: "S", name: "Středisko" },
    items: [ITEM],
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().centre, { shortCut: "S" });
});

test("#50 update_issued_invoice: header and item references incl. předkontace and členění DPH are sent", async () => {
  const r = await call("update_issued_invoice", {
    guid: GUID,
    centre: { shortCut: "S1" },
    accountAssignment: { accountAssignmentAcc: { shortCut: "1P", type: "INVOICES_ISSUED" } },
    vatClassification: { shortCut: "19Ř", description: "Tuzemsko" },
    currency: { code: "EUR", exchangeRateAmount: 1, country: { code: "DE" } },
    exchangeRate: 25.1,
    items: [{
      ...ITEM,
      type: "NORMAL",
      centre: { shortCut: "S1" },
      accountAssignment: { accountAssignmentAcc: { shortCut: "1P" } },
      vatClassification: { shortCut: "19Ř", description: "Tuzemsko" },
    }],
  });
  assert.ok(!r.isError, text(r));
  const input = sent();
  assert.deepEqual(input.centre, { shortCut: "S1" });
  assert.deepEqual(input.accountAssignment, { shortCut: "1P" });
  assert.deepEqual(input.vatClassification, { shortCut: "19Ř" });
  assert.deepEqual(input.currency, { code: "EUR", exchangeRate: 25.1, exchangeRateAmount: 1 });
  assert.deepEqual(input.items[0].centre, { shortCut: "S1" });
  assert.deepEqual(input.items[0].accountAssignment, { shortCut: "1P" });
  assert.deepEqual(input.items[0].vatClassification, { shortCut: "19Ř" });
});

// ---------------------------------------------------------------------------
// Regression for every update with items: get_* item + header → all references sent
// ---------------------------------------------------------------------------

// In-store document updates take no items: Money ignores them (#24).
for (const name of [...INVOICE_UPDATES, ...ORDER_UPDATES]) {
  test(`${name}: every reference get_* returns in the header and in items is sent`, async () => {
    const schema = registered.get(name);
    const itemSchema = objectAt(schema, "items");
    const header = referenceRecord(levelRulesOf(schema));
    const item = referenceRecord(levelRulesOf(itemSchema));
    fixNumbers(schema, header.record, header.expected);
    fixNumbers(itemSchema, item.record, item.expected);
    for (const key of ["centre", "jobOrder", "operation"]) {
      assert.ok(item.expected.some((e) => e.key === key), `${name}: items have no ${key} reference`);
    }
    if (ORDER_UPDATES.includes(name)) {
      for (const key of ["warehouse", "article", "priceLevel"]) {
        assert.ok(item.expected.some((e) => e.key === key), `${name}: items have no ${key} reference`);
      }
    }
    if (INVOICE_UPDATES.includes(name)) {
      for (const key of ["accountAssignment", "vatClassification"]) {
        assert.ok(item.expected.some((e) => e.key === key), `${name}: items have no ${key} reference`);
      }
    }
    const r = await call(name, { ...baseArgs(name), ...header.record, items: [{ ...ITEM, ...item.record }] });
    assert.ok(!r.isError, text(r));
    const input = sent();
    for (const e of header.expected) {
      const target = input[e.key];
      // the same path in the input (partnerAddress.businessAddress.name ← partnerName, #57), else the reference key
      const same = e.path.reduce((node, part) => node?.[part], input);
      assert.equal(same ?? target?.[e.leaf] ?? target?.shortCut, e.value, `${name}: header ${e.key} → ${e.param} not sent: ${JSON.stringify(input[e.key])}`);
    }
    for (const e of item.expected) {
      const target = input.items[0][e.key];
      assert.equal(target?.[e.leaf] ?? target?.shortCut, e.value, `${name}: item ${e.key} → ${e.param} not sent: ${JSON.stringify(target)}`);
      assert.equal("name" in (target ?? {}), false, `${name}: the referenced record's name was sent`);
    }
  });
}

for (const name of IN_STORE_UPDATES) {
  test(`${name}: items are refused — Money ignores them on a stock document update (#24)`, async () => {
    const r = await call(name, { documentNumber: "PR001", description: "Popis", items: [ITEM] });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /items/);
    assert.equal(fake.mutations.length, 0);
  });
}

// ---------------------------------------------------------------------------
// Conflicts and incomplete references
// ---------------------------------------------------------------------------

test("a reference and its parameter with different values are refused, nothing is sent", async () => {
  const r = await call("update_received_order", {
    documentNumber: "OP001",
    items: [{ ...ITEM, centre: { shortCut: "A" }, centreShortCut: "B" }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole items\[0\]\.centre\.shortCut \("A"\) se liší od parametru items\[0\]\.centreShortCut \("B"\) — nic se neodeslalo/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("a reference and its parameter with the same value go through once", async () => {
  const r = await call("update_received_order", {
    documentNumber: "OP001",
    items: [{ ...ITEM, centre: { shortCut: "A" }, centreShortCut: "A" }],
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().items[0].centre, { shortCut: "A" });
});

test("a reference without its key (only the name) is refused with the parameter to use", async () => {
  const r = await call("update_received_order", {
    documentNumber: "OP001",
    items: [{ ...ITEM, centre: { name: "Středisko Praha" } }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole items\[0\]\.centre nemá vyplněný klíč \(shortCut\) — nic se neodeslalo\. Odkaz zadej parametrem items\[0\]\.centreShortCut/);
  assert.equal(fake.mutations.length, 0);
});

test("a reference given as a plain string is refused with the parameter to use", async () => {
  const r = await call("update_received_order", { documentNumber: "OP001", centre: "S1" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole centre je odkaz na jiný záznam a zadává se parametrem centreShortCut, nebo jako objekt \(\{ shortCut: … \}\), jak ho vrací get_received_order — ne jako samotná hodnota\. Nic se neodeslalo\./);
  assert.doesNotMatch(text(r), /nezapisuje/);
  assert.equal(fake.mutations.length, 0);
});

test("payOn of get_issued_invoice maps onto paymentAccountShortCut", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, payOn: { shortCut: "BU", description: "Banka" } });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().payOn, { shortCut: "BU" });
});

test("a writable reference the tool has no parameter for: a different value is refused (update never changes the numerical series, #54)", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, description: "x", numericalSerie: { prefix: "FV", number: 7 } });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole numericalSerie \(uloženo null, zadáno .*\) nejde přes update_issued_invoice změnit — nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

test("a scalar for a nested reference shows the nested object shape", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, accountAssignment: "1FV" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /parametrem accountAssignmentShortCut, nebo jako objekt \(\{ accountAssignmentAcc: \{ shortCut: … \} \} \/ \{ accountAssignmentTr: \{ shortCut: … \} \}\)/);
  assert.equal(fake.mutations.length, 0);
});

test("accountAssignmentTr from get_* (daňová evidence) maps onto accountAssignmentShortCut (#54)", async () => {
  const r = await call("update_issued_invoice", {
    guid: GUID,
    accountAssignment: { accountAssignmentAcc: null, accountAssignmentTr: { shortCut: "1FVTR", type: "INCOME" } },
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(sent().accountAssignment, { shortCut: "1FVTR" });
});

// ---------------------------------------------------------------------------
// #51: shortcut (get_article) → shortCut
// ---------------------------------------------------------------------------

test("#51 update_article: shortcut from get_article renames the article (sent as shortCut)", async () => {
  const r = await call("update_article", { guid: GUID, shortcut: "NOVA", description: "Nový popis" });
  assert.ok(!r.isError, text(r));
  const input = sent();
  assert.equal(input.shortCut, "NOVA");
  assert.equal(input.description, "Nový popis");
  assert.equal("shortcut" in input, false);
});

test("#51 create_article: shortcut from get_article is sent as shortCut", async () => {
  const r = await call("create_article", { description: "Šroub", shortcut: "SR01" });
  assert.ok(!r.isError, text(r));
  assert.equal(sent().shortCut, "SR01");
});

test("#51 shortcut and shortCut with different values are refused, nothing is sent", async () => {
  const r = await call("update_article", { guid: GUID, shortcut: "A", shortCut: "B" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole shortcut \("A"\) se liší od parametru shortCut \("B"\)/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// #53: null / empty values from get_*
// ---------------------------------------------------------------------------

test("#53 update_issued_invoice: a parameter given as null (unfilled field of get_*) counts as not given", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, description: "Popis", specificSymbol: null, variableSymbol: null });
  assert.ok(!r.isError, text(r));
  const input = sent();
  assert.equal(input.description, "Popis");
  assert.equal("specificSymbol" in input, false);
  assert.equal("variableSymbol" in input, false);
});

test("#53 update_company: null fields of get_company are left out", async () => {
  const r = await call("update_company", { guid: GUID, name: "Firma", email: null, www: null, discount: null, bankAccounts: [] });
  assert.ok(!r.isError, text(r));
  const input = JSON.stringify(sent());
  for (const key of ["email", "www", "discount", "bankAccounts"]) assert.equal(input.includes(`"${key}"`), false, key);
});

test("#53 an update of nothing but nulls is still refused as a no-op", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, description: null });
  assert.ok(r.isError, text(r));
  assert.equal(fake.mutations.length, 0);
});

test("isEmptyValue: null, [], objects and lists of nulls are empty; 0, false and '' are not", () => {
  for (const v of [null, undefined, [], [null], {}, { a: null, __typename: "X" }, { a: { b: null } }, [{ a: null }]]) {
    assert.equal(isEmptyValue(v), true, JSON.stringify(v));
  }
  for (const v of [0, false, "", "x", { a: 0 }, [1]]) assert.equal(isEmptyValue(v), false, JSON.stringify(v));
});

// ---------------------------------------------------------------------------
// The generated input map
// ---------------------------------------------------------------------------

test("write-inputs.generated.ts is up to date with docs/schema.graphql", () => {
  const schemaPath = process.env.MONEY_S3_SCHEMA ?? fileURLToPath(new URL("../docs/schema.graphql", import.meta.url));
  assert.ok(fs.existsSync(schemaPath));
  const script = fileURLToPath(new URL("../scripts/generate-write-inputs.mjs", import.meta.url));
  const res = spawnSync(process.execPath, [script, schemaPath, "--check"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
});

test("every create/update mutation with a definition default has its input type in the generated map", () => {
  for (const field of Object.keys(MUTATION_DEFINITION_DEFAULTS)) {
    assert.ok(MUTATION_INPUT_TYPES[field], `${field} has no input type`);
  }
});

test("a reference with only a further field (currency without code) is refused", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, currency: { exchangeRateAmount: 1 } });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole currency nemá vyplněný klíč \(code\) — nic se neodeslalo\. Odkaz zadej parametrem currencyCode/);
  assert.equal(fake.mutations.length, 0);
});
