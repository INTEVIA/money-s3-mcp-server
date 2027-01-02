// Guarded deletes (issue #16): every delete_* tool reads the record before
// deleting it, yearly codebooks and documents default to the agenda's current
// accounting year and always send `year` in the mutation, and the response
// identifies the deleted record.
// Runs the real tool handlers from dist/ against a fake MoneyS3Client; all data
// is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { registerCompanyTools } from "../dist/tools/companies.js";
import { registerEmployeeTools } from "../dist/tools/employees.js";
import { DELETE_LOOKUP_MAX_RECORDS } from "../dist/helpers/delete-guard.js";
import { callToolOrInvalid } from "./support/validation.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";
const OTHER_AGENDA = "bbbbbbbb-0000-0000-0000-000000000002";

/** Does a record match a GraphQL `where` (eq filters only, as the guard sends)? */
function matches(record, where, ignoreYear) {
  return Object.entries(where ?? {}).every(([field, cond]) => {
    if (field === "year" && ignoreYear) return true;
    // Model a case/whitespace-insensitive eq on strings (as SQL Server collations do).
    const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : v);
    return norm(record[field]) === norm(cond.eq);
  });
}

/** Value of a record at a sort path (`{ warehouse: { id: "ASC" } }` → record.warehouse.id). */
function sortKey(entry, record) {
  const [field, dir] = Object.entries(entry)[0];
  if (typeof dir === "object") return sortKey(dir, record?.[field] ?? {});
  return { value: record?.[field], desc: dir === "DESC" };
}

/** Sort rows by a GraphQL `order` array (ascending/descending, entries in order). */
function applyOrder(rows, order) {
  return [...rows].sort((a, b) => {
    for (const entry of order) {
      const ka = sortKey(entry, a);
      const kb = sortKey(entry, b);
      if (ka.value === kb.value) continue;
      const less = ka.value === undefined || (kb.value !== undefined && ka.value < kb.value);
      return (less ? -1 : 1) * (ka.desc ? -1 : 1);
    }
    return 0;
  });
}

