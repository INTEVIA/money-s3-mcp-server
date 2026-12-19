// Fields from get_* that update_* cannot write (#54, decision 17):
// numericalSerie, vatRateSummary, an item's plu, … — writable in the mutation's
// input type, but the tool has no parameter for them. A record copied from
// get_* into update_* must go through: such a field is compared with the stored
// record (the update guard reads it anyway, now with these fields selected):
// the same value → left out silently, a different value → refused, nothing is
// sent. create_* keeps refusing them, but drops the record's own guid (a copy
// is a new record, #54).
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client; all data is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildSchema, parse, validate } from "graphql";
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
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";
import {
  matchesStored,
  readTreeAt,
  readTreeForWriteTool,
  rejectUnknownKeys,
  runWithUnchangeableFields,
  unchangeableFieldsOf,
} from "../dist/helpers/unknown-keys.js";
import { z } from "zod";
import { callToolOrInvalid } from "./support/validation.mjs";
import { unwrap } from "./zod-schema.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

const fake = {
  queries: [],
  mutations: [],
  /** Fields of the stored record (merged into every lookup answer). */
  stored: {},
  /** Records per year for year-scoped codebooks (overrides `stored`). */
  perYear: undefined,
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    this.queries.push({ query, variables });
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2025 }, { id: "002", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    const base = { __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID, code: "HL", catalogue: "KAT-1", dateFrom: "2026-01-01T00:00:00" };
    const items = this.perYear
      ? Object.entries(this.perYear).map(([year, fields], i) => ({ ...base, id: i + 1, year: Number(year), ...fields }))
      : [{ ...base, ...this.stored }];
    return { [root]: { totalCount: items.length, items } };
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


/** Every update tool: identifying arguments and one changed field (as in test/update-guard.test.mjs). */
const UPDATE_TOOLS = {
  update_job_order: { key: { shortCut: "ZAK1" }, change: { name: "Nový název" } },
  update_operation: { key: { shortCut: "CIN1" }, change: { name: "Nový název" } },
  update_vat_classification: { key: { shortCut: "19Ř01", dateFrom: "2026-01-01" }, change: { description: "Popis" } },
  update_vat_accounting_acc: { key: { shortCut: "DPH1" }, change: { description: "Popis" } },
  update_vat_accounting_tr: { key: { shortCut: "DPH1" }, change: { description: "Popis" } },
  update_account_assignment_acc: { key: { shortCut: "1FV" }, change: { description: "Popis" } },
  update_account_assignment_tr: { key: { shortCut: "1FV" }, change: { description: "Popis" } },
  update_account_chart: { key: { account: "311000" }, change: { name: "Odběratelé" } },
  update_account_movement: { key: { shortCut: "P1" }, change: { description: "Popis" } },
  update_centre: { key: { shortCut: "STR1" }, change: { name: "Nový název" } },
  update_bank_account_cash_box: { key: { shortCut: "BAN" }, change: { description: "Popis" } },
  update_parameter: { key: { name: "Barva" }, change: { measureUnit: "ks" } },
  update_company: { key: { guid: GUID }, change: { email: "info@example.invalid" } },
  update_cash_voucher: { key: { guid: GUID }, change: { description: "Popis" } },
  update_bank_statement: { key: { documentNumber: "BV001" }, change: { description: "Popis" } },
  update_internal_document: { key: { documentNumber: "ID001", year: 2026 }, change: { description: "Popis" } },
  update_liability: { key: { documentNumber: "ZV001", year: 2026 }, change: { description: "Popis" } },
  update_receivable: { key: { documentNumber: "PH001", year: 2026 }, change: { description: "Popis" } },
  update_wage: { key: { personalNumber: "007", year: 2026, month: 1 }, change: { note: "Poznámka" } },
  update_issued_invoice: { key: { guid: GUID }, change: { description: "Popis" } },
  update_received_invoice: { key: { guid: GUID }, change: { description: "Popis" } },
  update_received_order: { key: { documentNumber: "OP001" }, change: { description: "Popis" } },
  update_issued_order: { key: { documentNumber: "OV001" }, change: { description: "Popis" } },
  update_received_offer: { key: { documentNumber: "NP001" }, change: { description: "Popis" } },
  update_issued_offer: { key: { documentNumber: "NV001" }, change: { description: "Popis" } },
  update_received_inquiry: { key: { documentNumber: "PP001" }, change: { description: "Popis" } },
  update_issued_inquiry: { key: { documentNumber: "PV001" }, change: { description: "Popis" } },
  update_article: { key: { guid: GUID }, change: { description: "Popis" } },
  update_warehouse_stock: { key: { articleGuid: GUID, warehouseCode: "HL" }, change: { note: "Poznámka" } },
  update_stock_taking_document: { key: { stockTakingId: 1, stockTakingDocumentId: 2 }, change: { note: "Poznámka" } },
  update_received_slip: { key: { documentNumber: "PR001" }, change: { description: "Popis" } },
  update_issued_slip: { key: { documentNumber: "VY001" }, change: { description: "Popis" } },
  update_sale_slip: { key: { documentNumber: "PD001" }, change: { description: "Popis" } },
  update_transfer_note: { key: { documentNumber: "PV001" }, change: { description: "Popis" } },
  update_received_delivery_note: { key: { documentNumber: "DLP001" }, change: { description: "Popis" } },
  update_issued_delivery_note: { key: { documentNumber: "DLV001" }, change: { description: "Popis" } },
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
  fake.perYear = undefined;
});

