// create_ of codebooks kept per accounting year whose input type has no `year`
// (#50, decision 16): centres, operations, VAT accounting (acc/tr), bank
// accounts / cash boxes and job orders take an optional `year`, sent as
// `definitionXMLTransfer: { shortCut, year }` (the schema allows a year there,
// the input types have none). Before, `year` copied from list_* / get_* was
// silently dropped and the record landed in a year Money picked. Since #69 the
// key is checked before the write in the target year, and without `year` the
// agenda's current accounting year is checked and sent explicitly.
// Real tool handlers from dist/ run against a fake MoneyS3Client; every sent
// document is validated against docs/schema.graphql. Nothing talks to Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSchema, getVariableValues, parse, validate } from "graphql";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";
import { MUTATION_DEFINITION_DEFAULTS, toolNameToMutationField, withCreateYear } from "../dist/helpers/definition-xml-transfer.js";
import { INPUT_TYPE_FIELDS, MUTATION_INPUT_TYPES } from "../dist/helpers/write-inputs.generated.js";
import { callToolOrInvalid } from "./support/validation.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const schemaPath = process.env.MONEY_S3_SCHEMA ?? fileURLToPath(new URL("../docs/schema.graphql", import.meta.url));
const schema = buildSchema(fs.readFileSync(schemaPath, "utf8"));

const fake = {
  mutations: [],
  reads: [],
  getAgendaGuid() {
    return "aaaaaaaa-0000-0000-0000-000000000001";
  },
  /** Only the agenda's years and the key check (#69) may be read; the key is free. */
  async query(query, variables) {
    this.reads.push({ query, variables });
    if (/query ListYears/.test(query)) return { years: [{ id: "001", year: 2025 }, { id: "002", year: 2026 }] };
    const check = /query CreateKeyCheck_(\w+)/.exec(query);
    if (check) return { [check[1]]: { totalCount: 0, items: [] } };
    throw new Error(`unexpected read: ${query}`);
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
before(async () => {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerCodebookTools(server, fake);
  registerAgendaTools(server, fake);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
});
after(() => client?.close());
beforeEach(() => {
  fake.mutations.length = 0;
  fake.reads.length = 0;
});

const text = (r) => r.content.map((c) => c.text ?? "").join("\n");

/** The six creates and their minimal arguments. */
const CREATES = {
  create_centre: { shortCut: "S1", name: "Středisko" },
  create_operation: { shortCut: "C1" },
  create_vat_accounting_acc: { shortCut: "ZD1" },
  create_vat_accounting_tr: { shortCut: "ZD1" },
  create_bank_account_cash_box: { shortCut: "BU1" },
  create_job_order: { shortCut: "Z1" },
};

/** The sent document must be valid against the schema, variables included. */
function assertValid(name, { mutation, variables }) {
  const document = parse(mutation);
  assert.deepEqual(validate(schema, document).map(String), [], `${name}: invalid document`);
  const operation = document.definitions.find((d) => d.kind === "OperationDefinition");
  const { errors } = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
  assert.deepEqual((errors ?? []).map(String), [], `${name}: invalid variables`);
}

for (const [name, args] of Object.entries(CREATES)) {
  const field = toolNameToMutationField(name);

  test(`${name}: the record input type has no year — year goes through the XML transfer definition`, () => {
    const input = INPUT_TYPE_FIELDS[MUTATION_INPUT_TYPES[field]];
    assert.ok(input, field);
    assert.equal("year" in input, false, `${field} input has a year of its own — send it there`);
  });

  test(`${name}: year is sent as definitionXMLTransfer { shortCut: default, year }`, async () => {
    const r = await callToolOrInvalid(client, name, { ...args, year: 2025 });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    const [sent] = fake.mutations;
    assert.deepEqual(sent.variables.definitionXMLTransfer, { shortCut: MUTATION_DEFINITION_DEFAULTS[field], year: 2025 });
    assertValid(name, sent);
  });

  test(`${name}: year with definitionShortcut keeps both`, async () => {
    const r = await callToolOrInvalid(client, name, { ...args, year: 2025, definitionShortcut: "MOJE" });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: "MOJE", year: 2025 });
    assertValid(name, fake.mutations[0]);
  });

  test(`${name}: year → the key is checked in that year before the write (#69)`, async () => {
    const r = await callToolOrInvalid(client, name, { ...args, year: 2025 });
    assert.ok(!r.isError, text(r));
    const checks = fake.reads.filter((read) => /CreateKeyCheck_/.test(read.query));
    assert.equal(checks.length, 1);
    assert.deepEqual(checks[0].variables.where, { shortCut: { eq: args.shortCut }, year: { eq: 2025 } });
    assert.equal(fake.reads.some((read) => /ListYears/.test(read.query)), false, "an explicit year needs no list_years");
  });

  test(`${name}: without year the agenda's current accounting year is checked and sent (#69)`, async () => {
    const r = await callToolOrInvalid(client, name, args);
    assert.ok(!r.isError, text(r));
    const checks = fake.reads.filter((read) => /CreateKeyCheck_/.test(read.query));
    assert.deepEqual(checks.map((c) => c.variables.where.year), [{ eq: 2026 }]);
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: MUTATION_DEFINITION_DEFAULTS[field], year: 2026 });
    assertValid(name, fake.mutations[0]);
  });

  test(`${name}: a year out of range is refused, nothing is sent`, async () => {
    const r = await callToolOrInvalid(client, name, { ...args, year: 1800 });
    assert.ok(r.isError, text(r));
    assert.equal(fake.mutations.length, 0);
  });
}

test("the DefinitionXMLTransferRefInput of the schema accepts a year", () => {
  const type = schema.getType("DefinitionXMLTransferRefInput");
  assert.ok(type.getFields().year, "DefinitionXMLTransferRefInput.year missing");
});

test("withCreateYear refuses mutations without a definition or updates", () => {
  assert.throws(() => withCreateYear("mutation { x }", {}, "deleteCentre", 2025), /nepřijímá rok/);
  assert.throws(() => withCreateYear("mutation { x }", {}, "updateCentre", 2025), /nepřijímá rok/);
  const same = withCreateYear("mutation { x }", { a: 1 }, "createCentre", undefined);
  assert.deepEqual(same, { mutation: "mutation { x }", variables: { a: 1 } });
});
