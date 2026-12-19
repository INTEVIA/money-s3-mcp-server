// Document updates are sent into the accounting year of the document found (#67,
// counterpart of #11 for codebooks). The update inputs of invoices, cash vouchers,
// bank statements, order and in-store documents have no `year`; without
// `definitionXMLTransfer.year` Money S3 imports into the default year, where a
// document that exists only in another year is missing — and Money could add a
// new document with the same number / GUID while the old one stays unchanged.
// Runs the real tool handlers from dist/ against a fake MoneyS3Client; all data
// is synthetic, nothing talks to a real Money S3.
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

const GUID = "11111111-2222-3333-4444-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";
const schema = buildSchema(readFileSync(new URL("../docs/schema.graphql", import.meta.url), "utf8"));

/** Fake MoneyS3Client: every lookup finds one live record in `recordYear`; the agenda's current year is 2026. */
const fake = {
  recordYear: 2025,
  queries: [],
  mutations: [],
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables, options = {}) {
    this.queries.push({ query, variables, agendaGuid: options.agendaGuid });
    if (/importStatus/.test(query)) return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2025 }, { id: "002", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    const item = { __typename: "X", id: 1, isDeleted: false, guid: GUID, code: "HL" };
    if (this.recordYear !== undefined) item.year = this.recordYear;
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


/** Updates of documents kept per accounting year: arguments + schema-default XML definition. */
const DOCUMENTS = {
  update_issued_invoice: { args: { guid: GUID, description: "Popis" }, definition: "_FP+FV" },
  update_received_invoice: { args: { guid: GUID, description: "Popis" }, definition: "_FP+FV" },
  update_cash_voucher: { args: { guid: GUID, description: "Popis" }, definition: "_PD" },
  update_bank_statement: { args: { documentNumber: "BV001", description: "Popis" }, definition: "_BD" },
  update_internal_document: { args: { documentNumber: "ID001", description: "Popis" }, definition: "_ID" },
  update_liability: { args: { documentNumber: "ZV001", description: "Popis" }, definition: "_PH+ZV" },
  update_receivable: { args: { documentNumber: "PH001", description: "Popis" }, definition: "_PH+ZV" },
  update_received_order: { args: { documentNumber: "OP001", description: "Popis" }, definition: "_O+P+N" },
  update_issued_order: { args: { documentNumber: "OV001", description: "Popis" }, definition: "_O+P+N" },
  update_received_offer: { args: { documentNumber: "NP001", description: "Popis" }, definition: "_O+P+N" },
  update_issued_offer: { args: { documentNumber: "NV001", description: "Popis" }, definition: "_O+P+N" },
  update_received_inquiry: { args: { documentNumber: "PP001", description: "Popis" }, definition: "_O+P+N" },
  update_issued_inquiry: { args: { documentNumber: "PV001", description: "Popis" }, definition: "_O+P+N" },
  update_received_slip: { args: { documentNumber: "PR001", description: "Popis" }, definition: "_S" },
  update_issued_slip: { args: { documentNumber: "VY001", description: "Popis" }, definition: "_S" },
  update_sale_slip: { args: { documentNumber: "PD001", description: "Popis" }, definition: "_S" },
  update_transfer_note: { args: { documentNumber: "PV001", description: "Popis" }, definition: "_S" },
  update_received_delivery_note: { args: { documentNumber: "DLP001", description: "Popis" }, definition: "_S" },
  update_issued_delivery_note: { args: { documentNumber: "DLV001", description: "Popis" }, definition: "_S" },
  update_stock_taking_document: { args: { stockTakingId: 1, stockTakingDocumentId: 2, note: "Poznámka" }, definition: "_INVD" },
};

/** Year-scoped codebooks: checked in the target year (#11, test/yearly-codebook-update.test.mjs). */
const YEARLY_CODEBOOKS = [
  "update_job_order", "update_operation", "update_vat_accounting_acc", "update_vat_accounting_tr",
  "update_account_assignment_acc", "update_account_assignment_tr", "update_account_chart",
  "update_account_movement", "update_centre", "update_bank_account_cash_box",
];

/** Records that are not kept per accounting year (wages carry year + month in their own key). */
const NOT_YEARLY = [
  "update_company", "update_parameter", "update_vat_classification", "update_article",
  "update_warehouse_stock", "update_wage",
];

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
  fake.recordYear = 2025;
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

const call = (name, args) => client.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;

/** The sent mutation must validate against the schema, variables included. */
function assertValid(sent) {
  const doc = parse(sent.mutation);
  assert.deepEqual(validate(schema, doc).map((e) => e.message), []);
  const operation = doc.definitions.find((d) => d.kind === "OperationDefinition");
  const coerced = getVariableValues(schema, operation.variableDefinitions ?? [], sent.variables);
  assert.deepEqual((coerced.errors ?? []).map((e) => e.message), []);
}

test("every update_* tool is classified (document / yearly codebook / not yearly)", () => {
  const names = tools.map((t) => t.name).filter((n) => n.startsWith("update_")).sort();
  assert.deepEqual(names, [...Object.keys(DOCUMENTS), ...YEARLY_CODEBOOKS, ...NOT_YEARLY].sort());
});

for (const [name, { args, definition }] of Object.entries(DOCUMENTS)) {
  test(`${name}: document only in an older year → update sent into that year`, async () => {
    const r = await call(name, args);
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    const [sent] = fake.mutations;
    assert.match(sent.mutation, /definitionXMLTransfer: \$definitionXMLTransfer/);
    assert.deepEqual(sent.variables.definitionXMLTransfer, { shortCut: definition, year: 2025 });
    assertValid(sent);
    // The lookup reads the record's year, it does not filter by the current year.
    const lookup = fake.queries.find((q) => /Lookup_/.test(q.query));
    assert.match(lookup.query, /\byear\b/);
  });

  test(`${name}: definitionShortcut is sent together with the record's year`, async () => {
    fake.recordYear = 2026;
    const r = await call(name, { ...args, definitionShortcut: "_VLASTNI" });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: "_VLASTNI", year: 2026 });
    assertValid(fake.mutations[0]);
  });

  test(`${name}: record without a readable year → refused, nothing sent`, async () => {
    fake.recordYear = undefined;
    const r = await call(name, args);
    assert.ok(r.isError, text(r));
    assert.match(text(r), /nepodařilo zjistit účetní rok/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  });
}