const call = (name, args) => callToolOrInvalid(client, name, args);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const sentInput = () => Object.values(fake.mutations[0].variables).find((v) => v && typeof v === "object" && !("shortCut" in v && "year" in v));
const lookups = () => fake.queries.filter((q) => /Lookup_/.test(q.query));

const schemaPath = process.env.MONEY_S3_SCHEMA ?? new URL("../docs/schema.graphql", import.meta.url);
let schema;
try {
  schema = buildSchema(readFileSync(schemaPath, "utf8"));
} catch {
  schema = undefined;
}

/** Writable keys without a parameter at the top level of a tool (what update_* compares). */
function unchangeableKeys(name) {
  const obj = registered.get(name);
  const rules = obj.levelRules;
  return [...rules.read.keys()].filter(
    (k) => !(k in obj.shape) && !rules.readOnly.has(k) && !["id", "year", "guid"].includes(k) && !rules.references.has(k) && !rules.aliases.has(k) && !rules.relocated.has(k) && k !== "__typename" &&
      // `items` of in-store updates (no parameter since #24) is read as stockItems: a list, covered by its own test.
      k !== "items",
  );
}

// A get_issued_invoice record as the agent copies it into update_issued_invoice.
const ITEM = { description: "Položka", amount: 2, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" };
const INVOICE_RECORD = {
  id: 1, // the record the key (guid) finds in the fake (#61)
  guid: GUID,
  documentNumber: "FV2026007",
  description: "Faktura",
  totalWithVatHc: 24.2,
  numericalSerie: { prefix: "FV", number: 7, isNonSignificantZeros: false },
  vatRateSummary: { vatRate: 21, totalWithoutVat: 20, totalVat: 4.2 },
  currency: { code: "CZK", exchangeRateAmount: 1, country: "CZ" },
  centre: { shortCut: "STR1", name: "Středisko" },
  constantSymbol: { code: "0308" },
  items: [{ ...ITEM, plu: "12", __typename: "IssuedInvoiceItem" }],
  __typename: "IssuedInvoice",
};
const STORED_INVOICE = {
  numericalSerie: { prefix: "FV", number: 7, isNonSignificantZeros: false },
  vatRateSummary: { vatRate: 21, totalWithoutVat: 20, totalVat: 4.2 },
  constantSymbol: { code: "0308" },
  items: [{ type: "NORMAL", description: "Položka", plu: "12" }],
};

test("the regression from #54: an unchanged get_issued_invoice record goes through update_issued_invoice", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", INVOICE_RECORD);
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  const input = sentInput();
  for (const key of ["numericalSerie", "vatRateSummary", "constantSymbol", "id", "totalWithVatHc"]) {
    assert.equal(key in input, false, `${key} was sent`);
  }
  assert.equal("plu" in input.items[0], false, "plu was sent");
  assert.deepEqual(input.centre, { shortCut: "STR1" });
  assert.equal(input.description, "Faktura");
  // The lookup read the stored values of the compared fields
  const [lookup] = lookups();
  assert.match(lookup.query, /numericalSerie\s*\{[^}]*prefix[^}]*number/);
  assert.match(lookup.query, /vatRateSummary\s*\{/);
  assert.match(lookup.query, /items\s*\{[^}]*items\s*\{[^}]*plu/);
  // An equal item field is not sent; the agent is told items are replaced as a whole
  assert.match(text(r), /items\[0\]\.plu se shodují s uloženými položkami a neodesílají se/);
});

