// Issue #4: document creates/updates must offer the payment account, numerical
// series, předkontace + členění DPH and DUZP, and send them under the GraphQL
// names Money S3 expects. The real tool handlers from dist/ run against a fake
// client that records mutations; every recorded request is validated against
// docs/schema.graphql. Nothing talks to a real Money S3.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { z } from "zod";
import { buildSchema, getVariableValues, parse, validate } from "graphql";

import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { explainImportError } from "../dist/helpers/money-errors.js";
import { checkAssignmentHasVatClassification } from "../dist/helpers/document-fields.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";

// docs/schema.graphql (as exported from Money S3) contains two multi-line
// "..." descriptions that are not valid SDL; turn them into block strings.
const sdl = fs
  .readFileSync(new URL("../docs/schema.graphql", import.meta.url), "utf8")
  .replace(/(^[ \t]*)"([^"\n]*(?:\n[^"\n]*)+)"$/gm, (_m, indent, body) => `${indent}"""${body}"""`);
const schema = buildSchema(sdl);

const GUID = "00000000-0000-4000-8000-000000000001";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

/** Register tools on a stub server and record every mutation the fake client receives. */
function setup(importResult = { success: true, state: "OK", guid: GUID }) {
  const tools = new Map();
  const requests = [];
  // Stub of McpServer.registerTool(), which defineTool() calls.
  const server = {
    registerTool(name, config, handler) {
      // create_/update_ tools register a strict ZodObject (#46), the others a raw shape
      const schema = config.inputSchema?.safeParse ? config.inputSchema : z.object(config.inputSchema);
      tools.set(name, { shape: schema.shape, schema, handler });
    },
  };
  const client = {
    getAgendaGuid() {
      return AGENDA;
    },
    // Read-before-write lookups of update_* tools (#5): one live record with the GUID key.
    async query(query, variables) {
      // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
      if (/query ArticlePairingKeys/.test(query)) {
        const guids = variables?.where?.guid?.in ?? [];
        return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
      }
      const root = query.match(/\{\s*(\w+)\(skip/)[1];
      return { [root]: { totalCount: 1, items: [{ id: 1, guid: GUID, year: 2026, isDeleted: false }] } };
    },
    async mutate(mutation, variables) {
      requests.push({ mutation, variables });
      return new Proxy({}, { get: () => ({ guid: GUID, isSuccess: true }) });
    },
    async waitForImport() {
      return importResult;
    },
  };
  for (const register of [registerInvoiceTools, registerDocumentTools, registerOrderTools, registerWarehouseTools]) {
    register(server, client);
  }
  const call = async (name, args) => {
    const tool = tools.get(name);
    assert.ok(tool, `tool ${name} is not registered`);
    // McpServer validates and applies defaults with the same Zod shape.
    return tool.handler(tool.schema.parse(args));
  };
  return { tools, requests, call };
}

function assertSchemaValid({ mutation, variables }, label) {
  const document = parse(mutation);
  assert.deepEqual(validate(schema, document).map(String), [], `${label}: invalid document`);
  const operation = document.definitions.find((d) => d.kind === "OperationDefinition");
  const { errors } = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
  assert.deepEqual((errors ?? []).map(String), [], `${label}: variables do not match the schema`);
}

const POSTING = { accountAssignmentShortCut: "1FV", vatClassificationShortCut: "UD" };
const SERIES = { numericalSeriePrefix: "ZV" };
const DATE = "2026-12-01";
const item = { description: "Služba", amount: 1, unitPriceHc: 100 };

// tool → [args, GraphQL variable key, expected subset of the input]
const CASES = {
  create_issued_invoice: [
    { dateOfIssue: DATE, dateOfTaxing: DATE, dateOfMaturity: DATE, ...SERIES, ...POSTING, paymentAccountShortCut: "BAN", items: [item] },
    "issuedInvoice",
    { payOn: { shortCut: "BAN" }, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" }, dateOfTaxing: DATE },
  ],
  update_issued_invoice: [
    { guid: GUID, paymentAccountShortCut: "BAN", ...POSTING },
    "issuedInvoice",
    { payOn: { shortCut: "BAN" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_received_invoice: [
    { dateOfIssue: DATE, dateOfTaxing: DATE, dateOfMaturity: DATE, ...SERIES, ...POSTING, paymentAccountShortCut: "POK", items: [item] },
    "receivedInvoice",
    { payFrom: { shortCut: "POK" }, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  update_received_invoice: [
    { guid: GUID, paymentAccountShortCut: "POK" },
    "receivedInvoice",
    { payFrom: { shortCut: "POK" } },
  ],
  create_liability: [
    { dateOfIssue: DATE, dateOfTaxing: DATE, ...SERIES, ...POSTING, paymentAccountShortCut: "BAN" },
    "liability",
    { payFrom: { shortCut: "BAN" }, dateOfTaxing: DATE, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  update_liability: [
    { documentNumber: "ZV0001", dateOfTaxing: DATE, paymentAccountShortCut: "BAN", ...POSTING },
    "liability",
    { payFrom: { shortCut: "BAN" }, dateOfTaxing: DATE, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_receivable: [
    { dateOfIssue: DATE, dateOfTaxing: DATE, ...SERIES, ...POSTING },
    "receivable",
    { dateOfTaxing: DATE, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  update_receivable: [
    { documentNumber: "PO0001", dateOfTaxing: DATE, ...POSTING },
    "receivable",
    { dateOfTaxing: DATE, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_internal_document: [
    { dateOfAccountingEvent: DATE, ...SERIES, ...POSTING },
    "internalDocument",
    { numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  update_internal_document: [
    { documentNumber: "ID0001", ...POSTING },
    "internalDocument",
    { accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_cash_voucher: [
    { isExpense: true, dateOfPayment: DATE, cashBoxShortCut: "POK", ...SERIES, ...POSTING },
    "cashVoucher",
    { cashBox: { shortCut: "POK" }, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  update_cash_voucher: [
    { guid: GUID, dateOfTaxing: DATE, cashBoxShortCut: "POK", ...POSTING },
    "cashVoucher",
    { cashBox: { shortCut: "POK" }, dateOfTaxing: DATE, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_bank_statement: [
    { isExpense: false, dateOfPayment: DATE, bankAccountShortCut: "BAN", ...SERIES, ...POSTING },
    "bankStatement",
    { bankAccount: { shortCut: "BAN" }, numericalSerie: { prefix: "ZV" }, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
  create_received_slip: [
    { dateOfIssue: DATE, ...SERIES, items: [{ description: "Zboží", amount: 1, unitPriceHc: 100 }] },
    "receivedSlip",
    { numericalSerie: { prefix: "ZV" } },
  ],
  create_issued_order: [
    { dateOfIssue: DATE, ...SERIES },
    "issuedOrder",
    { numericalSerie: { prefix: "ZV" } },
  ],
  update_bank_statement: [
    { documentNumber: "BV0001", dateOfTaxing: DATE, bankAccountShortCut: "BAN", ...POSTING },
    "bankStatement",
    { bankAccount: { shortCut: "BAN" }, dateOfTaxing: DATE, accountAssignment: { shortCut: "1FV" }, vatClassification: { shortCut: "UD" } },
  ],
};

for (const [name, [args, key, expected]] of Object.entries(CASES)) {
  test(`${name} sends the posting fields under their schema names`, async () => {
    const { requests, call } = setup();
    const result = await call(name, args);
    assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
    assert.equal(requests.length, 1);
    assertSchemaValid(requests[0], name);
    const input = requests[0].variables[key];
    for (const [field, value] of Object.entries(expected)) {
      assert.deepEqual(input[field], value, `${name}: ${field}`);
    }
  });
}

test("omitted posting fields are not sent (the XML definition presets apply)", async () => {
  const { requests, call } = setup();
  await call("create_liability", { dateOfIssue: DATE });
  const input = requests[0].variables.liability;
  for (const field of ["payFrom", "numericalSerie", "accountAssignment", "vatClassification", "dateOfTaxing"]) {
    assert.ok(!(field in input), `${field} must not be sent`);
  }
});

test("receivables have no payment account in the schema, so the tool does not offer one", () => {
  const { tools } = setup();
  assert.ok(!("paymentAccountShortCut" in tools.get("create_receivable").shape));
  assert.ok(!("paymentAccountShortCut" in tools.get("update_receivable").shape));
  assert.ok(!schema.getType("ReceivableInput").getFields().payOn);
});

test("every document create tool offers numericalSeriePrefix with a codebook hint", () => {
  const { tools } = setup();
  const creates = [
    "create_issued_invoice", "create_received_invoice", "create_liability", "create_receivable",
    "create_internal_document", "create_cash_voucher", "create_bank_statement",
    "create_received_slip", "create_issued_slip", "create_sale_slip", "create_transfer_note",
    "create_received_delivery_note", "create_issued_delivery_note",
    "create_issued_order", "create_received_order", "create_issued_offer", "create_received_offer",
    "create_issued_inquiry", "create_received_inquiry",
  ];
  for (const name of creates) {
    const field = tools.get(name)?.shape.numericalSeriePrefix;
    assert.ok(field, `${name} lacks numericalSeriePrefix`);
    assert.match(field.description, /list_numerical_series/, name);
  }
});

test("create_issued_invoice refuses předkontace without členění DPH before sending", async () => {
  const { requests, call } = setup();
  const result = await call("create_issued_invoice", {
    dateOfIssue: DATE, dateOfTaxing: DATE, dateOfMaturity: DATE, accountAssignmentShortCut: "1FV",
  });
  assert.ok(result.isError);
  assert.match(result.content[0].text, /bez členění DPH/);
  assert.match(result.content[0].text, /vatClassificationShortCut/);
  assert.equal(requests.length, 0, "nothing may reach the import queue");
});

test("checkAssignmentHasVatClassification", () => {
  assert.equal(checkAssignmentHasVatClassification({}), undefined);
  assert.equal(checkAssignmentHasVatClassification({ vatClassificationShortCut: "UD" }), undefined);
  assert.equal(checkAssignmentHasVatClassification(POSTING), undefined);
  assert.match(checkAssignmentHasVatClassification({ accountAssignmentShortCut: "1FV" }), /-37094/);
  // A blank členění DPH is no členění DPH; a blank předkontace is no předkontace.
  assert.match(
    checkAssignmentHasVatClassification({ accountAssignmentShortCut: "1FV", vatClassificationShortCut: " " }),
    /-37094/,
  );
  assert.equal(checkAssignmentHasVatClassification({ accountAssignmentShortCut: "  " }), undefined);
});

test("empty shortcut strings are rejected by the tool schema", async () => {
  const { requests, call } = setup();
  await assert.rejects(
    call("create_issued_invoice", {
      dateOfIssue: DATE, accountAssignmentShortCut: "1FV", vatClassificationShortCut: "",
    }),
  );
  await assert.rejects(call("create_liability", { dateOfIssue: DATE, numericalSeriePrefix: "" }));
  assert.equal(requests.length, 0);
});

test("explainImportError names the parameter to fill in", () => {
  assert.equal(explainImportError(undefined), undefined);
  assert.equal(explainImportError("Neznámá chyba"), undefined);
  assert.match(explainImportError("(-37120) Musíte uvést zkratku účtu nebo pokladny."), /paymentAccountShortCut/);
  assert.match(explainImportError("Chyba -35500"), /list_bank_account_cash_boxes/);
  // Real report message of a shortcut missing in the agenda (TEST agenda 2026-12-18, #79).
  assert.match(
    explainImportError("[-37120] Uvedli jste neplatnou zkratku účtu nebo pokladny. Vyberte jinou ze seznamu."),
    /v agendě neexistuje.*list_bank_account_cash_boxes/,
  );
  assert.match(explainImportError("Chyba -50001: není zadána číselná řada"), /numericalSeriePrefix/);
  assert.match(explainImportError("Chyba -37094"), /vatClassificationShortCut/);
});

test("explainImportError gives no hint for unrelated errors that mention the same words", () => {
  // Duplicate number: the series is fine, the number is taken.
  assert.equal(explainImportError("Doklad s číslem ZV0001 v číselné řadě ZV již existuje."), undefined);
  // Unknown prefix: a series WAS given, it is just wrong.
  assert.equal(explainImportError('Číselná řada "QQ" nebyla nalezena'), undefined);
  // Unknown členění DPH: one WAS given.
  assert.equal(explainImportError('Členění DPH "XY" neexistuje.'), undefined);
  // Codes embedded in longer numbers / document numbers are not error codes.
  assert.equal(explainImportError("Doklad FV-500012 nelze uložit"), undefined);
  assert.equal(explainImportError("Chyba -370940"), undefined);
  assert.equal(explainImportError("Chyba 1-35500"), undefined);
});

test("check_import_status adds the hint to a rejected import", async () => {
  const tools = new Map();
  const server = { registerTool(name, config, handler) { tools.set(name, { shape: config.inputSchema, handler }); } };
  const client = {
    getAgendaGuid: () => undefined,
    async query() {
      return { importStatus: { guid: GUID, state: "ERROR", stateInfo: "(-50001) chyba" } };
    },
  };
  registerImportStatusTools(server, client);
  const result = await tools.get("check_import_status").handler({ guid: GUID });
  assert.ok(!result.isError);
  assert.match(result.content[0].text, /numericalSeriePrefix/);

  client.query = async () => ({ importStatus: { guid: GUID, state: "OK", stateInfo: null } });
  const ok = await tools.get("check_import_status").handler({ guid: GUID });
  assert.doesNotMatch(ok.content[0].text, /napoveda/);
});

test("a rejected import carries the hint in the tool error", async () => {
  const { call } = setup({
    success: false,
    state: "ERROR",
    stateInfo: "(-37120) Musíte uvést zkratku účtu nebo pokladny.",
    guid: GUID,
  });
  const result = await call("create_received_invoice", { dateOfIssue: DATE, dateOfTaxing: DATE, dateOfMaturity: DATE });
  assert.ok(result.isError);
  const text = result.content[0].text;
  assert.match(text, /Import selhal \(ERROR\)/);
  assert.match(text, /Nápověda: .*paymentAccountShortCut/);
});

test("document create/update tools keep definitionShortcut (#3) next to the new fields", async () => {
  const { tools, requests, call } = setup();
  for (const name of Object.keys(CASES)) {
    assert.ok(tools.get(name).shape.definitionShortcut, `${name} lacks definitionShortcut`);
  }
  const result = await call("create_liability", { dateOfIssue: DATE, paymentAccountShortCut: "BAN", definitionShortcut: "_MOJE" });
  assert.ok(!result.isError, result.content[0].text);
  assertSchemaValid(requests[0], "create_liability + definitionShortcut");
  // The year of the date goes along (#73): Money would write into the current year otherwise.
  assert.deepEqual(requests[0].variables.definitionXMLTransfer, { shortCut: "_MOJE", year: 2026 });
  assert.deepEqual(requests[0].variables.liability.payFrom, { shortCut: "BAN" });
});
