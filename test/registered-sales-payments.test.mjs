// #43 (decision 14): read-only tools for features of the production schema —
// registered sales / EET (list_registered_sales) and payments of invoices,
// liabilities and receivables (get_issued_invoice, get_received_invoice,
// get_liability, get_receivable). Real handlers from dist/ against the fake
// Money S3 (scripts/fake-money.mjs) — no network, all data synthetic.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const { dateTimeRangeFilter, pragueOffset, isValidDateOrDateTime, withSeconds } = await import(new URL("../dist/helpers/filters.js", import.meta.url));
const { setMaxOutputChars, DEFAULT_MAX_OUTPUT_CHARS } = await import(new URL("../dist/helpers/response.js", import.meta.url));

const text = (r) => r.content[0].text;
const json = (r) => JSON.parse(text(r));

let fake;
before(async () => {
  fake = await startFake();
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});
afterEach(() => setMaxOutputChars(DEFAULT_MAX_OUTPUT_CHARS));

/** The single registeredSales request of the last call. */
function salesRequest() {
  const reqs = fake.requests.filter((r) => /registeredSales\s*\(/.test(r.query));
  assert.equal(reqs.length, 1, "exactly one registeredSales query");
  return reqs[0];
}

test("list_registered_sales is a read-only tool (no write tool for EET exists)", async () => {
  const { tools } = await fake.client.listTools();
  const tool = tools.find((t) => t.name === "list_registered_sales");
  assert.ok(tool, "list_registered_sales is registered");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.destructiveHint, false);
  assert.match(tool.description, /Jen čtení/);
  // reused Zod instances turn into `$ref` — clients would not see the parameter type
  assert.doesNotMatch(JSON.stringify(tool.inputSchema), /\$ref/);
  assert.equal(tool.inputSchema.properties.registeredSalePointId.type, "integer");
  assert.equal(tool.inputSchema.properties.dateTo.type, "string");
  assert.ok(tool.inputSchema.properties.dateTo.pattern, "dateTo carries the date pattern");
  const writes = tools.filter((t) => /^(create|update|delete)_.*registered_sale/.test(t.name));
  assert.deepEqual(writes.map((t) => t.name), [], "decision 14: no EET write tools yet");
  for (const t of tools.filter((t) => /^(create|update)_issued_invoice$/.test(t.name))) {
    assert.equal(t.inputSchema.properties.payments, undefined, `${t.name} must not accept payments yet`);
    assert.equal(t.inputSchema.properties.registeredSale, undefined, `${t.name} must not accept registeredSale yet`);
  }
});

test("list_registered_sales: default order is the transaction time, newest first, then id", async () => {
  const r = await fake.call("list_registered_sales", {});
  assert.ok(!r.isError, text(r));
  const req = salesRequest();
  assert.deepEqual(req.variables.order, [{ dateTimeTransactionOccured: "DESC" }, { id: "ASC" }]);
  assert.equal(req.variables.where, undefined, "no filter without parameters");
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  const data = json(r);
  assert.equal(data.totalCount, 1);
  assert.equal(data.items.length, 1);
  assert.ok("acknowledgementCode" in data.items[0], "FIK is selected");
  assert.ok(Array.isArray(data.items[0].sendingHistory), "sending history is selected");
});

test("list_registered_sales: sortBy=id does not repeat id as a tie-breaker", async () => {
  await fake.call("list_registered_sales", { sortBy: "id", sortDirection: "ASC" });
  assert.deepEqual(salesRequest().variables.order, [{ id: "ASC" }]);
});

test("list_registered_sales: every filter maps to the schema filter input", async () => {
  const r = await fake.call("list_registered_sales", {
    id: 5,
    documentType: "SALE_SLIP",
    documentYear: 2026,
    dateFrom: "2026-01-01",
    dateTo: "2026-07-31",
    statusDocument: "REGISTERED_SALE",
    cancel: "WITHOUT_CANCEL",
    version: "VERSION2",
    registeredSalePointId: 3,
    registratingUnitId: 11,
    cashRegisterId: "POKL1",
    salesTransactionNumber: "0001/2026",
    registeredIdentificationNumber: "CZ12345678",
  });
  assert.ok(!r.isError, text(r));
  const req = salesRequest();
  assert.deepEqual(req.variables.where, {
    id: { eq: 5 },
    documentType: { eq: "SALE_SLIP" },
    documentYear: { eq: 2026 },
    // winter day → +01:00 from midnight, summer day → +02:00 up to the end of the day
    dateTimeTransactionOccured: { gte: "2026-01-01T00:00:00+01:00", lte: "2026-07-31T23:59:59.999+02:00" },
    statusDocument: { eq: "REGISTERED_SALE" },
    cancel: { eq: "WITHOUT_CANCEL" },
    version: { eq: "VERSION2" },
    registeredSalePoint: { id: { eq: 3 } },
    registratingUnitId: { eq: 11 },
    cashRegisterId: { eq: "POKL1" },
    salesTransactionNumber: { eq: "0001/2026" },
    registeredIdentificationNumber: { eq: "CZ12345678" },
  });
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
});