test("#54: a changed numericalSerie is refused, nothing is sent", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", {
    ...INVOICE_RECORD,
    numericalSerie: { prefix: "FV", number: 8, isNonSignificantZeros: false },
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole numericalSerie \(uloženo .*"number":7.*, zadáno .*"number":8.*\) nejde přes update_issued_invoice změnit — nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

test("#54: a changed item field is refused, the message explains the item order", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", { guid: GUID, items: [{ ...ITEM, plu: "13" }] });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole items\[0\]\.plu \(uloženo u položky na stejném indexu "12", zadáno "13"\) nejde přes update_issued_invoice změnit/);
  assert.match(text(r), /Položky se porovnávají podle pořadí/);
  assert.equal(fake.mutations.length, 0);
});

test("#54: a subset of a stored object and numbers compared numerically count as equal", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", { guid: GUID, description: "x", numericalSerie: { prefix: "FV" }, vatRateSummary: { totalVat: "4.2" } });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  assert.equal(matchesStored({ a: 1, b: null }, { a: 1, b: 2 }), true, "null = not given");
  assert.equal(matchesStored([{ a: 1 }], [{ a: 1 }, { a: 2 }]), false, "lists must have the same length");
  assert.equal(matchesStored("x", undefined), false);
  assert.equal(matchesStored(1, "1"), true);
  assert.equal(matchesStored("", 0), false);
});

test("#54/#55: only equal unchangeable fields besides the key → compared first, then refused as a no-op", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", { guid: GUID, numericalSerie: STORED_INVOICE.numericalSerie });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Update obsahuje jen identifikaci záznamu/);
  assert.equal(lookups().length, 1, "the stored record was read for the comparison");
  assert.equal(fake.mutations.length, 0);
});

test("#55: only a differing unchangeable field besides the key → „nejde přes update změnit“, not the no-op message", async () => {
  fake.stored = STORED_INVOICE;
  const r = await call("update_issued_invoice", { guid: GUID, numericalSerie: { prefix: "FX" } });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole numericalSerie \(uloženo .*"prefix":"FV".*, zadáno .*"prefix":"FX".*\) nejde přes update_issued_invoice změnit/);
  assert.doesNotMatch(text(r), /Update obsahuje jen identifikaci/);
  assert.equal(fake.mutations.length, 0);
});

test("#55: an update with only the key and nothing to compare is still refused before any read", async () => {
  const r = await call("update_issued_invoice", { guid: GUID });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Update obsahuje jen identifikaci záznamu/);
  assert.equal(fake.queries.length, 0);
});

test("#54/#24 warehouse documents: items copied from get_* are compared with stockItems — equal → left out, different → refused", async () => {
  // In-store updates take no items (Money ignores them, #24): a get_* copy is compared with the stored items.
  fake.stored = { stockItems: [{ vatSpecialRegime: "NONE" }] };
  const ok = await call("update_received_slip", { documentNumber: "PR001", description: "x", items: [{ vatSpecialRegime: "NONE" }] });
  assert.ok(!ok.isError, text(ok));
  assert.match(lookups()[0].query, /stockItems\s*\{[^}]*vatSpecialRegime/);
  assert.deepEqual(sentInput().items, []);

  fake.mutations.length = 0;
  const bad = await call("update_received_slip", { documentNumber: "PR001", description: "x", items: [{ vatSpecialRegime: "OTHER" }] });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /nejde přes update_received_slip změnit/);
  assert.equal(fake.mutations.length, 0);
});