/** Fake MoneyS3Client. `records[root]` = rows of that collection. */
const fake = {
  records: {},
  years: [2024, 2025, 2026],
  failYears: false,
  ignoreYearFilter: false,
  totalOverride: undefined,
  takeCap: undefined,
  /**
   * Model an API without a stable default order (#45): a page requested
   * without `order` past the first one starts one record late, so the record
   * at index `skip` is never returned.
   */
  unstableWithoutOrder: false,
  importState: "OK",
  agendaGuid: AGENDA,
  /** Called after every lookup (e.g. to simulate a concurrent switch_agenda). */
  afterQuery: undefined,
  queries: [],
  mutations: [],
  polls: [],
  getAgendaGuid() {
    return this.agendaGuid;
  },
  async query(query, variables, options = {}) {
    this.queries.push({ query, variables, agendaGuid: options.agendaGuid });
    this.afterQuery?.();
    if (/importStatus/.test(query)) return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
    if (/\byears\s*\{/.test(query)) {
      if (this.failYears) throw new Error("fetch failed");
      return { years: this.years.map((year, i) => ({ id: String(i + 1).padStart(3, "0"), year })) };
    }
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    const all = (this.records[root] ?? []).filter((r) => matches(r, variables?.where, this.ignoreYearFilter));
    const ordered = Array.isArray(variables?.order) && variables.order.length > 0 ? applyOrder(all, variables.order) : all;
    const skip = variables?.skip ?? 0;
    const take = Math.min(variables?.take ?? all.length, this.takeCap ?? Infinity);
    const start = this.unstableWithoutOrder && ordered === all && skip > 0 ? skip + 1 : skip;
    return { [root]: { totalCount: this.totalOverride ?? all.length, items: ordered.slice(start, start + take) } };
  },
  async mutate(mutation, variables, options = {}) {
    this.mutations.push({ mutation, variables, agendaGuid: options.agendaGuid });
    const key = mutation.match(/\{\s*(\w+)\(/)[1];
    return { [key]: { guid: GUID, isSuccess: true } };
  },
  async waitForImport(guid, options = {}) {
    this.polls.push(options.agendaGuid);
    if (this.importState === "TIMEOUT") {
      return { success: false, state: "TIMEOUT", lastState: "UNPROCESSED", lastStateInfo: "Čeká ve frontě", stateInfo: `Import nebyl dokončen do 30 s. NEPOSÍLEJ zápis znovu (guid ${guid}).`, guid };
    }
    if (this.importState === "UNKNOWN") {
      return { success: false, state: "UNKNOWN", stateInfo: `Zápis byl přijat do fronty importu (guid ${guid}), ale stav se nepodařilo ověřit. NEPOSÍLEJ zápis znovu.`, guid };
    }
    return { success: this.importState !== "ERROR", state: this.importState, stateInfo: this.importState === "WARNING" ? "Částečně zpracováno" : undefined, guid };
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
    registerAgendaTools,
    registerCodebookTools,
    registerDocumentTools,
    registerInvoiceTools,
    registerOrderTools,
    registerWarehouseTools,
    registerCompanyTools,
    registerEmployeeTools,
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
  fake.records = {};
  fake.years = [2024, 2025, 2026];
  fake.failYears = false;
  fake.ignoreYearFilter = false;
  fake.totalOverride = undefined;
  fake.takeCap = undefined;
  fake.unstableWithoutOrder = false;
  fake.importState = "OK";
  fake.agendaGuid = AGENDA;
  fake.afterQuery = undefined;
  fake.queries = [];
  fake.mutations = [];
  fake.polls = [];
});

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  return { ...res, text: res.content.map((c) => c.text).join("\n") };
}

/**
 * Yearly codebooks: tool, collection root, key args, record key fields,
 * mutation name and variable.
 */
const YEARLY = {
  delete_centre: { root: "centres", args: { id: 7 }, rec: { id: 7, shortCut: "STR1", name: "Výroba" }, mutation: "deleteCentre", input: "centre" },
  delete_operation: { root: "operations", args: { id: 7 }, rec: { id: 7, shortCut: "CIN1", name: "Montáž" }, mutation: "deleteOperation", input: "operation" },
  delete_job_order: { root: "jobOrders", args: { id: 7 }, rec: { id: 7, shortCut: "ZAK1", name: "Zakázka" }, mutation: "deleteJobOrder", input: "jobOrder" },
  delete_vat_accounting_acc: { root: "vatAccountingAccs", args: { id: 7 }, rec: { id: 7, shortCut: "DPH1", description: "Popis" }, mutation: "deleteVatAccountingAcc", input: "vatAccountingAcc" },
  delete_vat_accounting_tr: { root: "vatAccountingTrs", args: { id: 7 }, rec: { id: 7, shortCut: "DPH1", description: "Popis" }, mutation: "deleteVatAccountingTr", input: "vatAccountingTr" },
  delete_account_assignment_acc: { root: "accountAssignmentAccs", args: { shortCut: "1FV" }, rec: { shortCut: "1FV", description: "Prodej" }, mutation: "deleteAccountAssignmentAcc", input: "accountAssignmentAcc" },
  delete_account_assignment_tr: { root: "accountAssignmentTrs", args: { shortCut: "1FV" }, rec: { shortCut: "1FV", description: "Prodej" }, mutation: "deleteAccountAssignmentTr", input: "accountAssignmentTr" },
  delete_account_chart: { root: "accountCharts", args: { account: "311000" }, rec: { account: "311000", name: "Odběratelé" }, mutation: "deleteAccountChart", input: "accountChart" },
  delete_account_movement: { root: "accountMovements", args: { shortCut: "P1" }, rec: { shortCut: "P1", description: "Pohyb" }, mutation: "deleteAccountMovement", input: "accountMovement" },
  delete_bank_account_cash_box: { root: "bankAccountCashBoxes", args: { shortCut: "BAN" }, rec: { shortCut: "BAN", description: "Banka" }, mutation: "deleteBankAccountCashBox", input: "bankAccountCashBox" },
};

/** Documents: tool → [collection root, mutation variable name]. */
const DOCUMENTS = {
  delete_issued_invoice: ["issuedInvoices", "issuedInvoice"],
  delete_received_invoice: ["receivedInvoices", "receivedInvoice"],
  delete_cash_voucher: ["cashVouchers", "cashVoucher"],
  delete_bank_statement: ["bankStatements", "bankStatement"],
  delete_internal_document: ["internalDocuments", "internalDocument"],
  delete_liability: ["liabilities", "liability"],
  delete_receivable: ["receivables", "receivable"],
  delete_received_order: ["receivedOrders", "receivedOrder"],
  delete_issued_order: ["issuedOrders", "issuedOrder"],
  delete_received_offer: ["receivedOffers", "receivedOffer"],
  delete_issued_offer: ["issuedOffers", "issuedOffer"],
  delete_received_inquiry: ["receivedInquiries", "receivedInquiry"],
  delete_issued_inquiry: ["issuedInquiries", "issuedInquiry"],
  delete_received_slip: ["receivedSlips", "receivedSlip"],
  delete_issued_slip: ["issuedSlips", "issuedSlip"],
  delete_sale_slip: ["saleSlips", "saleSlip"],
  delete_transfer_note: ["transferNotes", "transferNote"],
  delete_received_delivery_note: ["receivedDeliveryNotes", "receivedDeliveryNote"],
  delete_issued_delivery_note: ["issuedDeliveryNotes", "issuedDeliveryNote"],
  delete_stock_taking_document: ["stockTakingDocuments", "stockTakingDocument"],
};

/** delete_* tools that cannot be guarded (no query in the API). */
const UNGUARDED = new Set(["delete_wage"]);

/** Generic arguments for a delete tool, built from its input schema. */
function genericArgs(tool) {
  const args = {};
  for (const name of Object.keys(tool.inputSchema.properties ?? {})) {
    if (name === "year") continue;
    if (name === "id") args.id = 4242;
    else if (name === "dateFrom") args.dateFrom = "2026-01-01";
    else args[name] = "NEEXISTUJE";
  }
  return args;
}

test("every delete_* tool (except delete_wage) refuses a missing record without sending a mutation", async () => {
  const deleteTools = tools.filter((t) => t.name.startsWith("delete_") && !UNGUARDED.has(t.name));
  assert.ok(deleteTools.length >= 30, `expected all delete tools, got ${deleteTools.length}`);
  for (const tool of deleteTools) {
    fake.queries = [];
    fake.mutations = [];
    const res = await call(tool.name, genericArgs(tool));
    assert.equal(res.isError, true, `${tool.name} must refuse: ${res.text}`);
    assert.match(res.text, /Nic se nesmazalo/, tool.name);
    assert.equal(fake.mutations.length, 0, `${tool.name} sent a mutation`);
    assert.ok(fake.queries.length > 0, `${tool.name} did not read the record`);
  }
});

test("yearly codebooks and documents expose year as an optional integer", () => {
  for (const name of [...Object.keys(YEARLY), ...Object.keys(DOCUMENTS)]) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, name);
    const year = tool.inputSchema.properties.year;
    assert.equal(year?.type, "integer", name);
    assert.ok(!(tool.inputSchema.required ?? []).includes("year"), name);
    assert.match(year.description, /aktuální účetní rok/, name);
  }
});

