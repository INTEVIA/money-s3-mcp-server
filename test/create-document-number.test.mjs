// Issue #64 (decision 19): a create_* with `documentNumber` — typically a copy
// of a get_* record — first reads whether a document with that number exists in
// the target accounting year. The number is the matching key of the XML import,
// so such a create could overwrite the original or found a duplicate: it is
// refused, nothing is sent. The real tool handlers from dist/ run against the
// fake Money S3 (scripts/fake-money.mjs) through the real MCP SDK; every
// request is validated against docs/schema.graphql. All data is synthetic,
// nothing talks to a real Money S3. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { callsFor, validateRequest } from "../scripts/contract-lib.mjs";
import { registerOrderTools } from "../dist/tools/orders.js";
import { CALL_CANCELLED_MESSAGE } from "../dist/helpers/cancellation.js";
import { pinAgendaPerToolCall, CREATE_NUMBER_NOTE } from "../dist/helpers/tool.js";
import { MUTATION_DEFINITION_DEFAULTS, toolNameToMutationField } from "../dist/helpers/definition-xml-transfer.js";

let fake;
let tools;

before(async () => {
  fake = await startFake();
  tools = (await fake.client.listTools()).tools;
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const isMutation = (req) => /^\s*mutation/.test(req.query);
const isCheck = (req) => /CreateNumberCheck_/.test(req.query);
const checks = () => fake.requests.filter(isCheck);
const mutations = () => fake.requests.filter(isMutation);

/** Every create_* with a documentNumber parameter → its collection root and the year source. */
const EXPECTED = {
  create_issued_invoice: "issuedInvoices",
  create_received_invoice: "receivedInvoices",
  create_cash_voucher: "cashVouchers",
  create_bank_statement: "bankStatements",
  create_internal_document: "internalDocuments",
  create_liability: "liabilities",
  create_receivable: "receivables",
  create_received_order: "receivedOrders",
  create_issued_order: "issuedOrders",
  create_received_offer: "receivedOffers",
  create_issued_offer: "issuedOffers",
  create_received_inquiry: "receivedInquiries",
  create_issued_inquiry: "issuedInquiries",
  create_received_slip: "receivedSlips",
  create_issued_slip: "issuedSlips",
  create_sale_slip: "saleSlips",
  create_transfer_note: "transferNotes",
  create_received_delivery_note: "receivedDeliveryNotes",
  create_issued_delivery_note: "issuedDeliveryNotes",
};

const DATE_FIELDS = ["dateOfIssue", "dateOfAccountingEvent", "dateOfTaxing", "dateOfStockMovement"];

const YEARS = [
  { id: "001", year: 2025, dateFrom: "2025-01-01T00:00:00", dateTo: "2025-12-31T00:00:00" },
  { id: "002", year: 2026, dateFrom: "2026-01-01T00:00:00", dateTo: "2026-12-31T00:00:00" },
];

/**
 * Answer the years query with `years` and every document-number check with
 * `matches(req)` (a list of records, default none); the rest falls back to the
 * default fake.
 */
function answer({ matches = () => [], years = YEARS } = {}) {
  fake.respond = (req) => {
    if (/ListYears/.test(req.query)) return Response.json({ data: { years } });
    if (isCheck(req)) {
      const root = /CreateNumberCheck_(\w+)/.exec(req.query)[1];
      const items = matches(req);
      return defaultResponse(req.query, req.variables, { [root]: { totalCount: items.length, items } });
    }
    return undefined;
  };
}

/** The full generated arguments of a tool (as the contract check sends them), with `documentNumber`. */
function fullArgs(name, extra = {}) {
  const tool = tools.find((t) => t.name === name);
  const args = { ...callsFor(tool).find((c) => c.label === "full").args, documentNumber: "D2026-001", ...extra };
  for (const [key, value] of Object.entries(extra)) if (value === undefined) delete args[key];
  return args;
}

function assertValid() {
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

test("#64 every create_* with a documentNumber parameter is covered and says so in its description", () => {
  const withNumber = tools
    .filter((t) => t.name.startsWith("create_") && t.inputSchema.properties?.documentNumber !== undefined)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(withNumber, Object.keys(EXPECTED).sort());
  for (const t of tools.filter((t) => t.name.startsWith("create_"))) {
    const has = t.inputSchema.properties?.documentNumber !== undefined;
    assert.equal(t.description.includes(CREATE_NUMBER_NOTE.trim()), has, t.name);
  }
});

test("#64 every create_*: the number exists in the target year → refused, nothing is sent", async () => {
  for (const [name, root] of Object.entries(EXPECTED)) {
    fake.requests.length = 0;
    answer({ matches: () => [{ id: 42, year: 2026, documentNumber: "D2026-001", isDeleted: false }] });
    const r = await fake.call(name, fullArgs(name));
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.match(text(r), /s číslem "D2026-001" v roce 2026 už existuje \(id 42\)/, name);
    assert.match(text(r), /nic se do Money neodeslalo/, name);
    assert.match(text(r), /Číslo vynech \(Money přidělí nové z číselné řady\), nebo zadej jiné/, name);
    assert.deepEqual(mutations(), [], `${name}: mutation sent`);
    const [check] = checks();
    assert.ok(check, `${name}: no check`);
    assert.match(check.query, new RegExp(`\\b${root}\\(`), name);
    assert.deepEqual(check.variables.where, { documentNumber: { eq: "D2026-001" }, year: { eq: 2026 } }, name);
    assertValid();
  }
});

test("#64 every create_*: a free number → the check runs first, then the create is sent with the number", async () => {
  for (const name of Object.keys(EXPECTED)) {
    fake.requests.length = 0;
    answer();
    const r = await fake.call(name, fullArgs(name));
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.equal(mutations().length, 1, name);
    const checkAt = fake.requests.findIndex(isCheck);
    const mutationAt = fake.requests.findIndex(isMutation);
    assert.ok(checkAt >= 0 && checkAt < mutationAt, `${name}: check not before the mutation`);
    const input = Object.values(mutations()[0].variables).find((v) => v && typeof v === "object" && "documentNumber" in v);
    assert.equal(input?.documentNumber, "D2026-001", name);
    assertValid();
  }
});

test("#64 without documentNumber nothing is read — Money assigns the number from the series", async () => {
  for (const name of Object.keys(EXPECTED)) {
    fake.requests.length = 0;
    answer({ matches: () => [{ id: 42, year: 2026 }] });
    const r = await fake.call(name, fullArgs(name, { documentNumber: undefined }));
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.deepEqual(checks(), [], name);
    assert.equal(mutations().length, 1, name);
  }
});

test("#64 target year: the year parameter wins over the dates", async () => {
  answer();
  const r = await fake.call("create_internal_document", fullArgs("create_internal_document", { year: 2025, dateOfAccountingEvent: "2026-03-01" }));
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2025]);
});

test("#64 target year: the accounting year of the date (period from list_years, also a fiscal year)", async () => {
  const fiscal = [
    { id: "001", year: 2025, dateFrom: "2024-07-01T00:00:00", dateTo: "2025-06-30T00:00:00" },
    { id: "002", year: 2026, dateFrom: "2025-07-01T00:00:00", dateTo: "2026-06-30T00:00:00" },
  ];
  answer({ years: fiscal });
  const r = await fake.call("create_received_order", fullArgs("create_received_order", { dateOfIssue: "2025-09-01" }));
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2026]);
});