test("#54 year-scoped codebooks: the comparison uses the record of the target year", async () => {
  fake.perYear = { 2025: { transferAccount: "A" }, 2026: { transferAccount: "B" } };
  const current = await call("update_account_chart", { account: "311000", name: "Odběratelé", transferAccount: "B" });
  assert.ok(!current.isError, text(current));
  assert.equal(fake.mutations.length, 1);

  fake.mutations.length = 0;
  const other = await call("update_account_chart", { account: "311000", name: "Odběratelé", transferAccount: "A" });
  assert.ok(other.isError, text(other));
  assert.match(text(other), /transferAccount \(uloženo "B", zadáno "A"\) nejde přes update_account_chart změnit/);
  assert.equal(fake.mutations.length, 0);

  const explicit = await call("update_account_chart", { account: "311000", year: 2025, name: "Odběratelé", transferAccount: "A" });
  assert.ok(!explicit.isError, text(explicit));
  assert.equal(fake.mutations.length, 1);
});

test("#54 every update_* tool: unchangeable fields are read with the lookup, equal → sent without them, different → refused", async () => {
  let covered = 0;
  for (const [name, { key, change }] of Object.entries(UPDATE_TOOLS)) {
    const keys = unchangeableKeys(name);
    if (keys.length === 0) continue;
    covered++;
    const given = Object.fromEntries(keys.map((k) => [k, "x"]));
    fake.stored = given;
    fake.queries.length = 0;
    fake.mutations.length = 0;
    const ok = await call(name, { ...key, ...change, ...given });
    assert.ok(!ok.isError, `${name}: ${text(ok)}`);
    assert.equal(fake.mutations.length, 1, name);
    const sent = JSON.stringify(Object.values(fake.mutations[0].variables).map((v) => (v && typeof v === "object" ? Object.keys(v) : v)));
    for (const k of keys) assert.ok(!sent.includes(`"${k}"`), `${name}: ${k} was sent`);
    // the record's own lookup is the last one (multi-step lookups resolve article / warehouse first)
    const lookup = lookups().at(-1);
    assert.ok(lookup, `${name}: no lookup`);
    for (const k of keys) assert.match(lookup.query, new RegExp(`\\b${k}\\b`), `${name}: ${k} not read`);
    if (schema) {
      assert.deepEqual(validate(schema, parse(lookup.query)).map((e) => e.message), [], `${name}: ${lookup.query}`);
    }

    fake.mutations.length = 0;
    const bad = await call(name, { ...key, ...change, ...given, [keys[0]]: "y" });
    assert.ok(bad.isError, `${name}: ${text(bad)}`);
    assert.match(text(bad), new RegExp(`Pole ${keys[0]} \\(uloženo "x", zadáno "y"\\) nejde přes ${name} změnit — nic se neodeslalo`));
    assert.equal(fake.mutations.length, 0, name);
  }
  assert.ok(covered >= 25, `only ${covered} update tools with unchangeable fields`);
});

