// A get_* copy sent to update_* carries the record's own identifiers (id,
// year, guid). update_* finds the record by its key (document number,
// shortcut, …) and has no parameter for them, so they used to be dropped
// silently: a copy of order 42 with the document number of order 50 overwrote
// order 50 — header and all items (#61). Now they are compared with the record
// the key finds: equal → left out, different → refused, nothing is sent.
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
import { RECORD_IDENTITY_FIELDS } from "../dist/helpers/unknown-keys.js";
import { callToolOrInvalid } from "./support/validation.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const OTHER_GUID = "99999999-8888-7777-6666-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

/** The record every lookup finds (id 50 of 2026), as in the issue's probe. */
const STORED = { id: 50, year: 2026, guid: GUID };

const fake = {
  queries: [],
  mutations: [],
  /** Fields replacing those of STORED in every lookup answer (e.g. `{ id: null }`). */
  storedOverride: {},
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
    const item = { __typename: "X", ...STORED, ...this.storedOverride, isDeleted: false, documentNumber: "OP002", code: "HL", catalogue: "KAT-1", dateFrom: "2026-01-01T00:00:00" };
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

const ORDER_ITEMS = [{ description: "Položka", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" }];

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

/** Tools of the issue whose key is not the id: each must compare these identifiers. */
const EXPECTED = {
  update_received_order: ["id", "year"],
  update_issued_order: ["id", "year"],
  update_received_offer: ["id", "year"],
  update_issued_offer: ["id", "year"],
  update_received_inquiry: ["id", "year"],
  update_issued_inquiry: ["id", "year"],
  update_bank_statement: ["id", "year"],
  update_stock_taking_document: ["id", "year"],
  update_received_slip: ["id", "year", "guid"],
  update_issued_slip: ["id", "year", "guid"],
  update_sale_slip: ["id", "year", "guid"],
  update_transfer_note: ["id", "year", "guid"],
  update_received_delivery_note: ["id", "year", "guid"],
  update_issued_delivery_note: ["id", "year", "guid"],
  update_centre: ["id"],
  update_operation: ["id"],
  update_vat_accounting_acc: ["id"],
  update_vat_accounting_tr: ["id"],
  update_job_order: ["id"],
  update_warehouse_stock: ["id"],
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
  fake.storedOverride = {};
});

const call = (name, args) => callToolOrInvalid(client, name, args);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const lookups = () => fake.queries.filter((q) => /Lookup_/.test(q.query));

const schemaPath = process.env.MONEY_S3_SCHEMA ?? new URL("../docs/schema.graphql", import.meta.url);
let schema;
try {
  schema = buildSchema(readFileSync(schemaPath, "utf8"));
} catch {
  schema = undefined;
}

/** Identifiers of the record a tool's read returns at the top level that the tool has no parameter for. */
function identityKeys(name) {
  const obj = registered.get(name);
  const rules = obj.levelRules;
  if (!rules) return [];
  return RECORD_IDENTITY_FIELDS.filter(
    (k) => rules.read.has(k) && !(k in obj.shape) && !rules.references.has(k) && !rules.aliases.has(k) && !rules.relocated.has(k),
  );
}

const differentValue = (key) => (key === "guid" ? OTHER_GUID : key === "year" ? 2025 : 42);

test("#61 the issue's probe: a copy of order 42 with the document number of order 50 is refused, nothing is sent", async () => {
  const r = await call("update_received_order", {
    id: 42,
    year: 2025,
    documentNumber: "OP002",
    note: "x",
    items: ORDER_ITEMS,
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Kopie patří k jinému záznamu – klíč se změnit nedá/);
  assert.match(text(r), /id \(záznam nalezený klíčem 50, zadáno 42\)/);
  assert.match(text(r), /year \(záznam nalezený klíčem 2026, zadáno 2025\)/);
  assert.match(text(r), /nic se neodeslalo/);
  assert.equal(fake.mutations.length, 0);
});

test("#61 a copy of the record the key finds still goes through without its identifiers", async () => {
  const r = await call("update_received_order", { id: 50, year: 2026, documentNumber: "OP002", note: "x", items: ORDER_ITEMS });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  const input = fake.mutations[0].variables.receivedOrder;
  assert.equal("id" in input, false);
  assert.equal("year" in input, false);
});

test("#61 the identifiers of the issue are compared on every listed update_*", () => {
  for (const [name, keys] of Object.entries(EXPECTED)) {
    assert.deepEqual(identityKeys(name), keys, name);
  }
});

test("#61 every update_*: equal identifiers → sent without them, a different one → refused, nothing is sent", async () => {
  let covered = 0;
  for (const [name, { key, change }] of Object.entries(UPDATE_TOOLS)) {
    const keys = identityKeys(name);
    if (keys.length === 0) continue;
    covered++;
    const same = Object.fromEntries(keys.map((k) => [k, STORED[k]]));

    fake.queries.length = 0;
    fake.mutations.length = 0;
    const ok = await call(name, { ...key, ...change, ...same });
    assert.ok(!ok.isError, `${name}: ${text(ok)}`);
    assert.equal(fake.mutations.length, 1, name);
    const sent = Object.values(fake.mutations[0].variables).filter((v) => v && typeof v === "object" && !("shortCut" in v && "year" in v));
    for (const input of sent) {
      for (const k of keys) assert.equal(k in input, false, `${name}: ${k} was sent`);
    }
    // the record's own lookup is the last one (multi-step lookups resolve article / warehouse first)
    const lookup = lookups().at(-1);
    assert.ok(lookup, `${name}: no lookup`);
    for (const k of keys) assert.match(lookup.query, new RegExp(`\\b${k}\\b`), `${name}: ${k} not read`);
    if (schema) {
      assert.deepEqual(validate(schema, parse(lookup.query)).map((e) => e.message), [], `${name}: ${lookup.query}`);
    }

    for (const k of keys) {
      fake.mutations.length = 0;
      const bad = await call(name, { ...key, ...change, ...same, [k]: differentValue(k) });
      assert.ok(bad.isError, `${name} ${k}: ${text(bad)}`);
      assert.match(text(bad), /Kopie patří k jinému záznamu – klíč se změnit nedá/, `${name} ${k}`);
      assert.match(text(bad), new RegExp(`Pole ${k} \\(záznam nalezený klíčem`), `${name} ${k}`);
      assert.equal(fake.mutations.length, 0, `${name} ${k}`);
    }
  }
  assert.ok(covered >= Object.keys(EXPECTED).length, `only ${covered} tools covered`);
});

test("#61 a GUID differing only in case counts as equal", async () => {
  const r = await call("update_received_slip", {
    documentNumber: "PR001",
    guid: GUID.toUpperCase(),
    id: 50,
    year: 2026,
    description: "x",
  });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
});

test("#61 only equal identifiers besides the key → refused as a no-op after the comparison", async () => {
  const r = await call("update_bank_statement", { documentNumber: "BV001", id: 50, year: 2026 });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Update obsahuje jen identifikaci záznamu/);
  assert.equal(fake.mutations.length, 0);

  const bad = await call("update_bank_statement", { documentNumber: "BV001", id: 42 });
  assert.match(text(bad), /Kopie patří k jinému záznamu/);
  assert.equal(fake.mutations.length, 0);
});

test("#64 (review !59) UPDATE_TOOLS covers every registered update_*", () => {
  const updates = [...registered.keys()].filter((name) => name.startsWith("update_")).sort();
  assert.ok(updates.length > 0);
  assert.deepEqual(Object.keys(UPDATE_TOOLS).sort(), updates);
});

test("#64 (review !59) a stored record without the identifier → a clear refusal, not „another record“, nothing is sent", async () => {
  fake.storedOverride = { id: null };
  const r = await call("update_received_order", { id: 42, documentNumber: "OP002", note: "x", items: ORDER_ITEMS });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /nevrátil hodnotu identifikátoru id \(zadáno 42\)/);
  assert.match(text(r), /nejde ověřit, že kopie patří k tomuto záznamu, proto se nic neodeslalo/);
  assert.match(text(r), /vynech/);
  assert.doesNotMatch(text(r), /Kopie patří k jinému záznamu/);
  assert.doesNotMatch(text(r), /null/);
  assert.equal(fake.mutations.length, 0);
});

test("#64 (review !59) a differing identifier still wins over one the stored record did not return", async () => {
  fake.storedOverride = { id: null };
  const r = await call("update_received_order", { id: 42, year: 2025, documentNumber: "OP002", note: "x", items: ORDER_ITEMS });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Kopie patří k jinému záznamu/);
  assert.match(text(r), /year \(záznam nalezený klíčem 2026, zadáno 2025\)/);
  assert.equal(fake.mutations.length, 0);
});
