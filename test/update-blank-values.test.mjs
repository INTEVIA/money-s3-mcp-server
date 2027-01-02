// Blank values in updates (#28): an object without a single defined field is
// blank (update_wage with `employmentRelationships: [{}]`), every string
// parameter of an update_* tool declares `minLength` in its inputSchema, and an
// ambiguous document number says the update cannot be done through the API.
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
import { findBlank } from "../dist/helpers/update-guard.js";

const GUID = "11111111-2222-3333-4444-555555555555";
const OTHER_GUID = "99999999-8888-7777-6666-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

const fake = {
  items: [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID }],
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
    return { [root]: { totalCount: this.items.length, items: this.items } };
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
  fake.items = [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID }];
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

const call = (name, args) => client.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;

test("findBlank: object without a defined field is blank", () => {
  assert.equal(findBlank({}), "(objekt)");
  assert.equal(findBlank({ a: undefined }), "(objekt)");
  assert.equal(findBlank({ list: [{}] }), "list[0]");
  assert.equal(findBlank({ list: [{ id: undefined }] }), "list[0]");
  assert.equal(findBlank({ list: [{ id: 1 }], note: "x" }), undefined);
  assert.equal(findBlank({ nested: { deep: {} } }), "nested.deep");
});

test("update_wage with an empty employment relationship → refused, nothing is read or sent", async () => {
  const r = await call("update_wage", { personalNumber: "007", year: 2026, month: 1, employmentRelationships: [{}] });
  assert.ok(r.isError);
  assert.match(text(r), /employmentRelationships\[0\]/);
  assert.match(text(r), /je prázdné/);
  assert.match(text(r), /Nic se do Money neodeslalo/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("update_wage with a filled employment relationship is sent", async () => {
  const r = await call("update_wage", {
    personalNumber: "007", year: 2026, month: 1, employmentRelationships: [{ workedDays: 20 }],
  });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  assert.deepEqual(fake.mutations[0].variables.wage.employmentRelationships, [{ workedDays: 20 }]);
});

/** Paths of string properties without minLength ≥ 1 in a JSON schema. */
function stringsWithoutMinLength(schema, path = "") {
  if (!schema || typeof schema !== "object") return [];
  const found = [];
  const isString = schema.type === "string" || (Array.isArray(schema.type) && schema.type.includes("string"));
  if (isString && !schema.enum && schema.const === undefined && !(schema.minLength >= 1)) found.push(path || "(root)");
  for (const [k, v] of Object.entries(schema.properties ?? {})) found.push(...stringsWithoutMinLength(v, path ? `${path}.${k}` : k));
  if (schema.items) found.push(...stringsWithoutMinLength(schema.items, `${path}[]`));
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    for (const [i, v] of (schema[key] ?? []).entries()) found.push(...stringsWithoutMinLength(v, `${path}<${key}${i}>`));
  }
  return found;
}

test("every string parameter of every update_* tool declares minLength ≥ 1 in inputSchema", () => {
  const updates = tools.filter((t) => t.name.startsWith("update_"));
  assert.ok(updates.length > 30, "update tools are registered");
  const missing = updates.flatMap((t) => stringsWithoutMinLength(t.inputSchema).map((p) => `${t.name}.${p}`));
  assert.deepEqual(missing, []);
  // The check really sees string parameters (not just an empty walk).
  const wage = updates.find((t) => t.name === "update_wage");
  assert.equal(wage.inputSchema.properties.personalNumber.minLength, 1);
  assert.equal(wage.inputSchema.properties.note.minLength, 1);
  assert.ok(wage.inputSchema.properties.note.description, "description is kept");
});

test("create_* tools keep their string schemas unchanged (only updates get minLength)", () => {
  const create = tools.find((t) => t.name === "create_wage");
  assert.equal(create.inputSchema.properties.note.minLength, undefined);
});

test("empty string in an update is refused by input validation, nothing is sent", async () => {
  const r = await call("update_centre", { shortCut: "STR1", name: "" });
  assert.ok(r.isError);
  assert.match(text(r), /prázdné/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("nested strings (items) get minLength too", () => {
  const invoice = tools.find((t) => t.name === "update_issued_invoice");
  const item = invoice.inputSchema.properties.items.items;
  const strings = Object.entries(item.properties).filter(([, v]) => v.type === "string" && !v.enum);
  assert.ok(strings.length > 0, "invoice items have string fields");
  for (const [k, v] of strings) assert.ok(v.minLength >= 1, `items.${k}`);
});

test("ambiguous document number explains that the document must be edited in Money", async () => {
  fake.items = [
    { __typename: "X", id: 7, year: 2026, isDeleted: false, guid: GUID },
    { __typename: "X", id: 8, year: 2025, isDeleted: false, guid: OTHER_GUID },
  ];
  let r = await call("update_issued_invoice", { guid: GUID, documentNumber: "FV2026001", description: "Popis" });
  assert.ok(r.isError);
  assert.match(text(r), /nedokáže určit, který rok je správný/);
  assert.match(text(r), /přímo v Money/);

  r = await call("update_received_order", { documentNumber: "OP001", description: "Popis" });
  assert.ok(r.isError);
  assert.match(text(r), /není jednoznačný/);
  assert.match(text(r), /přímo v Money/);
  assert.equal(fake.mutations.length, 0);
});