test("not yearly records keep the request without definitionXMLTransfer", async () => {
  const r = await call("update_company", { guid: GUID, email: "info@example.invalid" });
  assert.ok(!r.isError, text(r));
  assert.ok(!("definitionXMLTransfer" in fake.mutations[0].variables));
  assert.doesNotMatch(fake.mutations[0].mutation, /definitionXMLTransfer/);
});

// Review !64 (#68): a year Money returns that is no accounting year is refused like a missing one.
for (const year of [0, -1, 1989, 2101, 2025.5]) {
  test(`record with year ${year} → refused, nothing sent`, async () => {
    fake.recordYear = year;
    const r = await call("update_internal_document", { documentNumber: "ID001", description: "Popis" });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /nepodařilo zjistit účetní rok/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.equal(fake.mutations.length, 0);
  });
}

// Review !64 (#68): year given → it filters the lookup, is sent in the record and is the
// year of definitionXMLTransfer (the found record carries the same year).
for (const [name, { definition, root }] of Object.entries({
  update_liability: { definition: "_PH+ZV", root: "liability" },
  update_internal_document: { definition: "_ID", root: "internalDocument" },
  update_receivable: { definition: "_PH+ZV", root: "receivable" },
})) {
  test(`${name}: given year = lookup filter = record year = definitionXMLTransfer.year`, async () => {
    fake.recordYear = 2024;
    const r = await call(name, { documentNumber: "D001", year: 2024, description: "Popis" });
    assert.ok(!r.isError, text(r));
    const lookup = fake.queries.find((q) => /Lookup_/.test(q.query));
    assert.deepEqual(lookup.variables.where.year, { eq: 2024 });
    const [sent] = fake.mutations;
    assert.equal(sent.variables[root].year, 2024);
    assert.deepEqual(sent.variables.definitionXMLTransfer, { shortCut: definition, year: 2024 });
    assertValid(sent);
  });
}

// Review !64 (#68): a documentYear update whose mutation has no schema default of the
// XML definition gets its own message before anything is read, not a „nepodařilo načíst“.
test("documentYear without a default XML definition → own refusal, nothing read or sent", async () => {
  const { executeGuardedUpdate } = await import("../dist/helpers/update-guard.js");
  const r = await executeGuardedUpdate(fake, {
    params: { documentNumber: "X1", note: "Poznámka" },
    keys: ["documentNumber"],
    documentYear: true,
    buildVariables: (p) => ({ doc: { documentNumber: p.documentNumber, note: p.note } }),
    lookup: () => ({ query: "query Lookup_x { x(skip: 0, take: 2) { totalCount items { id year } } }", root: "x", where: {}, label: "X1", mode: "unique" }),
    mutation: "mutation M($doc: X!) { updateNeznamy(doc: $doc) { guid isSuccess } }",
    mutationKey: "updateNeznamy",
  });
  assert.ok(r.isError);
  assert.match(text(r), /nemá výchozí definici XML přenosu pro mutaci updateNeznamy/);
  assert.match(text(r), /Nic se do Money neodeslalo/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});