test("list_registered_sales: a full ISO date-time is passed through unchanged", async () => {
  const r = await fake.call("list_registered_sales", { dateFrom: "2026-03-01T08:00:00+01:00", dateTo: "2026-03-01T12:30:00Z" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(salesRequest().variables.where, {
    dateTimeTransactionOccured: { gte: "2026-03-01T08:00:00+01:00", lte: "2026-03-01T12:30:00Z" },
  });
});

test("list_registered_sales: an invalid date is refused before any request", async () => {
  for (const dateFrom of ["1.3.2026", "2026-03-01T08:00:00", "2026-3-1"]) {
    fake.requests.length = 0;
    const r = await fake.call("list_registered_sales", { dateFrom });
    assert.ok(r.isError, `${dateFrom} must be refused`);
    assert.equal(fake.requests.length, 0, `${dateFrom}: nothing sent`);
  }
});

test("list_registered_sales: a non-existent date or time is refused before any request", async () => {
  for (const value of [
    "2026-02-30",
    "2026-02-29", // 2026 is not a leap year
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-03-01T24:00:00+01:00",
    "2026-03-01T08:60:00Z",
    "2026-03-01T08:00:61Z",
    "2026-03-01T08:00+15:00",
    "2026-02-30T08:00:00+01:00",
  ]) {
    for (const param of ["dateFrom", "dateTo", "lastChangeFrom", "lastChangeTo"]) {
      fake.requests.length = 0;
      const r = await fake.call("list_registered_sales", { [param]: value });
      assert.ok(r.isError, `${param}=${value} must be refused`);
      assert.equal(fake.requests.length, 0, `${param}=${value}: nothing sent`);
    }
  }
  const r = await fake.call("list_registered_sales", { dateFrom: "2028-02-29", dateTo: "2028-02-29" });
  assert.ok(!r.isError, `leap day is valid: ${text(r)}`);
  assert.deepEqual(salesRequest().variables.where, {
    dateTimeTransactionOccured: { gte: "2028-02-29T00:00:00+01:00", lte: "2028-02-29T23:59:59.999+01:00" },
  });
});

test("list_registered_sales: a date-time without seconds gets :00 (RFC 3339 requires seconds)", async () => {
  const r = await fake.call("list_registered_sales", {
    dateFrom: "2026-03-01T08:00+01:00",
    dateTo: "2026-03-01T12:30Z",
    lastChangeFrom: "2026-12-01T06:15+01:00",
  });
  assert.ok(!r.isError, text(r));
  const req = salesRequest();
  assert.deepEqual(req.variables.where, {
    dateTimeTransactionOccured: { gte: "2026-03-01T08:00:00+01:00", lte: "2026-03-01T12:30:00Z" },
    lastChange: { gte: "2026-12-01T06:15:00+01:00" },
  });
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
});

test("isValidDateOrDateTime / withSeconds", () => {
  for (const ok of ["2026-03-01", "2028-02-29", "2026-03-01T08:00Z", "2026-03-01T23:59:59.999+02:00", "2026-03-01T00:00:00-14:00"]) {
    assert.equal(isValidDateOrDateTime(ok), true, ok);
  }
  for (const bad of ["2026-02-30", "2026-02-29", "2026-03-01T08:00:00", "1.3.2026", "2026-03-01T24:00Z", "2026-03-01T08:00+14:30"]) {
    assert.equal(isValidDateOrDateTime(bad), false, bad);
  }
  assert.equal(withSeconds("2026-03-01T08:00+01:00"), "2026-03-01T08:00:00+01:00");
  assert.equal(withSeconds("2026-03-01T08:00Z"), "2026-03-01T08:00:00Z");
  assert.equal(withSeconds("2026-03-01T08:00:05+01:00"), "2026-03-01T08:00:05+01:00");
  assert.equal(withSeconds("2026-03-01"), "2026-03-01");
  assert.throws(() => pragueOffset("2026-02-30"), /Neplatné datum/);
});

test("list_registered_sales: lastChange (incremental reads) and authorizing taxpayer filters", async () => {
  const r = await fake.call("list_registered_sales", {
    lastChangeFrom: "2026-12-01T06:00:00+01:00",
    lastChangeTo: "2026-12-10",
    registeredNumberAuthTaxPayer: "CZ87654321",
    sortBy: "lastChange",
    sortDirection: "ASC",
  });
  assert.ok(!r.isError, text(r));
  const req = salesRequest();
  assert.deepEqual(req.variables.where, {
    registeredNumberAuthTaxPayer: { eq: "CZ87654321" },
    lastChange: { gte: "2026-12-01T06:00:00+01:00", lte: "2026-12-10T23:59:59.999+01:00" },
  });
  assert.deepEqual(req.variables.order, [{ lastChange: "ASC" }, { id: "ASC" }]);
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
});

test("list_registered_sales: sortBy covers DIČ, authorizing taxpayer and version", async () => {
  const { tools } = await fake.client.listTools();
  const sortValues = tools.find((t) => t.name === "list_registered_sales").inputSchema.properties.sortBy.enum;
  for (const sortBy of ["registeredIdentificationNumber", "registeredNumberAuthTaxPayer", "version"]) {
    assert.ok(sortValues.includes(sortBy), `sortBy ${sortBy} offered`);
    fake.requests.length = 0;
    const r = await fake.call("list_registered_sales", { sortBy });
    assert.ok(!r.isError, text(r));
    const req = salesRequest();
    assert.deepEqual(req.variables.order, [{ [sortBy]: "DESC" }, { id: "ASC" }]);
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  }
});

test("dateTimeRangeFilter: Czech day boundaries incl. the DST switch days", () => {
  assert.equal(dateTimeRangeFilter(), undefined);
  assert.deepEqual(dateTimeRangeFilter("2026-01-15"), { gte: "2026-01-15T00:00:00+01:00" });
  assert.deepEqual(dateTimeRangeFilter(undefined, "2026-01-15"), { lte: "2026-01-15T23:59:59.999+01:00" });
  // 2026-03-29: summer time starts at 02:00 → the day begins in +01:00 and ends in +02:00
  assert.deepEqual(dateTimeRangeFilter("2026-03-29", "2026-03-29"), {
    gte: "2026-03-29T00:00:00+01:00",
    lte: "2026-03-29T23:59:59.999+02:00",
  });
  // 2026-10-25: summer time ends at 03:00 → the day begins in +02:00 and ends in +01:00
  assert.deepEqual(dateTimeRangeFilter("2026-10-25", "2026-10-25"), {
    gte: "2026-10-25T00:00:00+02:00",
    lte: "2026-10-25T23:59:59.999+01:00",
  });
  assert.equal(pragueOffset("2026-07-01"), "+02:00");
  assert.throws(() => pragueOffset("2026-13-45"), /Neplatné datum/);
});

test("list_registered_sales: big pages respect the output limit (#27)", async () => {
  setMaxOutputChars(10_000);
  const items = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, acknowledgementCode: "f".repeat(400) }));
  fake.respond = (req) =>
    /registeredSales\s*\(/.test(req.query)
      ? Response.json({ data: { registeredSales: { items, totalCount: 120 } } })
      : undefined;
  const r = await fake.call("list_registered_sales", { pageSize: 50 });
  assert.ok(!r.isError, text(r));
  assert.ok(text(r).length <= 10_000);
  const data = json(r);
  assert.equal(data.truncated, true);
  assert.equal(data.totalCount, 120);
  assert.deepEqual(data.nextPage, { page: 2, pageSize: data.returnedCount });
});

