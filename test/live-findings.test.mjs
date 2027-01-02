// Issue #78: what the live run of every tool against the real Money S3 API
// (TEST agenda, 2026-12-17, test/recordings/) showed, and how the tools handle it.
//  - An import whose definition filter does not tick the entity ends WARNING
//    and isSuccess, but writes nothing ("[99999] Nebyl proveden import žádného
//    záznamu", in <Control><NoEntity>) → an error, never "success".
//  - An import that ends ERROR can still write the codebook record
//    (incomplete) → the create says so after re-checking its key.
//  - Soft-deleted documents come back in list_* (and totalCount); the filter
//    has no isDeleted → the page drops them unless includeDeleted.
//  - One record Money cannot serialize fails the whole read ("Unexpected
//    Execution Error" at items[N]) → the rest of the page is returned.
// The real handlers from dist/ run against the fake Money S3. All data is synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, IMPORT_GUID, defaultResponse } from "../scripts/fake-money.mjs";

const { parseImportReport, nothingImported, reportMessages } = await import(new URL("../dist/helpers/import-report.js", import.meta.url));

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

const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const mutations = () => fake.requests.filter((r) => /^\s*mutation/.test(r.query));

// The report Money really returned (create_vat_accounting_tr, TEST agenda).
const NO_ENTITY_REPORT =
  '<?xml version="1.0" encoding="UTF-8"?>\r\n<MoneyReport Nationality="CZ"><Status>WarningError</Status><Control><NoEntity>' +
  "<Status>WarningError</Status><ErrorInfo><ErrorTypeCoded>CorrelationError</ErrorTypeCoded><ErrorCode>99999</ErrorCode>" +
  "<ErrorDescription>Nebyl proveden import žádného záznamu. Vstupní soubor je buď prázdný nebo obsahuje entity, které nejsou " +
  "zaškrtnuty na kartě definice importu ve filtru.</ErrorDescription></ErrorInfo></NoEntity></Control></MoneyReport>\r\n";

const ERROR_REPORT =
  "<MoneyReport><Status>FatalError</Status><SeznamUcOsn><UcOsn><Status>FatalError</Status>" +
  '<Action IdentifyResult="NoValue" ImportMode="Add">Add</Action><Reference><ID keyName="Ucet">549900</ID></Reference>' +
  "<ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorCode>-37612</ErrorCode><ErrorDescription>Není zadaný druh účtu" +
  "</ErrorDescription></ErrorInfo></UcOsn></SeznamUcOsn></MoneyReport>";

/** Imports finish with `state`, the report is `xml`; `query` answers the reads. */
function importEnds(state, xml, query = () => undefined) {
  fake.respond = (req) => {
    if (/query\s+ImportReport\b/.test(req.query)) return Response.json({ data: { importStatus: { ReportXmlString: xml } } });
    if (/query\s+ImportStatus\b/.test(req.query)) return Response.json({ data: { importStatus: { guid: IMPORT_GUID, state, stateInfo: `Import dat (${state})` } } });
    return query(req);
  };
}

test("the <Control> block of a report is read: nothing imported, message kept", () => {
  const report = parseImportReport(NO_ENTITY_REPORT);
  assert.equal(report.records.length, 0);
  assert.equal(nothingImported(report), true);
  assert.match(reportMessages(report)[0], /^\[99999\] Nebyl proveden import žádného záznamu/);
  assert.equal(nothingImported(parseImportReport(ERROR_REPORT)), false);
});

test("WARNING with nothing imported → an error naming the definition, never success", async () => {
  importEnds("WARNING", NO_ENTITY_REPORT);
  const r = await fake.call("create_vat_accounting_tr", { shortCut: "ZDPH", description: "X", year: 2026 });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /NIC NEZAPSALO/);
  assert.match(text(r), /_ZAUCDPH/);
  assert.match(text(r), /\[99999\]/);
  assert.doesNotMatch(text(r), /"success": true/);
});