test("#64 target year: a date outside every period counts by its calendar year", async () => {
  answer();
  const r = await fake.call("create_received_order", fullArgs("create_received_order", { dateOfIssue: "2031-02-01" }));
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2031]);
});

test("#64 target year: dates of different years → every year is checked, a match in any refuses", async () => {
  answer({ matches: (req) => (req.variables.where.year.eq === 2025 ? [{ id: 7, year: 2025, isDeleted: false }] : []) });
  const r = await fake.call(
    "create_issued_slip",
    fullArgs("create_issued_slip", { dateOfIssue: "2026-01-02", dateOfStockMovement: "2025-12-31" }),
  );
  assert.ok(r.isError, text(r));
  assert.match(text(r), /v roce 2025 už existuje \(id 7\)/);
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq).sort(), [2025, 2026]);
  assert.deepEqual(mutations(), []);
});

test("#64 target year: without year and dates → the agenda's current accounting year", async () => {
  answer();
  const args = fullArgs("create_cash_voucher");
  for (const field of DATE_FIELDS) delete args[field];
  const r = await fake.call("create_cash_voucher", args);
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2026]);
});

test("#64 target year: an invoice's date of taxable supply counts too", async () => {
  answer();
  const r = await fake.call(
    "create_issued_invoice",
    fullArgs("create_issued_invoice", { dateOfIssue: "2026-01-05", dateOfTaxing: "2025-12-31", dateOfMaturity: "2026-01-19" }),
  );
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq).sort(), [2025, 2026]);
});