const PAYMENT_DETAIL_TOOLS = [
  ["get_issued_invoice", "issuedInvoices"],
  ["get_received_invoice", "receivedInvoices"],
  ["get_liability", "liabilities"],
  ["get_receivable", "receivables"],
];

for (const [tool, root] of PAYMENT_DETAIL_TOOLS) {
  test(`${tool} selects the payments in detail (shared selection)`, async () => {
    const r = await fake.call(tool, { id: 7 });
    assert.ok(!r.isError, text(r));
    const req = fake.requests.find((x) => new RegExp(`${root}\\s*\\(`).test(x.query));
    assert.ok(req, `${root} query sent`);
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
    const payment = json(r).payments[0];
    for (const field of [
      "paymentDocumentId",
      "paymentDocumentType",
      "paymentDocumentYear",
      "paymentMovement",
      "paymentMethod",
      "paymentDocumentAmount",
      "paymentDocumentAmountHc",
      "paidDocumentAmount",
      "paidDocumentExchangeRate",
      "paidDocumentExchangeRateAmount",
      "paymentDocumentExchangeRate",
      "paymentDocumentExchangeRateAmount",
      "revaluation",
      "rateDifferenceType",
      "rateDifferenceInternalDocumentId",
      "note",
    ]) {
      assert.ok(field in payment, `${tool}: payments.${field} selected`);
    }
    assert.ok("code" in payment.paidDocumentCurrency && "code" in payment.paymentDocumentCurrency);
    assert.ok("code" in payment.nonMonetaryPayment);
  });
}

test("get_issued_invoice: many payments are cut to the output limit (#27)", async () => {
  setMaxOutputChars(5_000);
  const payments = Array.from({ length: 200 }, (_, i) => ({ paymentDocumentId: i + 1, note: "p".repeat(100) }));
  fake.respond = (req) =>
    /issuedInvoices\s*\(/.test(req.query)
      ? Response.json({ data: { issuedInvoices: { items: [{ id: 7, payments }] } } })
      : undefined;
  const r = await fake.call("get_issued_invoice", { id: 7 });
  assert.ok(!r.isError, text(r));
  assert.ok(text(r).length <= 5_000, `output ${text(r).length} over limit`);
  const data = json(r);
  assert.ok(data.payments.length > 0 && data.payments.length < 200);
  assert.equal(data.outputTruncated.fields.payments.returnedCount, data.payments.length);
});