test("#54 safety net: a mutation with unchecked unchangeable fields is never sent", async () => {
  const r = await runWithUnchangeableFields("update_issued_invoice", [{ path: ["numericalSerie"], value: { prefix: "FV" }, replacedList: false }], () =>
    executeMutationWithCheck(fake, "mutation { updateIssuedInvoice { guid isSuccess } }", {}, "updateIssuedInvoice"),
  );
  assert.ok(r.isError);
  assert.match(text(r), /nemohl porovnat s uloženým záznamem — nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

test("#54 create_*: the record's own guid from get_* is dropped (a copy is a new record)", async () => {
  const invoice = await call("create_issued_invoice", {
    guid: GUID,
    dateOfIssue: "2026-01-15",
    dateOfTaxing: "2026-01-15",
    dateOfMaturity: "2026-01-29",
    items: [ITEM],
  });
  assert.ok(!invoice.isError, text(invoice));
  assert.equal(fake.mutations.length, 1);
  assert.equal("guid" in fake.mutations[0].variables.issuedInvoice, false);

  fake.mutations.length = 0;
  const company = await call("create_company", { guid: GUID, name: "Firma" });
  assert.ok(!company.isError, text(company));
  assert.equal(JSON.stringify(fake.mutations[0].variables).includes(GUID), false, "guid was sent");
});

// --- #55: items paired in order, not by index ---------------------------------------------

const STORED_THREE = { items: [{ plu: "P1" }, { plu: "P2" }, { plu: "P3" }] };
const item = (plu) => (plu === undefined ? { ...ITEM } : { ...ITEM, plu });

test("#55: an item deleted in the middle of a get_* copy does not shift the comparison", async () => {
  fake.stored = STORED_THREE;
  const r = await call("update_issued_invoice", { guid: GUID, items: [item("P1"), item("P3")] });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  assert.equal(sentInput().items.length, 2);
  assert.ok(sentInput().items.every((i) => !("plu" in i)), "plu was sent");
});

test("#55: a new item (without the copied fields) inserted or appended is not compared", async () => {
  fake.stored = STORED_THREE;
  for (const items of [
    [item(), item("P1"), item("P2"), item("P3")],
    [item("P1"), item(), item("P2"), item("P3")],
    [item("P1"), item("P2"), item("P3"), item()],
  ]) {
    fake.mutations.length = 0;
    const r = await call("update_issued_invoice", { guid: GUID, items });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    assert.equal(sentInput().items.length, 4);
  }
});

test("#55: a value no stored item has, or a changed order, is refused with the pairing explained", async () => {
  fake.stored = STORED_THREE;
  const unknown = await call("update_issued_invoice", { guid: GUID, items: [item("P1"), item("P9")] });
  assert.ok(unknown.isError, text(unknown));
  assert.match(text(unknown), /Pole items\[1\]\.plu \(uloženo u položky na stejném indexu "P2", zadáno "P9"\) nejde přes update_issued_invoice změnit/);
  assert.match(text(unknown), /Položky se porovnávají podle pořadí/);
  assert.match(text(unknown), /smazaná nebo vložená položka ani nová položka bez těchto polí nevadí, přeházené pořadí ano/);
  assert.equal(fake.mutations.length, 0);

  const swapped = await call("update_issued_invoice", { guid: GUID, items: [item("P2"), item("P1")] });
  assert.ok(swapped.isError, text(swapped));
  assert.match(text(swapped), /Pole items\[1\]\.plu \(uloženo u položky na stejném indexu "P2", zadáno "P1"\) nejde/);
  assert.equal(fake.mutations.length, 0);

  const extra = await call("update_issued_invoice", { guid: GUID, items: [item("P1"), item("P2"), item("P3"), item("P3")] });
  assert.ok(extra.isError, "a fourth item with a copied plu has no stored counterpart");
  assert.match(text(extra), /items\[3\]\.plu \(uloženo u položky na stejném indexu null, zadáno "P3"\)/);
  assert.equal(fake.mutations.length, 0);
});

test("#55: all copied fields of one item must match the same stored item", async () => {
  fake.stored = { items: [{ plu: "P1", serialNumber: "S1" }, { plu: "P2", serialNumber: "S2" }] };
  const ok = await call("update_issued_invoice", { guid: GUID, items: [{ ...ITEM, plu: "P2", serialNumber: "S2" }] });
  assert.ok(!ok.isError, text(ok));
  const mixed = await call("update_issued_invoice", { guid: GUID, items: [{ ...ITEM, plu: "P1", serialNumber: "S2" }] });
  assert.ok(mixed.isError, text(mixed));
  assert.match(text(mixed), /items\[0\]\.plu \(uloženo u položky na stejném indexu "P1", zadáno "P1"\), items\[0\]\.serialNumber \(uloženo u položky na stejném indexu "S1", zadáno "S2"\) nejdou/);
});

/** Argument paths (with 0 for a list element) of every list in a zod schema, at any depth. */
function listPaths(schema, path = [], seen = new Set()) {
  const inner = unwrap(schema);
  if (!inner || seen.has(inner)) return [];
  seen.add(inner);
  const def = inner._zod.def;
  if (def.type === "array") {
    const element = [...path, 0];
    return [element, ...listPaths(def.element, element, seen)];
  }
  if (def.type === "object") {
    return Object.entries(def.shape).flatMap(([key, sub]) => listPaths(sub, [...path, key], seen));
  }
  if (def.type === "union") {
    return [...def.options].flatMap((option) => listPaths(option, path, seen));
  }
  return [];
}

test("#55: no update_* list element read by get_* carries an id / guid, at any depth (pairing by identifier is not possible)", () => {
  // If get_* ever returns an identifier of list elements, pair by it in checkUnchangeableFields().
  let lists = 0;
  for (const [name, obj] of registered) {
    if (!name.startsWith("update_")) continue;
    const read = readTreeForWriteTool(name);
    for (const path of listPaths(obj)) {
      lists++;
      const element = readTreeAt(read, path);
      for (const id of ["id", "guid"]) {
        assert.equal(element.has(id), false, `${name}.${path.join(".")} — get_* returns ${id}; pair the items by it (#55)`);
      }
    }
  }
  assert.ok(lists >= 9, `found only ${lists} lists — the walker missed the schemas`);
});

test("#55: the list walker of the id/guid test finds nested lists", () => {
  const schema = z.object({
    a: z.array(z.object({ b: z.array(z.string()).optional(), c: z.object({ d: z.array(z.number()) }).nullable() })).optional(),
  });
  assert.deepEqual(listPaths(schema).map((p) => p.join(".")), ["a.0", "a.0.b.0", "a.0.c.d.0"]);
});

// --- #55: exchangeRate without currencyCode -------------------------------------------------

const INVOICE_DATES = { dateOfIssue: "2026-01-15", dateOfTaxing: "2026-01-15", dateOfMaturity: "2026-01-29" };

test("#55: exchangeRate / exchangeRateAmount without currencyCode are refused on every invoice write", async () => {
  for (const [name, base] of [
    ["create_issued_invoice", { ...INVOICE_DATES, items: [ITEM] }],
    ["create_received_invoice", { ...INVOICE_DATES, items: [ITEM] }],
    ["update_issued_invoice", { guid: GUID, description: "x" }],
    ["update_received_invoice", { guid: GUID, description: "x" }],
  ]) {
    fake.queries.length = 0;
    fake.mutations.length = 0;
    // update_*: the stored record has another rate (domestic 1 / 1)
    fake.stored = { exchangeRate: 1, exchangeRateAmount: 1 };
    const rate = await call(name, { ...base, exchangeRate: 25.1 });
    assert.ok(rate.isError, `${name}: ${text(rate)}`);
    assert.match(text(rate), /exchangeRate se zapisuje jen spolu s currencyCode .* — nic se neodeslalo/);
    const both = await call(name, { ...base, exchangeRate: 25.1, exchangeRateAmount: 100 });
    assert.match(text(both), /exchangeRate a exchangeRateAmount se zapisují jen spolu s currencyCode/);
    assert.equal(fake.mutations.length, 0, name);
    if (name.startsWith("create_")) assert.equal(fake.queries.length, 0, `${name}: refused before any read`);
    else assert.match(lookups()[0].query, /exchangeRate\s+exchangeRateAmount/, `${name}: the lookup reads the stored rate`);

    const withCode = await call(name, { ...base, currencyCode: "EUR", exchangeRate: 25.1, exchangeRateAmount: 1 });
    assert.ok(!withCode.isError, `${name}: ${text(withCode)}`);
    assert.equal(fake.mutations.length, 1, name);
    const input = Object.values(fake.mutations[0].variables)[0];
    assert.deepEqual(input.currency, { code: "EUR", exchangeRate: 25.1, exchangeRateAmount: 1 });
  }
});

test("#55 update_*: a rate without currencyCode is compared with the stored record (the 0/1 exception is create_* only)", async () => {
  for (const name of ["update_issued_invoice", "update_received_invoice"]) {
    // a foreign-currency invoice stored with 100 units per rate
    fake.stored = { exchangeRate: 2510, exchangeRateAmount: 100 };
    fake.mutations.length = 0;
    const changed = await call(name, { guid: GUID, description: "x", exchangeRateAmount: 1 });
    assert.ok(changed.isError, `${name}: 100 → 1 must not be dropped silently`);
    assert.match(text(changed), /exchangeRateAmount \(uloženo 100, zadáno 1\)/);
    assert.match(text(changed), /exchangeRateAmount se zapisuje jen spolu s currencyCode .* — nic se neodeslalo/);
    const zero = await call(name, { guid: GUID, description: "x", exchangeRate: 0 });
    assert.ok(zero.isError, `${name}: a domestic 0 differs from the stored 2510`);
    assert.equal(fake.mutations.length, 0, name);

    // equal to the stored values (Decimal returned as a string) → left out, the update goes through
    fake.stored = { exchangeRate: "2510", exchangeRateAmount: 100 };
    const same = await call(name, { guid: GUID, description: "x", exchangeRate: 2510, exchangeRateAmount: 100 });
    assert.ok(!same.isError, `${name}: ${text(same)}`);
    assert.equal(fake.mutations.length, 1, name);
    assert.equal("currency" in sentInput(), false, `${name}: no currency sent`);

    // only the key + an equal rate → nothing to change
    fake.mutations.length = 0;
    const keyOnly = await call(name, { guid: GUID, exchangeRateAmount: 100 });
    assert.ok(keyOnly.isError, text(keyOnly));
    assert.match(text(keyOnly), /Update obsahuje jen identifikaci záznamu/);
    // only the key + a different rate → the rate error, not the no-op one
    const keyDiff = await call(name, { guid: GUID, exchangeRateAmount: 1 });
    assert.match(text(keyDiff), /exchangeRateAmount se zapisuje jen spolu s currencyCode/);
    assert.equal(fake.mutations.length, 0, name);
  }
});

test("#55: a get_* copy of a domestic-currency invoice (currency null, rate 1) still goes through", async () => {
  fake.stored = { ...STORED_INVOICE, exchangeRate: 1, exchangeRateAmount: 1 };
  const r = await call("update_issued_invoice", { ...INVOICE_RECORD, currency: null, exchangeRate: 1, exchangeRateAmount: 1 });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  assert.equal("currency" in sentInput(), false);

  fake.mutations.length = 0;
  const create = await call("create_received_invoice", { ...INVOICE_DATES, items: [ITEM], exchangeRate: 0, exchangeRateAmount: 1 });
  assert.ok(!create.isError, text(create));
  assert.equal("currency" in fake.mutations[0].variables.receivedInvoice, false);

  // a foreign-currency copy carries currency.code → currencyCode
  fake.mutations.length = 0;
  const foreign = await call("update_issued_invoice", {
    ...INVOICE_RECORD,
    currency: { code: "EUR", exchangeRateAmount: 1, country: "DE" },
    exchangeRate: 25.1,
    exchangeRateAmount: 1,
  });
  assert.ok(!foreign.isError, text(foreign));
  assert.deepEqual(sentInput().currency, { code: "EUR", exchangeRate: 25.1, exchangeRateAmount: 1 });
});

// --- #55: guid of list elements on create_* ------------------------------------------------

test("#55 create_*: the guid of a copied list element (contact person, branch) is dropped, update_* compares it", () => {
  const read = readTreeForWriteTool("create_company");
  for (const list of ["contactPersons", "branches"]) {
    const shape = {
      name: z.string().optional(),
      [list]: z.array(z.object({ name: z.string().optional() })).optional(),
    };
    assert.ok(readTreeAt(read, [list, 0]).has("guid"), `get_company returns ${list}[].guid`);
    const create = rejectUnknownKeys(shape, read, "create_company");
    const parsed = create.parse({ name: "Firma", [list]: [{ guid: GUID, name: "Jan" }] });
    assert.deepEqual(parsed[list], [{ name: "Jan" }], list);

    const update = rejectUnknownKeys(shape, read, "update_company");
    const updated = update.parse({ name: "Firma", [list]: [{ guid: GUID, name: "Jan" }] });
    assert.deepEqual(updated[list], [{ name: "Jan" }], list);
    assert.deepEqual(unchangeableFieldsOf(updated).map((f) => [f.path, f.value, f.replacedList]), [
      [[list, 0, "guid"], GUID, true],
    ]);
  }
});

test("#55 create_*: a guid nested below a list element (not its own identifier) is not dropped", () => {
  const shape = { items: z.array(z.object({ name: z.string().optional(), sub: z.object({ x: z.string().optional() }).optional() })).optional() };
  const read = new Map([["items", new Map([["name", new Map()], ["sub", new Map([["guid", new Map()], ["x", new Map()]])]])]]);
  const schema = rejectUnknownKeys(shape, read, "create_company");
  assert.equal(schema.safeParse({ items: [{ name: "a", sub: { guid: GUID } }] }).success, false);
});