test("#64 a deleted document with the number does not count", async () => {
  answer({ matches: () => [{ id: 42, year: 2026, documentNumber: "D2026-001", isDeleted: true }] });
  const r = await fake.call("create_issued_invoice", fullArgs("create_issued_invoice"));
  assert.ok(!r.isError, text(r));
  assert.equal(mutations().length, 1);
});

test("#64 the check cannot be completed → refused, nothing is sent", async () => {
  fake.respond = (req) => {
    if (/ListYears/.test(req.query)) return Response.json({ data: { years: YEARS } });
    if (isCheck(req)) return Response.json({ errors: [{ message: "Server je dočasně nedostupný" }] });
    return undefined;
  };
  const r = await fake.call("create_received_order", fullArgs("create_received_order"));
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Nepodařilo se ověřit, zda doklad \(přijatá objednávka\) s číslem "D2026-001" v roce 2026 už neexistuje/);
  assert.match(text(r), /Nic se do Money neodeslalo/);
  assert.deepEqual(mutations(), []);
});

test("#64 an agenda without years and a document without dates → refused (the year is unknown)", async () => {
  answer({ years: [] });
  const args = fullArgs("create_internal_document", { year: undefined });
  for (const field of DATE_FIELDS) delete args[field];
  const r = await fake.call("create_internal_document", args);
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Nepodařilo se zjistit aktuální účetní rok agendy/);
  assert.deepEqual(checks(), []);
  assert.deepEqual(mutations(), []);
});

test("#64 a cancelled call stays a cancellation: nothing is read further, nothing is sent", async () => {
  const registered = new Map();
  const server = { registerTool: (name, _config, cb) => (registered.set(name, cb), { name }) };
  pinAgendaPerToolCall(server, fake.m3);
  registerOrderTools(server, fake.m3);
  const extra = (signal) => ({ signal, requestId: 1, sendNotification: async () => {}, sendRequest: async () => {} });

  answer();
  const r = await registered.get("create_received_order")(fullArgs("create_received_order"), extra(AbortSignal.abort()));
  assert.ok(r.isError);
  assert.equal(text(r), `Chyba: ${CALL_CANCELLED_MESSAGE}`);
  assert.deepEqual(checks(), []);
  assert.deepEqual(mutations(), []);

  // cancelled while the check is in flight
  fake.requests.length = 0;
  const controller = new AbortController();
  fake.respond = (req) => {
    if (/ListYears/.test(req.query)) return Response.json({ data: { years: YEARS } });
    if (isCheck(req)) {
      controller.abort("agent zrušil volání");
      const root = /CreateNumberCheck_(\w+)/.exec(req.query)[1];
      return defaultResponse(req.query, req.variables, { [root]: { totalCount: 0, items: [] } });
    }
    return undefined;
  };
  const r2 = await registered.get("create_received_order")(fullArgs("create_received_order"), extra(controller.signal));
  assert.ok(r2.isError);
  assert.equal(text(r2), `Chyba: ${CALL_CANCELLED_MESSAGE}`);
  assert.deepEqual(mutations(), []);
});

// Issue #70 / #73: the number is checked in the target year (`year`, else the
// year of the dates, else the agenda's current accounting year — the latest
// from list_years) and the create always writes into exactly that year in
// definitionXMLTransfer.year: without it Money writes into the current year,
// where the number may never have been checked.

/** The input record of a sent create (the variable carrying documentNumber). */
const sentRecord = (req) => Object.values(req.variables).find((v) => v && typeof v === "object" && "documentNumber" in v);