for (const [name, cfg] of Object.entries(YEARLY)) {
  test(`${name}: defaults to the current accounting year, sends year, reports the record`, async () => {
    // Another record in 2025 under a different key must not matter.
    const otherKey = cfg.rec.id !== undefined ? { id: 99 } : cfg.rec.account !== undefined ? { account: "999999" } : { shortCut: "JINY" };
    fake.records[cfg.root] = [
      { ...cfg.rec, ...otherKey, year: 2025 },
      { ...cfg.rec, year: 2026 },
    ];
    const res = await call(name, cfg.args);
    assert.ok(!res.isError, res.text);
    assert.equal(fake.mutations.length, 1);
    const input = fake.mutations[0].variables[cfg.input];
    assert.deepEqual(input, { ...cfg.args, year: 2026 });
    assert.match(fake.mutations[0].mutation, new RegExp(cfg.mutation));
    const body = JSON.parse(res.text);
    assert.equal(body.deleted.year, 2026);
    const keyValue = cfg.rec.shortCut ?? cfg.rec.account;
    assert.equal(body.deleted.shortCut ?? body.deleted.account, keyValue);
    assert.match(body.message, /z účetního roku 2026/);
    assert.match(body.message, new RegExp(keyValue));
    // The target year is read first; the other years are checked one by one, every read year-filtered.
    const lookups = fake.queries.filter((q) => q.variables?.where);
    assert.equal(lookups[0].variables.where.year?.eq, 2026);
    assert.ok(lookups.every((q) => q.variables.where.year?.eq !== undefined));
    assert.ok(lookups.some((q) => q.variables.where.year.eq === 2025));
  });

  test(`${name}: same key live in the default year and another year without year → refused, nothing sent`, async () => {
    fake.records[cfg.root] = [
      { ...cfg.rec, year: 2025, ...(cfg.rec.name ? { name: "Loňský" } : { description: "Loňský" }) },
      { ...cfg.rec, year: 2026 },
    ];
    const res = await call(name, cfg.args);
    assert.equal(res.isError, true, res.text);
    assert.match(res.text, /existuje ve více účetních letech: 2025 \(.*Loňský.*\), 2026 \(/);
    assert.match(res.text, /zadej year/);
    assert.match(res.text, /Nic se nesmazalo/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: same key in two years with an explicit year → deleted from that year`, async () => {
    fake.records[cfg.root] = [
      { ...cfg.rec, year: 2025 },
      { ...cfg.rec, year: 2026 },
    ];
    const res = await call(name, { ...cfg.args, year: 2026 });
    assert.ok(!res.isError, res.text);
    assert.deepEqual(fake.mutations[0].variables[cfg.input], { ...cfg.args, year: 2026 });
    // Fast path: no other year is read.
    assert.ok(fake.queries.filter((q) => q.variables?.where).every((q) => q.variables.where.year.eq === 2026));
  });

  test(`${name}: record only in another year is refused, nothing sent`, async () => {
    fake.records[cfg.root] = [{ ...cfg.rec, year: 2025 }];
    const res = await call(name, cfg.args);
    assert.equal(res.isError, true);
    assert.match(res.text, /neexistuje v účetním roce 2026, existuje jen v roce 2025 – pro smazání zadej year: 2025/);
    assert.match(res.text, /Nic se nesmazalo/);
    assert.equal(fake.mutations.length, 0);
    // Every read is year-filtered: the target year first, then each other year separately.
    const lookups = fake.queries.filter((q) => q.variables?.where);
    assert.ok(lookups.some((q) => q.variables.where.year?.eq === 2026));
    assert.ok(lookups.some((q) => q.variables.where.year?.eq === 2025));
    assert.ok(lookups.every((q) => q.variables.where.year !== undefined));
  });

  test(`${name}: explicit year deletes from that year`, async () => {
    fake.records[cfg.root] = [{ ...cfg.rec, year: 2025 }];
    const res = await call(name, { ...cfg.args, year: 2025 });
    assert.ok(!res.isError, res.text);
    assert.deepEqual(fake.mutations[0].variables[cfg.input], { ...cfg.args, year: 2025 });
    // No need to ask for the current year when the year is given.
    assert.ok(!fake.queries.some((q) => /\byears\s*\{/.test(q.query)));
  });
}

test("document ID live in the default year and in another year (next year opened early) → refused with both numbers", async () => {
  fake.years = [2025, 2026, 2027];
  fake.records.issuedInvoices = [
    { id: 5, year: 2026, documentNumber: "FV2026005", description: "Letošní" },
    { id: 5, year: 2027, documentNumber: "FV2027005", description: "Nová" },
  ];
  let res = await call("delete_issued_invoice", { id: 5 });
  assert.equal(res.isError, true);
  assert.match(res.text, /ID 5 existuje ve více účetních letech: 2026 \(FV2026005 – Letošní\), 2027 \(FV2027005 – Nová\)/);
  assert.equal(fake.mutations.length, 0);

  res = await call("delete_issued_invoice", { id: 5, year: 2026 });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.issuedInvoice, { id: 5, year: 2026 });
});

test("default year: another year that cannot be checked → explicit year required, nothing sent", async () => {
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
  const orig = fake.query;
  fake.query = async function (query, variables) {
    if (variables?.where?.year?.eq === 2025) throw new Error("GraphQL error");
    return orig.call(this, query, variables);
  };
  try {
    const res = await call("delete_centre", { id: 7 });
    assert.equal(res.isError, true);
    assert.match(res.text, /v roce 2025 .*se nepodařilo ověřit/);
    assert.match(res.text, /Zadej parametr year/);
    assert.equal(fake.mutations.length, 0);
    // With an explicit year the other years are not read at all.
    const ok = await call("delete_centre", { id: 7, year: 2026 });
    assert.ok(!ok.isError, ok.text);
  } finally {
    fake.query = orig;
  }
});

test("explicit year, missing key, list_years failing → says other years could not be checked", async () => {
  fake.failYears = true;
  fake.records.centres = [{ id: 8, year: 2026, shortCut: "STR8" }];
  const res = await call("delete_centre", { id: 7, year: 2026 });
  assert.equal(res.isError, true);
  assert.match(res.text, /jiné účetní roky se nepodařilo ověřit/);
  assert.doesNotMatch(res.text, /ani v jiném účetním roce/);
  assert.equal(fake.mutations.length, 0);
});

test("server omitting totalCount: paging continues past the first page", async () => {
  fake.records.centres = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, year: 2026, shortCut: `S${i + 1}` }));
  const orig = fake.query;
  fake.query = async function (query, variables) {
    const res = await orig.call(this, query, variables);
    if (res.centres) res.centres.totalCount = null;
    return res;
  };
  try {
    const res = await call("delete_centre", { id: 117, year: 2026 });
    assert.ok(!res.isError, res.text);
    assert.equal(JSON.parse(res.text).deleted.shortCut, "S117");
  } finally {
    fake.query = orig;
  }
});

test("lookup query failing → error says nothing was deleted", async () => {
  const orig = fake.query;
  fake.query = async function (query, variables) {
    if (/centres\(skip/.test(query)) throw new Error("fetch failed");
    return orig.call(this, query, variables);
  };
  try {
    const res = await call("delete_centre", { id: 7, year: 2026 });
    assert.equal(res.isError, true);
    assert.match(res.text, /fetch failed/);
    assert.match(res.text, /Nic se nesmazalo/);
    assert.equal(fake.mutations.length, 0);
  } finally {
    fake.query = orig;
  }
});

test("record deleted in the target year, live in another → the other year is named", async () => {
  fake.records.issuedInvoices = [
    { id: 5, year: 2026, documentNumber: "FV1", isDeleted: true },
    { id: 5, year: 2025, documentNumber: "FV0" },
  ];
  const res = await call("delete_issued_invoice", { id: 5 });
  assert.equal(res.isError, true);
  assert.match(res.text, /označený jako smazaný\. Živý záznam s tímto klíčem existuje v roce 2025 – pro smazání zadej year: 2025/);
  assert.equal(fake.mutations.length, 0);
});

for (const [name, [root, inputName]] of Object.entries(DOCUMENTS)) {
  test(`${name}: verifies the document in the target year and sends year`, async () => {
    fake.records[root] = [{ id: 5, year: 2026, documentNumber: "DOC2026005", description: "Doklad" }];
    const res = await call(name, { id: 5 });
    assert.ok(!res.isError, res.text);
    assert.equal(fake.mutations.length, 1);
    assert.deepEqual(Object.keys(fake.mutations[0].variables), [inputName]);
    assert.deepEqual(fake.mutations[0].variables[inputName], { id: 5, year: 2026 });
    const body = JSON.parse(res.text);
    assert.equal(body.deleted.id, 5);
    assert.match(body.message, /2026/);
  });
}

test("API ignoring the year filter: a record from another year is still refused", async () => {
  fake.ignoreYearFilter = true;
  fake.records.centres = [{ id: 7, year: 2025, shortCut: "STR1", name: "Loňské" }];
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.match(res.text, /neexistuje v účetním roce 2026, existuje jen v roce 2025/);
  assert.equal(fake.mutations.length, 0);
});

test("ID-keyed yearly codebook is found by paging through the year", async () => {
  fake.records.centres = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, year: 2026, shortCut: `S${i + 1}`, name: `Středisko ${i + 1}` }));
  const res = await call("delete_centre", { id: 117 });
  assert.ok(!res.isError, res.text);
  const lookups = fake.queries.filter((q) => /centres\(skip/.test(q.query) && q.variables.where.year.eq === 2026);
  assert.equal(lookups.length, 3);
  assert.equal(JSON.parse(res.text).deleted.shortCut, "S117");
});

test("too many records to verify → refused", async () => {
  fake.records.centres = [{ id: 1, year: 2026, shortCut: "S1" }];
  fake.totalOverride = DELETE_LOOKUP_MAX_RECORDS + 1;
  const res = await call("delete_centre", { id: 1 });
  assert.equal(res.isError, true);
  assert.match(res.text, /limit/);
  assert.equal(fake.mutations.length, 0);
});

test("ambiguous key in the target year → refused", async () => {
  fake.records.accountCharts = [
    { account: "311000", year: 2026, name: "A" },
    { account: "311000", year: 2026, name: "B" },
  ];
  const res = await call("delete_account_chart", { account: "311000" });
  assert.equal(res.isError, true);
  assert.match(res.text, /není jednoznačný/);
  assert.equal(fake.mutations.length, 0);
});

test("document already marked as deleted → refused", async () => {
  fake.records.issuedInvoices = [{ id: 5, year: 2026, documentNumber: "FV1", isDeleted: true }];
  const res = await call("delete_issued_invoice", { id: 5 });
  assert.equal(res.isError, true);
  assert.match(res.text, /je už v účetním roce 2026 označený jako smazaný/);
  assert.doesNotMatch(res.text, /neexistuje/);
  assert.equal(fake.mutations.length, 0);
});

test("current accounting year cannot be determined → refused, nothing sent", async () => {
  fake.years = [];
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1" }];
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.match(res.text, /aktuální účetní rok/);
  assert.equal(fake.mutations.length, 0);
});

test("years query failing → error, nothing sent", async () => {
  fake.failYears = true;
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.equal(fake.mutations.length, 0);
});

test("delete_vat_classification matches shortCut and dateFrom", async () => {
  fake.records.vatClassifications = [{ shortCut: "UD", dateFrom: "2025-01-01", description: "Tuzemsko" }];
  let res = await call("delete_vat_classification", { shortCut: "UD", dateFrom: "2026-01-01" });
  assert.equal(res.isError, true);
  assert.equal(fake.mutations.length, 0);

  res = await call("delete_vat_classification", { shortCut: "UD", dateFrom: "2025-01-01" });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.vatClassification, { shortCut: "UD", dateFrom: "2025-01-01" });
});

test("delete_vat_classification sends dateFrom of the verified record (#28)", async () => {
  // The API returns dateFrom as DateTime; the mutation takes Date (YYYY-MM-DD).
  fake.records.vatClassifications = [{ shortCut: "UD", dateFrom: "2025-01-01T00:00:00", description: "Tuzemsko" }];
  const res = await call("delete_vat_classification", { shortCut: "ud", dateFrom: "2025-01-01" });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.vatClassification, { shortCut: "UD", dateFrom: "2025-01-01" });
});

test("records without accounting year are verified by ID and sent without year", async () => {
  fake.records.companies = [{ id: 9, code: "F9", identificationNumber: "12345678", billingAddress: { name: "Firma s.r.o." } }];
  const res = await call("delete_company", { id: 9 });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.company, { id: 9 });
  const body = JSON.parse(res.text);
  assert.equal(body.deleted.name, "Firma s.r.o.");
  assert.doesNotMatch(body.message, /účetního roku/);
  assert.ok(!fake.queries.some((q) => /\byears\s*\{/.test(q.query)));
});

test("year must be an integer within 1990–2100", async () => {
  for (const year of [2026.5, 20266, 1989, 2101]) {
    const res = await call("delete_centre", { id: 7, year });
    assert.equal(res.isError, true, String(year));
  }
  assert.equal(fake.mutations.length, 0);
});

test("key missing in every year → refused with a hint that does not promise a year parameter", async () => {
  fake.records.centres = [{ id: 8, year: 2026, shortCut: "STR8" }];
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.match(res.text, /neexistuje v účetním roce 2026 ani v jiném účetním roce/);
  assert.match(res.text, /zkontroluj klíč a pole year/);
  assert.doesNotMatch(res.text, /s parametrem year/);
  assert.equal(fake.mutations.length, 0);
});

test("key in several other years → all of them are named", async () => {
  fake.records.accountCharts = [
    { account: "311000", year: 2024, name: "A" },
    { account: "311000", year: 2025, name: "B" },
  ];
  const res = await call("delete_account_chart", { account: "311000" });
  assert.equal(res.isError, true);
  assert.match(res.text, /existuje jen v letech 2024, 2025/);
  assert.equal(fake.mutations.length, 0);
});

test("the mutation carries the verified record's own key value", async () => {
  fake.records.accountAssignmentAccs = [{ shortCut: "1FV", year: 2026, description: "Prodej" }];
  const res = await call("delete_account_assignment_acc", { shortCut: " 1fv" });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.accountAssignmentAcc, { shortCut: "1FV", year: 2026 });
});

test("a record repeated across pages is not reported as ambiguous", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, year: 2026, shortCut: `S${i + 1}` }));
  // Unstable order: record 50 appears on page 1 and again on page 2.
  rows.splice(55, 0, { id: 50, year: 2026, shortCut: "S50" });
  fake.records.centres = rows;
  fake.totalOverride = rows.length;
  const res = await call("delete_centre", { id: 50 });
  assert.ok(!res.isError, res.text);
  assert.equal(fake.mutations.length, 1);
});

test("every read-before-delete lookup page is requested with a deterministic order (#45)", async () => {
  fake.years = [2024, 2025, 2026];
  // > one page per year, so the scan really pages (skip > 0).
  const rows = [];
  for (const year of fake.years) {
    for (let i = 1; i <= 60; i++) rows.push({ id: i, year, shortCut: `S${i}`, name: `Středisko ${i}` });
  }
  fake.records.centres = rows;
  await call("delete_centre", { id: 7 });
  const lookups = fake.queries.filter((q) => /query LookupDelete_/.test(q.query));
  assert.ok(lookups.length >= 6, `got ${lookups.length}`);
  assert.ok(lookups.some((q) => q.variables.skip > 0));
  for (const q of lookups) {
    assert.match(q.query, /\$order: \[ICentreSortInput!\]/);
    assert.match(q.query, /order: \$order/);
    assert.deepEqual(q.variables.order, [{ shortCut: "ASC" }, { year: "ASC" }]);
  }
});

test("every delete lookup declares $order and carries a non-empty order (#45)", async () => {
  const lookups = await import("../dist/graphql/queries/delete-lookups.js");
  const entries = Object.entries(lookups).filter(([name]) => name.startsWith("LOOKUP_DELETE_"));
  assert.ok(entries.length >= 35, `got ${entries.length}`);
  for (const [name, lookup] of entries) {
    assert.match(lookup.query, /\$order: \[I\w+SortInput!\]/, name);
    assert.match(lookup.query, /order: \$order/, name);
    assert.ok(Array.isArray(lookup.order) && lookup.order.length > 0, name);
  }
});

test("unstable paging cannot hide the same ID in another year: delete without year is refused (#45)", async () => {
  fake.years = [2025, 2026];
  // 2026 holds the target; 2025 holds 60 other centres and, at index 50, a
  // live centre with the same ID 7 — the record an unordered page 2 skips.
  const older = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, year: 2025, shortCut: `A${i}`, name: `Starý ${i}` }));
  older.splice(50, 0, { id: 7, year: 2025, shortCut: "ZZ7", name: "Loňské středisko" });
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR7", name: "Letošní středisko" }, ...older];
  fake.unstableWithoutOrder = true;
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true, res.text);
  assert.match(res.text, /existuje ve více účetních letech/);
  assert.match(res.text, /2025 \(ZZ7 – Loňské středisko\)/);
  assert.equal(fake.mutations.length, 0);
});

test("every delete_* tool is annotated as destructive and non-idempotent", () => {
  const deleteTools = tools.filter((t) => t.name.startsWith("delete_"));
  assert.ok(deleteTools.length >= 36, `got ${deleteTools.length}`);
  for (const tool of deleteTools) {
    assert.equal(tool.annotations?.destructiveHint, true, tool.name);
    assert.equal(tool.annotations?.idempotentHint, false, tool.name);
    assert.equal(tool.annotations?.readOnlyHint, false, tool.name);
    assert.equal(tool.annotations?.openWorldHint, false, tool.name);
  }
});

test("non-filterable key, record in another year, >2000 records across all years → that year is named", async () => {
  // 5 years × 500 job orders = 2500 > DELETE_LOOKUP_MAX_RECORDS; each year alone is within the limit.
  fake.years = [2022, 2023, 2024, 2025, 2026];
  const rows = [];
  for (const year of [2022, 2023, 2024, 2025, 2026]) {
    for (let i = 1; i <= 500; i++) rows.push({ id: year * 1000 + i, year, shortCut: `Z${year}${i}`, name: `Zakázka ${i}` });
  }
  assert.ok(rows.length > DELETE_LOOKUP_MAX_RECORDS);
  fake.records.jobOrders = rows;
  const res = await call("delete_job_order", { id: 2025007 });
  assert.equal(res.isError, true);
  assert.match(res.text, /neexistuje v účetním roce 2026, existuje jen v roce 2025 – pro smazání zadej year: 2025/);
  assert.doesNotMatch(res.text, /ani v jiném účetním roce/);
  assert.equal(fake.mutations.length, 0);
});

test("other years too large to scan → refusal says they could not be checked, not that the key is wrong", async () => {
  fake.records.centres = [{ id: 8, year: 2026, shortCut: "STR8" }];
  fake.records.centres.push({ id: 7, year: 2025, shortCut: "STR7" });
  // Only the per-year reads of other years overflow.
  const orig = fake.query;
  fake.query = async function (query, variables) {
    const res = await orig.call(this, query, variables);
    if (variables?.where?.year?.eq !== undefined && variables.where.year.eq !== 2026 && res.centres) {
      res.centres.totalCount = DELETE_LOOKUP_MAX_RECORDS + 1;
    }
    return res;
  };
  try {
    const res = await call("delete_centre", { id: 7 });
    assert.equal(res.isError, true);
    assert.match(res.text, /neexistuje v účetním roce 2026; v letech 2024, 2025 se to nepodařilo ověřit/);
    assert.match(res.text, /zadej parametr year/);
    assert.doesNotMatch(res.text, /ani v jiném účetním roce/);
    assert.equal(fake.mutations.length, 0);
  } finally {
    fake.query = orig;
  }
});

test("failing read of another year does not turn the refusal into a generic error", async () => {
  fake.records.centres = [{ id: 8, year: 2026, shortCut: "STR8" }];
  const orig = fake.query;
  fake.query = async function (query, variables) {
    if (variables?.where?.year?.eq === 2024) throw new Error("GraphQL error");
    return orig.call(this, query, variables);
  };
  try {
    const res = await call("delete_centre", { id: 7 });
    assert.equal(res.isError, true);
    assert.match(res.text, /v roce 2024 se to nepodařilo ověřit/);
    assert.match(res.text, /Nic se nesmazalo/);
    assert.equal(fake.mutations.length, 0);
  } finally {
    fake.query = orig;
  }
});

test("server capping page size: paging advances by records returned, target still found", async () => {
  fake.takeCap = 20;
  fake.records.centres = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, year: 2026, shortCut: `S${i + 1}` }));
  const res = await call("delete_centre", { id: 117 });
  assert.ok(!res.isError, res.text);
  assert.equal(JSON.parse(res.text).deleted.shortCut, "S117");
});

test("WARNING import state → message says the delete finished with a warning", async () => {
  fake.importState = "WARNING";
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
  const res = await call("delete_centre", { id: 7 });
  assert.ok(!res.isError, res.text);
  const body = JSON.parse(res.text);
  assert.match(body.message, /^Smazáno s varováním – /);
  assert.match(body.message, /Částečně zpracováno/);
});

for (const state of ["TIMEOUT", "UNKNOWN"]) {
  test(`${state} import state → delete keeps the identification of the record (#26)`, async () => {
    fake.importState = state;
    fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
    const res = await call("delete_centre", { id: 7 });
    assert.equal(res.isError, true);
    assert.match(res.text, /NEPOSÍLEJ/);
    const body = JSON.parse(res.text.slice(res.text.indexOf("{")));
    assert.equal(body.guid, GUID);
    assert.equal(body.state, state);
    assert.equal(body.agendaGuid, AGENDA);
    assert.equal(body.deleted.shortCut, "STR1");
    assert.match(body.message, /^Mazání je ve frontě importu, ale není ověřené – /);
    assert.doesNotMatch(body.message, /^Smazáno/);
    if (state === "TIMEOUT") {
      assert.equal(body.lastState, "UNPROCESSED");
      assert.equal(body.lastStateInfo, "Čeká ve frontě");
    }
  });
}

test("ERROR import state → delete is reported as failed, never as done", async () => {
  fake.importState = "ERROR";
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.doesNotMatch(res.text, /Smazáno/);
});

// #36: a failed delete still names the record (and year) it targeted and the
// agenda it went to.
test("ERROR import state → delete names the record, year and agenda", async () => {
  fake.importState = "ERROR";
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
  const res = await call("delete_centre", { id: 7 });
  assert.equal(res.isError, true);
  assert.match(res.text, /^Chyba: Import selhal \(ERROR\)/);
  const body = JSON.parse(res.text.slice(res.text.indexOf("{")));
  assert.equal(body.guid, GUID);
  assert.equal(body.state, "ERROR");
  assert.equal(body.agendaGuid, AGENDA);
  assert.equal(body.deleted.shortCut, "STR1");
  assert.match(body.message, /^Mazání se nepovedlo – Středisko z účetního roku 2026: /);
});

test("a successful delete carries the agenda it went to", async () => {
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba" }];
  const res = await call("delete_centre", { id: 7 });
  assert.ok(!res.isError, res.text);
  const body = JSON.parse(res.text);
  assert.equal(body.agendaGuid, AGENDA);
  assert.equal(body.guid, GUID);
  assert.equal(body.state, "OK");
  assert.match(body.message, /^Smazáno – /);
});

test("delete_wage requires a positive integer id and warns it is not verified", async () => {
  const tool = tools.find((t) => t.name === "delete_wage");
  assert.equal(tool.inputSchema.properties.id.type, "integer");
  assert.match(tool.description, /neověřuje/);
  const res = await call("delete_wage", { id: 1.5 });
  assert.equal(res.isError, true);
  assert.equal(fake.mutations.length, 0);
});

// Agenda pinning (#1): the reads before the delete, the mutation and the import
// polling all go to the agenda resolved at the start of the call, even when
// switch_agenda runs concurrently in the session.
test("agenda pinning: lookup, delete and polling stay on the agenda of the call", async () => {
  fake.records.centres = [{ id: 7, year: 2026, shortCut: "STR1", name: "Výroba", isDeleted: false }];
  fake.afterQuery = () => {
    fake.agendaGuid = OTHER_AGENDA;
  };
  const res = await call("delete_centre", { id: 7 });
  assert.ok(!res.isError, res.text);
  assert.ok(fake.queries.length > 0);
  assert.ok(fake.queries.every((q) => q.agendaGuid === AGENDA), JSON.stringify(fake.queries.map((q) => q.agendaGuid)));
  assert.equal(fake.mutations.length, 1);
  assert.equal(fake.mutations[0].agendaGuid, AGENDA);
  assert.deepEqual(fake.polls, [AGENDA]);
});

test("no active agenda → refused before any read, nothing deleted", async () => {
  fake.agendaGuid = undefined;
  const res = await call("delete_issued_invoice", { id: 1 });
  assert.equal(res.isError, true);
  assert.match(res.text, /Agenda není nastavena/);
  assert.match(res.text, /Nic se nesmazalo/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

// Unknown keys (#52): a mistyped `year` used to be dropped by zod, so the guard
// fell back to the current year and deleted another record than intended.
async function callChecked(name, args) {
  const res = await callToolOrInvalid(client, name, args);
  return { ...res, text: res.content.map((c) => c.text).join("\n") };
}

test("delete_centre with a mistyped year (yaer) is refused, nothing read or deleted (#52)", async () => {
  fake.years = [2025, 2026];
  fake.records.centres = [{ id: 1, year: 2026, shortCut: "S26", name: "Středisko 2026" }];
  const res = await callChecked("delete_centre", { id: 1, yaer: 2025 });
  assert.equal(res.isError, true, res.text);
  assert.match(res.text, /Neznámé pole yaer — nic se neodeslalo/);
  assert.match(res.text, /yaer → year/);
  assert.equal(fake.queries.length, 0, "nothing may be read");
  assert.equal(fake.mutations.length, 0, "nothing may be deleted");
  assert.deepEqual(fake.records.centres.map((r) => r.id), [1]);
});

test("every delete_* tool refuses unknown keys and declares additionalProperties: false (#52)", async () => {
  const deleteTools = tools.filter((t) => t.name.startsWith("delete_"));
  assert.ok(deleteTools.length >= 31, `expected all delete tools, got ${deleteTools.length}`);
  let withYear = 0;
  for (const tool of deleteTools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    const keys = tool.inputSchema.properties.year ? ["yaer", "Year", "rok", "accountingYear"] : ["bogusKey"];
    if (tool.inputSchema.properties.year) withYear++;
    for (const key of keys) {
      fake.queries = [];
      fake.mutations = [];
      const res = await callChecked(tool.name, { ...genericArgs(tool), [key]: 2025 });
      assert.equal(res.isError, true, `${tool.name} must refuse ${key}: ${res.text}`);
      assert.match(res.text, new RegExp(`Neznámé pole ${key} — nic se neodeslalo`), tool.name);
      assert.equal(fake.queries.length, 0, `${tool.name} read with ${key}`);
      assert.equal(fake.mutations.length, 0, `${tool.name} sent a mutation with ${key}`);
    }
  }
  assert.ok(withYear >= 30, `expected 30 delete tools with year, got ${withYear}`);
});

test("delete_* with only known keys still works after the strict schema (#52)", async () => {
  fake.records.centres = [{ id: 1, year: 2026, shortCut: "S26" }];
  const res = await callChecked("delete_centre", { id: 1, year: 2026 });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.centre, { id: 1, year: 2026 });
});

test("delete_* with year: null behaves like without year: default year plus the check of other years (#54)", async () => {
  fake.years = [2025, 2026];
  fake.records.centres = [{ id: 1, year: 2026, shortCut: "S26" }];
  const res = await callChecked("delete_centre", { id: 1, year: null });
  assert.ok(!res.isError, res.text);
  assert.deepEqual(fake.mutations[0].variables.centre, { id: 1, year: 2026 });
  // Without an explicit year the other year is read too (as without year)
  assert.ok(fake.queries.some((q) => JSON.stringify(q.variables?.where ?? {}).includes("2025")), "other year not checked");
});

test("delete_* unknown-key messages are built for the tool (toolName passed, #54)", async () => {
  const res = await callChecked("delete_centre", { id: 1, bogus: 1 });
  assert.equal(res.isError, true, res.text);
  assert.match(res.text, /Neznámé pole bogus — nic se neodeslalo/);
  assert.match(res.text, /Povolená pole: id, year/);
});