test("create ending ERROR whose record Money stored anyway → POZOR, do not repeat", async () => {
  let checks = 0;
  importEnds("ERROR", ERROR_REPORT, (req) => {
    if (/query\s+CreateKeyCheck_accountCharts\b/.test(req.query)) {
      checks += 1;
      const items = checks === 1 ? [] : [{ id: 77, year: 2026, account: "549900" }];
      return defaultResponse(req.query, req.variables, { accountCharts: { totalCount: items.length, items } });
    }
    return undefined;
  });
  const r = await fake.call("create_account_chart", { account: "549900", type: "PROFIT_LOSS", year: 2026 });
  assert.ok(r.isError);
  assert.match(text(r), /^POZOR: Money S3 import označilo jako chybný, ale záznam PŘESTO ZALOŽILO/);
  assert.match(text(r), /Účet s číslem "549900" v roce 2026/);
  assert.match(text(r), /Import selhal \(ERROR\)/);
  assert.equal(checks, 2);
  assert.equal(mutations().length, 1);
});

test("create ending ERROR that stored nothing → the plain import error", async () => {
  importEnds("ERROR", ERROR_REPORT, (req) =>
    /CreateKeyCheck_/.test(req.query) ? defaultResponse(req.query, req.variables, { accountCharts: { totalCount: 0, items: [] } }) : undefined,
  );
  const r = await fake.call("create_account_chart", { account: "549900", type: "PROFIT_LOSS", year: 2026 });
  assert.ok(r.isError);
  assert.doesNotMatch(text(r), /PŘESTO/);
});

test("create_account_chart requires the account type Money needs", async () => {
  const r = await fake.call("create_account_chart", { account: "549900", year: 2026 });
  assert.ok(r.isError);
  assert.match(text(r), /type/);
  assert.equal(fake.requests.length, 0);
});

test("account assignments send their accounts / VAT references", async () => {
  await fake.call("create_account_assignment_acc", {
    shortCut: "P1", type: "INVOICES_ISSUED", accountDebits: "311000", accountCredits: "604000", vatAccountingShortCut: "DPH", vatClassificationShortCut: "19Ř01,02", year: 2026,
  });
  const [m] = mutations();
  assert.deepEqual(m.variables.accountAssignmentAcc, {
    shortCut: "P1", type: "INVOICES_ISSUED", accountDebits: { account: "311000" }, accountCredits: { account: "604000" },
    vatAccounting: { shortCut: "DPH" }, vatClassification: { shortCut: "19Ř01,02" }, year: 2026,
  });
});

for (const [tool, root] of [
  ["list_issued_invoices", "issuedInvoices"], ["list_received_invoices", "receivedInvoices"], ["list_cash_vouchers", "cashVouchers"],
  ["list_bank_statements", "bankStatements"], ["list_internal_documents", "internalDocuments"], ["list_liabilities", "liabilities"],
  ["list_receivables", "receivables"], ["list_journal_accs", "journalAccs"], ["list_journal_trs", "journalTrs"],
]) {
  test(`${tool}: deleted records are dropped from the page unless includeDeleted`, async () => {
    const items = [{ id: 1, isDeleted: true }, { id: 2, isDeleted: false }, { id: 3, isDeleted: true }];
    fake.respond = (req) => defaultResponse(req.query, req.variables, { [root]: { totalCount: 3, items } });
    const r = await fake.call(tool, {});
    assert.ok(!r.isError, text(r));
    assert.match(fake.requests[0].query, /\bisDeleted\b/);
    const out = JSON.parse(r.content[0].text);
    assert.deepEqual(out.items.map((i) => i.id), [2]);
    assert.equal(out.deletedOnPage, 2);
    assert.equal(out.totalCount, 3);
    assert.match(text(r), /vyřazeno 2 smazaných záznamů/);
    const all = JSON.parse((await fake.call(tool, { includeDeleted: true })).content[0].text);
    assert.deepEqual(all.items.map((i) => i.id), [1, 2, 3]);
    assert.equal(all.deletedOnPage, undefined);
  });
}