/** fullArgs() without the generated definitionShortcut (the schema default is expected). */
function plainArgs(name, extra = {}) {
  const args = fullArgs(name, extra);
  delete args.definitionShortcut;
  return args;
}

/** Arguments without `year` and without every optional date; undefined when the tool requires a date. */
function undatedArgs(name, extra = {}) {
  const tool = tools.find((t) => t.name === name);
  const required = tool.inputSchema.required ?? [];
  if (DATE_FIELDS.some((f) => required.includes(f))) return undefined;
  const args = plainArgs(name, extra);
  delete args.year;
  for (const field of DATE_FIELDS) delete args[field];
  return args;
}

// list_years 2026 + 2027: the current accounting year (2027) is not the year of today's date.
const NEXT_YEARS = [
  { id: "002", year: 2026, dateFrom: "2026-01-01T00:00:00", dateTo: "2026-12-31T00:00:00" },
  { id: "003", year: 2027, dateFrom: "2027-01-01T00:00:00", dateTo: "2027-12-31T00:00:00" },
];

test("#70 every create_* with documentNumber, no year, no date: the year checked is the year written", async () => {
  let undated = 0;
  for (const name of Object.keys(EXPECTED)) {
    const args = undatedArgs(name);
    fake.requests.length = 0;
    answer({ years: NEXT_YEARS });
    if (args === undefined) {
      // A required date names the year: checked and written in its year (#73).
      const r = await fake.call(name, plainArgs(name));
      assert.ok(!r.isError, `${name}: ${text(r)}`);
      const [checked] = checks().map((c) => c.variables.where.year.eq);
      assert.equal(mutations()[0].variables.definitionXMLTransfer?.year, checked, name);
      continue;
    }
    undated += 1;
    const r = await fake.call(name, args);
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2027], name);
    const [mutation] = mutations();
    assert.ok(mutation, `${name}: nothing sent`);
    assert.match(mutation.query, /definitionXMLTransfer: \$definitionXMLTransfer/, name);
    assert.deepEqual(
      mutation.variables.definitionXMLTransfer,
      { shortCut: MUTATION_DEFINITION_DEFAULTS[toolNameToMutationField(name)], year: 2027 },
      name,
    );
    assert.equal(sentRecord(mutation)?.documentNumber, "D2026-001", name);
    assertValid();
  }
  // cash vouchers, bank statements, internal documents, liabilities, receivables at least
  assert.ok(undated >= 5, `only ${undated} tools without a required date`);
});

test("#70 create_cash_voucher without a date: PD001 exists in the current year 2027 → refused, nothing is sent", async () => {
  answer({ years: NEXT_YEARS, matches: (req) => (req.variables.where.year.eq === 2027 ? [{ id: 9, year: 2027, isDeleted: false }] : []) });
  const r = await fake.call("create_cash_voucher", { documentNumber: "PD001", isExpense: false });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /s číslem "PD001" v roce 2027 už existuje \(id 9\)/);
  assert.deepEqual(mutations(), []);
});

test("#70 a requested definitionShortcut keeps the year checked", async () => {
  answer({ years: NEXT_YEARS });
  const r = await fake.call("create_cash_voucher", { documentNumber: "PD001", isExpense: false, definitionShortcut: "MOJE_PD" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(mutations()[0].variables.definitionXMLTransfer, { shortCut: "MOJE_PD", year: 2027 });
  assertValid();
});

test("#70/#73 with year: checked and written in that year (in the record and in the definition)", async () => {
  for (const name of Object.keys(EXPECTED)) {
    const tool = tools.find((t) => t.name === name);
    if (tool.inputSchema.properties?.year === undefined) continue;
    fake.requests.length = 0;
    answer({ years: NEXT_YEARS });
    const r = await fake.call(name, plainArgs(name, { year: 2026 }));
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2026], name);
    const [mutation] = mutations();
    assert.equal(sentRecord(mutation)?.year, 2026, name);
    assert.equal(mutation.variables.definitionXMLTransfer?.year, 2026, name);
  }
});

