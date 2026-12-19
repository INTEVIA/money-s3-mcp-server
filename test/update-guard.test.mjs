// Safe updates (issue #5): every update_* tool reads its record before writing,
// refuses missing / ambiguous keys, key-only updates and blank values — and in
// all those cases sends no mutation. Runs the real tool handlers from dist/
// through an in-memory MCP client against a fake MoneyS3Client; all data is
// synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildSchema, parse, validate, getVariableValues } from "graphql";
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
import { ALL_LOOKUP_QUERIES } from "../dist/graphql/queries/lookups.js";

const GUID = "11111111-2222-3333-4444-555555555555";
const OTHER_GUID = "99999999-8888-7777-6666-555555555555";

/**
 * Fake MoneyS3Client: answers lookups according to `mode` (or `respond`, when
 * set, which sees the lookup's root and `where`), records everything.
 */
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";
const OTHER_AGENDA = "bbbbbbbb-0000-0000-0000-000000000002";

const fake = {
  mode: "one",
  respond: undefined,
  agendaGuid: AGENDA,
  queries: [],
  mutations: [],
  polls: [],
  getAgendaGuid() {
    return this.agendaGuid;
  },
  async query(query, variables, options = {}) {
    this.queries.push({ query, variables, agendaGuid: options.agendaGuid });
    if (/importStatus/.test(query)) return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
    // Accounting years of the agenda (year-scoped codebook updates, #11).
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2025 }, { id: "002", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    if (this.respond) return { [root]: this.respond(root, variables?.where) };
    const item = (n, year = 2026, extra = {}) => ({
      __typename: "X", id: n, year, isDeleted: false, dateFrom: "2026-01-01T00:00:00",
      guid: GUID, code: "HL", catalogue: "KAT-1", ...extra,
    });
    const pages = {
      none: { totalCount: 0, items: [] },
      one: { totalCount: 1, items: [item(1)] },
      many: { totalCount: 2, items: [item(1), item(2)] },
      years: { totalCount: 2, items: [item(1, 2025), item(2, 2026)] },
      deleted: { totalCount: 1, items: [item(1, 2026, { isDeleted: true })] },
      truncated: { totalCount: 60, items: [item(1)] },
    };
    return { [root]: pages[this.mode] };
  },
  async mutate(mutation, variables, options = {}) {
    this.mutations.push({ mutation, variables, agendaGuid: options.agendaGuid });
    const key = mutation.match(/\{\s*(\w+)\(/)[1];
    return { [key]: { guid: GUID, isSuccess: true } };
  },
  async waitForImport(guid, options = {}) {
    this.polls.push(options.agendaGuid);
    return { success: true, state: "OK", guid };
  },
  formatError(error) {
    return error instanceof Error ? error : new Error(String(error));
  },
};

// Stock document updates require the full item list (decision from #6, kept until
// the Money behaviour is verified in a test agenda).

/**
 * Every update tool: the identifying arguments and one changed field.
 * `perYear` marks codebooks kept once per accounting year.
 */
const UPDATE_TOOLS = {
  update_job_order: { key: { shortCut: "ZAK1" }, change: { name: "Nový název" }, perYear: true },
  update_operation: { key: { shortCut: "CIN1" }, change: { name: "Nový název" }, perYear: true },
  update_vat_classification: { key: { shortCut: "19Ř01", dateFrom: "2026-01-01" }, change: { description: "Popis" } },
  update_vat_accounting_acc: { key: { shortCut: "DPH1" }, change: { description: "Popis" }, perYear: true },
  update_vat_accounting_tr: { key: { shortCut: "DPH1" }, change: { description: "Popis" }, perYear: true },
  update_account_assignment_acc: { key: { shortCut: "1FV" }, change: { description: "Popis" }, perYear: true },
  update_account_assignment_tr: { key: { shortCut: "1FV" }, change: { description: "Popis" }, perYear: true },
  update_account_chart: { key: { account: "311000" }, change: { name: "Odběratelé" }, perYear: true },
  update_account_movement: { key: { shortCut: "P1" }, change: { description: "Popis" }, perYear: true },
  update_centre: { key: { shortCut: "STR1" }, change: { name: "Nový název" }, perYear: true },
  update_bank_account_cash_box: { key: { shortCut: "BAN" }, change: { description: "Popis" }, perYear: true },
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

let client;
let tools;

before(async () => {
  const server = new McpServer({ name: "test", version: "0.0.0" });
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
  tools = (await client.listTools()).tools;
});
after(() => client?.close());
beforeEach(() => {
  fake.mode = "one";
  fake.respond = undefined;
  fake.agendaGuid = AGENDA;
  fake.queries.length = 0;
  fake.mutations.length = 0;
  fake.polls.length = 0;
});

const call = (name, args) => client.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;

test("every update_* tool is covered by this test", () => {
  const names = tools.map((t) => t.name).filter((n) => n.startsWith("update_")).sort();
  assert.deepEqual(names, Object.keys(UPDATE_TOOLS).sort());
});

for (const [name, { key, change, perYear }] of Object.entries(UPDATE_TOOLS)) {
  test(`${name}: existing record → one lookup-guarded mutation`, async () => {
    const r = await call(name, { ...key, ...change });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    assert.ok(fake.queries.length >= 1, "record must be read before the write");
    assert.ok(
      fake.queries.findIndex((q) => /Lookup_/.test(q.query)) === 0,
      "the first request is the read-before-write lookup",
    );
  });

  test(`${name}: the lookup filters on every identifying argument`, async () => {
    await call(name, { ...key, ...change });
    const wheres = JSON.stringify(fake.queries.filter((q) => /Lookup_/.test(q.query)).map((q) => q.variables.where));
    // update_wage can only verify the employee (the API has no wage query);
    // the VAT classification validity date is checked client-side (own test below).
    const exempt = { update_wage: ["year", "month"], update_vat_classification: ["dateFrom"] }[name] ?? [];
    for (const [k, v] of Object.entries(key)) {
      if (exempt.includes(k)) continue;
      assert.ok(wheres.includes(JSON.stringify(v)), `${name}: lookup does not filter on ${k}=${v}: ${wheres}`);
    }
  });

  test(`${name}: non-existent key → nothing is sent`, async () => {
    fake.mode = "none";
    const r = await call(name, { ...key, ...change });
    assert.ok(r.isError);
    assert.match(text(r), /neexistuje/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: ambiguous key → nothing is sent`, async () => {
    fake.mode = "many";
    const r = await call(name, { ...key, ...change });
    assert.ok(r.isError);
    assert.match(text(r), /není jednoznačný/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: more matches than can be read → nothing is sent`, async () => {
    fake.mode = "truncated";
    const r = await call(name, { ...key, ...change });
    assert.ok(r.isError);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: key only → refused without contacting Money`, async () => {
    const r = await call(name, { ...key });
    assert.ok(r.isError);
    assert.equal(fake.mutations.length, 0);
    assert.equal(fake.queries.length, 0);
  });

  test(`${name}: blank string → refused without contacting Money`, async () => {
    const stringKey = Object.keys(key).find((k) => typeof key[k] === "string");
    const blank = stringKey ? { ...key, ...change, [stringKey]: "  " } : { ...key, ...change, note: "" };
    const r = await call(name, blank);
    assert.ok(r.isError);
    assert.match(text(r), /je prázdné/);
    assert.equal(fake.mutations.length, 0);
    assert.equal(fake.queries.length, 0);
  });

  test(`${name}: records in several accounting years → ${perYear ? "allowed (one per year)" : "ambiguous"}`, async () => {
    fake.mode = "years";
    const r = await call(name, { ...key, ...change });
    if (perYear) {
      assert.ok(!r.isError, text(r));
      assert.equal(fake.mutations.length, 1);
    } else {
      assert.ok(r.isError);
      assert.equal(fake.mutations.length, 0);
    }
  });
}

// The declared key (GUID) must match even when other match fields hit a record.
// `change` = a field the tool really has: unknown keys are refused (#46).
const PRIMARY_KEYED = {
  update_issued_invoice: { other: { documentNumber: "FV2026001" }, change: { description: "Popis" } },
  update_received_invoice: { other: { documentNumber: "FP2026001" }, change: { description: "Popis" } },
  update_cash_voucher: { other: { documentNumber: "PD2026001" }, change: { description: "Popis" } },
  update_company: { other: { identificationNumber: "12345678" }, change: { email: "x@example.invalid" } },
  update_article: { other: { barCode: "8590000000001" }, change: { description: "Popis" } },
};
for (const [name, { other, change }] of Object.entries(PRIMARY_KEYED)) {
  test(`${name}: non-existent GUID + other field hitting another record → nothing is sent`, async () => {
    fake.respond = (root, where) => {
      // Answer by `where`: only the non-GUID branch of the OR finds a record.
      const conditions = where.or ?? [where];
      const hit = conditions.some((c) => !("guid" in c));
      return hit
        ? { totalCount: 1, items: [{ __typename: "X", id: 7, isDeleted: false, guid: OTHER_GUID }] }
        : { totalCount: 0, items: [] };
    };
    const r = await call(name, { guid: GUID, ...other, ...change });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /neexistuje/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.equal(fake.mutations.length, 0);
    assert.deepEqual(fake.queries[0].variables.where.or.length, 2);
  });

  test(`${name}: valid GUID + other field also hitting another record → refused with a clear reason`, async () => {
    fake.respond = () => ({
      totalCount: 2,
      items: [
        { __typename: "X", id: 7, year: 2026, isDeleted: false, guid: GUID },
        { __typename: "X", id: 8, year: 2025, isDeleted: false, guid: OTHER_GUID },
      ],
    });
    const r = await call(name, { guid: GUID, ...other, ...change });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /není jednoznačný/);
    assert.match(text(r), /existuje, ale ostatní zadané klíče odpovídají celkem 2 záznamům/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: GUID matches case-insensitively`, async () => {
    fake.respond = () => ({ totalCount: 1, items: [{ __typename: "X", id: 7, year: 2026, isDeleted: false, guid: GUID.toUpperCase(), catalogue: "KAT-1" }] });
    const r = await call(name, { guid: GUID, ...other, ...change });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
  });
}

test("warehouse stock: warehouse code and GUID must point at the same warehouse", async () => {
  fake.respond = (root) => ({
    totalCount: 1,
    items: [{ __typename: "X", id: 1, guid: root === "warehouses" ? OTHER_GUID : GUID, code: "HL" }],
  });
  const r = await call("update_warehouse_stock", { articleGuid: GUID, warehouseCode: "HL", warehouseGuid: GUID, note: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /neexistuje/);
  assert.equal(fake.mutations.length, 0);
});

test("in-store document update sends only description / documentTitle and items: [] (#24)", async () => {
  // Money changes nothing else of a stock document: not its items, note or dates (verified, #24).
  const r = await call("update_received_slip", { documentNumber: "PR001", description: "x", documentTitle: "T" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.mutations[0].variables, {
    receivedSlip: { documentNumber: "PR001", items: [], description: "x", documentTitle: "T" },
    // The year of the document found goes to the XML definition, not the input (#67).
    definitionXMLTransfer: { shortCut: "_S", year: 2026 },
  });
  const tool = tools.find((t) => t.name === "update_received_slip");
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["definitionShortcut", "description", "documentNumber", "documentTitle"]);
});

test("in-store document update with a field Money ignores (note) is refused before the write", async () => {
  const r = await call("update_received_slip", { documentNumber: "PR001", note: "x" });
  assert.ok(r.isError);
  assert.equal(fake.mutations.length, 0);
});

// Agenda pinning (#1): the read-before-write, the mutation and its import
// polling must all hit the agenda that was active when the call started.
test("lookup, mutation and import polling are pinned to the same agenda", async () => {
  const original = fake.query;
  fake.query = async function (...args) {
    // A concurrent switch_agenda in the same session while the lookup runs.
    this.agendaGuid = OTHER_AGENDA;
    return original.apply(this, args);
  };
  try {
    const r = await call("update_warehouse_stock", { articleGuid: GUID, warehouseCode: "HL", note: "x" });
    assert.ok(!r.isError, text(r));
    // lookups, article pairing keys (#24), import status, import report (#75)
    assert.equal(fake.queries.length, 5);
    assert.deepEqual(fake.queries.map((q) => q.agendaGuid), [AGENDA, AGENDA, AGENDA, AGENDA, AGENDA]);
    assert.equal(fake.mutations[0].agendaGuid, AGENDA);
    assert.deepEqual(fake.polls, [AGENDA]);
  } finally {
    fake.query = original;
  }
});

test("no active agenda → refused, nothing is read or sent", async () => {
  fake.agendaGuid = undefined;
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /Agenda není nastavena/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("empty list is refused", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, items: [] });
  assert.ok(r.isError);
  assert.equal(fake.mutations.length, 0);
});

test("soft-deleted document does not count as existing", async () => {
  fake.mode = "deleted";
  const r = await call("update_issued_invoice", { guid: GUID, description: "Popis" });
  assert.ok(r.isError);
  assert.match(text(r), /neexistuje/);
  assert.equal(fake.mutations.length, 0);
});

test("company lookup matches every key the update sends (GUID or IČO or code)", async () => {
  await call("update_company", { guid: GUID, identificationNumber: "12345678", note: "x" });
  const where = fake.queries[0].variables.where;
  assert.deepEqual(where, { or: [{ guid: { eq: GUID } }, { identificationNumber: { eq: "12345678" } }] });
});

// Issue #74 (verified 2026-12-15, agenda 019): Money pairs an address-book update
// by IČO and partner code. GUID alone → "Pro záznamy bez klíče …"; another IČO or
// code than the stored one founded a second company.
const companyRecord = (extra) => () => ({
  totalCount: 1,
  items: [{ __typename: "X", id: 7, guid: GUID, isDeleted: false, identificationNumber: "12345678", code: "MCP1", ...extra }],
});
const sentCompany = () => fake.mutations[0].variables.company;

test("#74 update_company by GUID sends the stored IČO and code", async () => {
  fake.respond = companyRecord();
  const r = await call("update_company", { guid: GUID, note: "x" });
  assert.ok(!r.isError, text(r));
  assert.equal(sentCompany().identificationNumber, "12345678");
  assert.equal(sentCompany().code, "MCP1");
  assert.equal(sentCompany().note, "x");
});

test("#74 update_company of a company without IČO sends its code only", async () => {
  fake.respond = companyRecord({ identificationNumber: "" });
  const r = await call("update_company", { guid: GUID, note: "x" });
  assert.ok(!r.isError, text(r));
  assert.equal(sentCompany().identificationNumber, undefined);
  assert.equal(sentCompany().code, "MCP1");
});

test("#74 update_company of a company without IČO and code → refused, nothing sent", async () => {
  fake.respond = companyRecord({ identificationNumber: null, code: "" });
  const r = await call("update_company", { guid: GUID, note: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /nemá IČO ani kód partnera/);
  assert.equal(fake.mutations.length, 0);
});

for (const [label, change] of [
  ["another code", { code: "MCP2" }],
  ["a code where none is stored", { code: "MCP2" }, { code: "" }],
  ["another IČO", { identificationNumber: "87654321" }],
  ["an IČO where none is stored", { identificationNumber: "87654321" }, { identificationNumber: "" }],
  ["an IČO where null is stored", { identificationNumber: "87654321" }, { identificationNumber: null }],
  ["a code where null is stored", { code: "MCP2" }, { code: null }],
].map(([l, c, stored]) => [l, { change: c, stored }])) {
  test(`#74 update_company with ${label} → refused (Money would found a second company), nothing sent`, async () => {
    fake.respond = companyRecord(change.stored);
    const r = await call("update_company", { guid: GUID, note: "x", ...change.change });
    assert.ok(r.isError);
    assert.match(text(r), /založilo nový záznam — tuto hodnotu přes update změnit nejde/);
    assert.equal(fake.mutations.length, 0);
  });
}

test("vat classification must match its validity date", async () => {
  const r = await call("update_vat_classification", { shortCut: "19Ř01", dateFrom: "2025-01-01", description: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /neexistuje/);
  assert.equal(fake.mutations.length, 0);
});

test("warehouse stock is resolved via article and warehouse ids", async () => {
  const r = await call("update_warehouse_stock", { articleGuid: GUID, warehouseCode: "HL", note: "x" });
  assert.ok(!r.isError, text(r));
  const roots = fake.queries.filter((q) => /Lookup_/.test(q.query)).map((q) => q.query.match(/Lookup_(\w+)/)[1]);
  assert.deepEqual(roots, ["articles", "warehouses", "warehouseStocks"]);
  assert.deepEqual(fake.queries[2].variables.where, { article: { id: { eq: 1 } }, warehouse: { id: { eq: 1 } } });
});

test("wage sends year and month as strings (UpdateWage)", async () => {
  await call("update_wage", { personalNumber: "007", year: 2026, month: 3, note: "x" });
  assert.equal(fake.mutations[0].variables.wage.year, "2026");
  assert.equal(fake.mutations[0].variables.wage.month, "3");
});

test("order update is keyed by document number, sends no id/year in the input, the record's year in the definition", async () => {
  await call("update_issued_order", { documentNumber: "OV001", note: "x" });
  assert.deepEqual(fake.mutations[0].variables, {
    issuedOrder: { documentNumber: "OV001", note: "x" },
    definitionXMLTransfer: { shortCut: "_O+P+N", year: 2026 },
  });
});

test("failed lookup (network) refuses the update", async () => {
  const original = fake.query;
  fake.query = async () => { throw new Error("fetch failed"); };
  try {
    const r = await call("update_centre", { shortCut: "STR1", name: "x" });
    assert.ok(r.isError);
    assert.match(text(r), /nepodařilo před zápisem načíst/);
    assert.equal(fake.mutations.length, 0);
  } finally {
    fake.query = original;
  }
});

test("unknown mutation outcome is reported once, never resent", async () => {
  const original = fake.mutate;
  let attempts = 0;
  fake.mutate = async () => {
    attempts++;
    throw new Error("Výsledek zápisu je neznámý — požadavek selhal na cestě (timeout)");
  };
  try {
    const r = await call("update_centre", { shortCut: "STR1", name: "x" });
    assert.ok(r.isError);
    assert.match(text(r), /Výsledek zápisu je neznámý/);
    assert.equal(attempts, 1);
  } finally {
    fake.mutate = original;
  }
});

// Schema validation of every lookup query and every request the tools sent,
// against docs/schema.graphql (or MONEY_S3_SCHEMA, to try another copy).
const schemaPath = process.env.MONEY_S3_SCHEMA ?? new URL("../docs/schema.graphql", import.meta.url);
let schema;
try {
  schema = buildSchema(readFileSync(schemaPath, "utf8"));
} catch {
  schema = undefined;
}

test("lookup queries and update requests are valid against the schema", { skip: schema ? false : "schema.graphql does not parse" }, async () => {
  for (const q of ALL_LOOKUP_QUERIES) {
    assert.deepEqual(validate(schema, parse(q)).map((e) => e.message), [], q);
  }
  for (const [name, { key, change }] of Object.entries(UPDATE_TOOLS)) {
    fake.queries.length = 0;
    fake.mutations.length = 0;
    await call(name, { ...key, ...change });
    for (const { query, variables } of [...fake.queries, ...fake.mutations.map((m) => ({ query: m.mutation, variables: m.variables }))]) {
      if (/importStatus/.test(query)) continue;
      const doc = parse(query);
      assert.deepEqual(validate(schema, doc).map((e) => e.message), [], `${name}: ${query}`);
      const op = doc.definitions.find((d) => d.kind === "OperationDefinition");
      const { errors } = getVariableValues(schema, op.variableDefinitions ?? [], variables ?? {});
      assert.deepEqual((errors ?? []).map((e) => e.message), [], `${name}: ${JSON.stringify(variables)}`);
    }
  }
});