test("a record Money cannot serialize does not fail the whole list (rest returned, warning)", async () => {
  fake.respond = () =>
    Response.json({
      // What Money returned for an account without `type` (TEST agenda).
      errors: [{ message: "Unexpected Execution Error", locations: [{ line: 8, column: 9 }], path: ["accountCharts", "items", 1, "type"] }],
      data: { accountCharts: { totalCount: 3, items: [{ account: "211000", name: "A", year: 2026 }, null, { account: "311000", name: "B", year: 2026 }] } },
    });
  const r = await fake.call("list_account_charts", {});
  assert.ok(!r.isError, text(r));
  assert.deepEqual(JSON.parse(r.content[0].text).items.map((i) => i.account), ["211000", "311000"]);
  assert.match(text(r), /Money nevrátilo 1 záznam\(ů\) ze stránky — .*type: Unexpected Execution Error/);
});

test("an error outside the items still fails the read", async () => {
  fake.respond = () => Response.json({ errors: [{ message: "Boom", path: ["accountCharts"] }], data: { accountCharts: null } });
  const r = await fake.call("list_account_charts", {});
  assert.ok(r.isError);
});

test("get_* of a deleted document warns that it is deleted", async () => {
  fake.respond = (req) =>
    /query\s+GetIssuedInvoice\b/.test(req.query)
      ? defaultResponse(req.query, req.variables, { issuedInvoices: { totalCount: 1, items: [{ id: 5, year: 2026, isDeleted: true }] } })
      : undefined;
  const r = await fake.call("get_issued_invoice", { id: 5, year: 2026 });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /Záznam je SMAZANÝ \(isDeleted: true\)/);
});

test("create_transfer_note: no target warehouse, or the items' warehouse → refused before sending", async () => {
  const base = { dateOfIssue: "2026-12-17", items: [{ description: "Zboží", warehouseCode: "MCP", articleGuid: "24242424-2424-4242-a424-242424242424", amount: 1 }] };
  const none = await fake.call("create_transfer_note", base);
  assert.ok(none.isError);
  assert.match(text(none), /potřebuje cílový sklad/);
  const same = await fake.call("create_transfer_note", { ...base, transferWarehouseCode: "mcp" });
  assert.ok(same.isError);
  assert.match(text(same), /je stejný jako sklad položky „Zboží“.*\[-30122\]/);
  assert.equal(fake.requests.length, 0);
  const ok = await fake.call("create_transfer_note", { ...base, transferWarehouseCode: "S2" });
  assert.ok(!ok.isError, text(ok));
});

test("hint for a refused non-stock order item names the stock item fields", async () => {
  const { explainImportError } = await import(new URL("../dist/helpers/money-errors.js", import.meta.url));
  assert.match(explainImportError("[-99999] Nenalezen sklad !!!"), /warehouseCode a articleGuid/);
  assert.match(explainImportError("[-99999] Nenalezena skladová zásoba!!!"), /artikl, který na tom skladu má zásobu/);
});

test("update_account_chart sends the stored kind / type / subtype Money needs in every import", async () => {
  fake.respond = (req) =>
    /query\s+Lookup_accountCharts\b/.test(req.query)
      ? defaultResponse(req.query, req.variables, {
        accountCharts: { totalCount: 1, items: [{ account: "549901", year: 2026, type: "PROFIT_LOSS", subtype1: "EXPENSE", subtype2: "AFFECTS_TAX" }] },
      })
      : undefined;
  const r = await fake.call("update_account_chart", { account: "549901", name: "Nový název", year: 2026 });
  assert.ok(!r.isError, text(r));
  assert.match(fake.requests.find((q) => /Lookup_accountCharts/.test(q.query)).query, /subtype2/);
  assert.deepEqual(mutations()[0].variables.accountChart, { account: "549901", name: "Nový název", type: "PROFIT_LOSS", subtype1: "EXPENSE", subtype2: "AFFECTS_TAX" });
  fake.requests.length = 0;
  await fake.call("update_account_chart", { account: "549901", subtype1: "REVENUE", year: 2026 });
  assert.equal(mutations()[0].variables.accountChart.subtype1, "REVENUE");
});