// Issue #73 (verified 2026-12-15, agenda 019): without definitionXMLTransfer.year
// Money writes every new document into the agenda's current year, whatever its
// dates — a FV dated 2025-12-16 landed in 2026 and overwrote the 2026 FV with
// the same number, while the check had looked in 2025. The year of the dates
// is therefore always written.
test("#73 with a date: checked and written in the date's year (not the current year)", async () => {
  answer({ years: NEXT_YEARS });
  const args = undatedArgs("create_cash_voucher", { dateOfIssue: "2026-05-04" });
  const r = await fake.call("create_cash_voucher", { ...args, dateOfIssue: "2026-05-04" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2026]);
  assert.equal(mutations()[0].variables.definitionXMLTransfer.year, 2026);
});

test("#73 dates in two years: both checked, written in the year of the date of issue", async () => {
  answer({ years: NEXT_YEARS });
  const r = await fake.call("create_issued_invoice", {
    ...plainArgs("create_issued_invoice"),
    dateOfIssue: "2026-12-31",
    dateOfTaxing: "2027-01-02",
  });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq).sort(), [2026, 2027]);
  assert.equal(mutations()[0].variables.definitionXMLTransfer.year, 2026);
});

test("#73 without documentNumber: nothing is checked, the date's year is still written", async () => {
  answer({ years: NEXT_YEARS });
  const r = await fake.call("create_cash_voucher", { isExpense: false, dateOfIssue: "2026-03-01" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks(), []);
  assert.equal(mutations()[0].variables.definitionXMLTransfer.year, 2026);
});

test("#73 without documentNumber and dates: written in the current accounting year", async () => {
  answer({ years: NEXT_YEARS });
  const r = await fake.call("create_cash_voucher", { isExpense: false });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks(), []);
  assert.equal(mutations()[0].variables.definitionXMLTransfer.year, 2027);
});

// Issue #68: create_stock_taking_document has no documentNumber, but its required
// stockTakingId + stockTakingDocumentId are the matching key of the XML import
// (update_stock_taking_document finds the record by them). A get_stock_taking_document
// copy sent to create is checked in its own year (the copy's `year` is the tool's
// `year` parameter since #69), otherwise in the agenda's current accounting year;
// the checked year is sent as definitionXMLTransfer.year.

const STOCK_TAKING_COPY = { id: 7, year: 2026, stockTakingId: 3, stockTakingDocumentId: 12, description: "Inventura skladu", note: "Kopie" };

test("#68 create_stock_taking_document: a copy whose key exists in the current year → refused, nothing is sent", async () => {
  answer({ matches: () => [{ id: 7, year: 2026, stockTakingId: 3, stockTakingDocumentId: 12 }] });
  const r = await fake.call("create_stock_taking_document", STOCK_TAKING_COPY);
  assert.ok(r.isError, text(r));
  // #69 (review !65): a message of its own for a key that is no document number
  assert.match(text(r), /^Chyba: Inventurní doklad 12 v inventuře 3 v roce 2026 už existuje \(id 7\)/);
  assert.match(text(r), /nic se do Money neodeslalo/);
  assert.match(text(r), /update_stock_taking_document, nebo zvol jiné číslo inventurního dokladu \(stockTakingDocumentId\)/);
  assert.deepEqual(mutations(), []);
  const [check] = checks();
  assert.match(check.query, /CreateNumberCheck_stockTakingDocuments/);
  assert.deepEqual(check.variables.where, { stockTakingId: { eq: 3 }, stockTakingDocumentId: { eq: 12 }, year: { eq: 2026 } });
  assertValid();
});

test("#68 create_stock_taking_document: a free key → checked in the current year, then sent", async () => {
  answer();
  const r = await fake.call("create_stock_taking_document", { stockTakingId: 3, stockTakingDocumentId: 13, note: "Nový" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2026]);
  const sent = mutations();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].variables.stockTakingDocument.stockTakingDocumentId, 13);
  // #69: written into the year that was checked
  assert.deepEqual(sent[0].variables.definitionXMLTransfer, { shortCut: "_INVD", year: 2026 });
  // the check comes before the write
  assert.ok(fake.requests.indexOf(checks()[0]) < fake.requests.indexOf(sent[0]));
  assertValid();
});

test("#68 create_stock_taking_document: the check cannot be completed → refused, nothing is sent", async () => {
  fake.respond = (req) => {
    if (/ListYears/.test(req.query)) return Response.json({ data: { years: YEARS } });
    if (isCheck(req)) return Response.json({ errors: [{ message: "Server je dočasně nedostupný" }] });
    return undefined;
  };
  const r = await fake.call("create_stock_taking_document", STOCK_TAKING_COPY);
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Nepodařilo se ověřit, zda inventurní doklad 12 v inventuře 3 v roce 2026 už neexistuje/);
  // #69 (review !65): a failed read only says to retry, never to change the key
  assert.match(text(r), /Nic se do Money neodeslalo\. Zkus to znovu\.$/);
  assert.doesNotMatch(text(r), /stockTakingDocumentId/);
  assert.deepEqual(mutations(), []);
});

test("#69 create_stock_taking_document: year → checked and written in that year, list_years is not read", async () => {
  answer();
  const r = await fake.call("create_stock_taking_document", { stockTakingId: 3, stockTakingDocumentId: 13, year: 2025 });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2025]);
  assert.equal(fake.requests.some((req) => /ListYears/.test(req.query)), false);
  assert.deepEqual(mutations()[0].variables.definitionXMLTransfer, { shortCut: "_INVD", year: 2025 });
  assertValid();
});

test("#68 create_stock_taking_document: an agenda without years → refused (the year is unknown)", async () => {
  answer({ years: [] });
  const withoutYear = { ...STOCK_TAKING_COPY };
  delete withoutYear.year;
  const r = await fake.call("create_stock_taking_document", withoutYear);
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Nepodařilo se zjistit aktuální účetní rok agendy/);
  assert.match(text(r), /inventurní doklad 12 v inventuře 3/);
  assert.match(text(r), /Zadej parametr year\./);
  assert.deepEqual(checks(), []);
  assert.deepEqual(mutations(), []);
});

test("#68 create_stock_taking_document: the description says the key is checked", () => {
  const tool = tools.find((t) => t.name === "create_stock_taking_document");
  assert.match(tool.description, /Před zápisem se ověří/);
});

// Issue #71: a given documentNumber must not be blank or padded with white space.
test("#71 every create_*: an empty / white-space documentNumber → refused with advice, nothing is read or sent", async () => {
  for (const name of Object.keys(EXPECTED)) {
    for (const blank of ["", "  "]) {
      fake.requests.length = 0;
      answer();
      const r = await fake.call(name, fullArgs(name, { documentNumber: blank }));
      assert.ok(r.isError, `${name}: ${text(r)}`);
      assert.match(text(r), /^Chyba: Parametr documentNumber je prázdný — nic se do Money neodeslalo\. Číslo vynech \(Money přidělí nové z číselné řady\)/, name);
      assert.deepEqual(fake.requests, [], `${name}: something was read or sent`);
    }
  }
});

test("#71 every create_*: a documentNumber with white space at the edges → refused, nothing is read or sent", async () => {
  for (const name of Object.keys(EXPECTED)) {
    for (const padded of [" D2026-001", "D2026-001 "]) {
      fake.requests.length = 0;
      answer({ matches: () => [{ id: 42, year: 2026, documentNumber: "D2026-001", isDeleted: false }] });
      const r = await fake.call(name, fullArgs(name, { documentNumber: padded }));
      assert.ok(r.isError, `${name}: ${text(r)}`);
      assert.match(text(r), /^Chyba: Parametr documentNumber \(".*"\) má na začátku nebo na konci mezeru — nic se do Money neodeslalo\./, name);
      assert.match(text(r), /bez okrajových mezer \("D2026-001"\)/, name);
      assert.deepEqual(fake.requests, [], `${name}: something was read or sent`);
    }
  }
});

test("#71 create_stock_taking_document: the numeric key needs no text validation (still checked and sent)", async () => {
  answer();
  const r = await fake.call("create_stock_taking_document", { stockTakingId: 3, stockTakingDocumentId: 12, year: 2025 });
  assert.ok(!r.isError, text(r));
  assert.equal(mutations().length, 1);
});
