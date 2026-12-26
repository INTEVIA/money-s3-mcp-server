// Issue #75: Money's import report (importStatus.ReportXmlString) carries the
// real errors and warnings; stateInfo only says "viz výstupní zpráva importu".
// Issue #73: the report also says whether a create founded a record (Add) or
// paired it with an existing one and overwrote it (Update / ExistingValue).
// The reports below are real ones from the TEST agenda 019 (2026-12-15),
// shortened in <Data>.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseImportReport,
  reportMessages,
  reportSummary,
  overwrittenRecords,
  foundedRecords,
  fetchImportReport,
} from "../dist/helpers/import-report.js";
import { explainImportError } from "../dist/helpers/money-errors.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";

const ERROR_REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<MoneyReport Nationality="CZ"><Status>FatalError</Status><SeznamFaktVyd><FaktVyd><Status>FatalError</Status><Action IdentifyResult="NoValue" ImportMode="Append" DeleteImport="0">Add</Action><ErrorInfo><ErrorTypeCoded>OtherError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>37000</ErrorCode><ErrorDescription>Importovaný doklad neobsahuje datum vystavení. Do dokladu bylo dosazeno aktuální datum.</ErrorDescription></ErrorInfo><ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>-50001</ErrorCode><ErrorDescription>Požadovaná číselná řada: &quot;&quot; nebyla nalezena v seznamu číselných řad</ErrorDescription></ErrorInfo><Data><FaktVyd>
<Popis>MCP TEST</Popis><Status>NotARecordStatus</Status><ErrorInfo><ErrorCode>999</ErrorCode></ErrorInfo>
</FaktVyd></Data></FaktVyd></SeznamFaktVyd></MoneyReport>`;

const WARNING_UPDATE = `<?xml version="1.0" encoding="UTF-8"?>\r\n<MoneyReport Nationality="CZ"><Status>WarningError</Status><SeznamPokDokl><PokDokl><Status>WarningError</Status><Action IdentifyResult="ExistingValue" ImportMode="Update" DeleteImport="0">Update</Action><Reference><ID keyName="Číslo dokladu"></ID><ID keyName="Doklad">CV26002</ID></Reference><ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>37111</ErrorCode><ErrorDescription>Má se nyní zrušit původní zaúčtování tohoto dokladu v účetním deníku a vytvořit zaúčtování nové?</ErrorDescription></ErrorInfo></PokDokl></SeznamPokDokl></MoneyReport>\r\n`;

// create_issued_invoice whose number existed in the year written: Money paired it and overwrote.
const CREATE_OVERWRITE = `<?xml version="1.0" encoding="UTF-8"?><MoneyReport Nationality="CZ"><Status>WarningError</Status><SeznamFaktVyd><FaktVyd><Status>WarningError</Status><Action IdentifyResult="ExistingValue" ImportMode="Update" DeleteImport="0">Update</Action><Reference><ID keyName="Doklad">MCPT24FV25</ID></Reference><ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>37006</ErrorCode><ErrorDescription>Na dokladu není vyplněna předkontace. Pokud takto opravený doklad uložíte, zruší se zaúčtování dokladu v účetním deníku.</ErrorDescription></ErrorInfo></FaktVyd></SeznamFaktVyd></MoneyReport>`;

const CREATE_NEW = `<?xml version="1.0" encoding="UTF-8"?><MoneyReport Nationality="CZ"><Status>WarningError</Status><SeznamFaktVyd><FaktVyd><Status>WarningError</Status><Action IdentifyResult="NewValue" ImportMode="Append" DeleteImport="0">Add</Action><Reference><ID keyName="Doklad">MCPT73Y25</ID></Reference><ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>-37095</ErrorCode><ErrorDescription>Na dokladu není vyplněna předkontace. Pokud doklad uložíte, tak nebude zaúčtován.</ErrorDescription></ErrorInfo></FaktVyd></SeznamFaktVyd></MoneyReport>`;

test("parse: status, action, messages; the <Data> echo is ignored; entities decoded", () => {
  const report = parseImportReport(ERROR_REPORT);
  assert.equal(report.status, "FatalError");
  assert.equal(report.records.length, 1);
  const [rec] = report.records;
  assert.equal(rec.kind, "FaktVyd");
  assert.equal(rec.status, "FatalError");
  assert.equal(rec.action, "Add");
  assert.equal(rec.identifyResult, "NoValue");
  assert.deepEqual(rec.messages.map((m) => m.code), ["37000", "-50001"]);
  assert.equal(rec.messages[1].text, 'Požadovaná číselná řada: "" nebyla nalezena v seznamu číselných řad');
  assert.deepEqual(reportMessages(report), [
    "[37000] Importovaný doklad neobsahuje datum vystavení. Do dokladu bylo dosazeno aktuální datum.",
    '[-50001] Požadovaná číselná řada: "" nebyla nalezena v seznamu číselných řad',
  ]);
});

test("parse: reference keys with a value only", () => {
  const [rec] = parseImportReport(WARNING_UPDATE).records;
  assert.deepEqual(rec.reference, { Doklad: "CV26002" });
  assert.equal(rec.action, "Update");
  assert.deepEqual(reportSummary(parseImportReport(WARNING_UPDATE)), [
    {
      action: "Update",
      reference: { Doklad: "CV26002" },
      status: "WarningError",
      messages: ["[37111] Má se nyní zrušit původní zaúčtování tohoto dokladu v účetním deníku a vytvořit zaúčtování nové?"],
    },
  ]);
});

test("parse: no report / garbage → undefined, never throws", () => {
  assert.equal(parseImportReport(undefined), undefined);
  assert.equal(parseImportReport(null), undefined);
  assert.equal(parseImportReport(""), undefined);
  assert.equal(parseImportReport("<html>nope</html>"), undefined);
  assert.deepEqual(reportMessages(undefined), []);
  assert.equal(reportSummary(undefined), undefined);
});

test("parse: long texts are clipped, messages deduplicated", () => {
  const long = "x".repeat(2000);
  const xml = `<MoneyReport><Status>FatalError</Status><SeznamFirem><Firma><Status>FatalError</Status><ErrorInfo><ErrorCode>1</ErrorCode><ErrorDescription>${long}</ErrorDescription></ErrorInfo><ErrorInfo><ErrorCode>1</ErrorCode><ErrorDescription>${long}</ErrorDescription></ErrorInfo></Firma></SeznamFirem></MoneyReport>`;
  const report = parseImportReport(xml);
  assert.ok(report.records[0].messages[0].text.length <= 501);
  assert.equal(reportMessages(report).length, 1);
});

test("overwrittenRecords: Update / ExistingValue counts, Add / NewValue not", () => {
  assert.equal(overwrittenRecords(parseImportReport(CREATE_OVERWRITE)).length, 1);
  assert.equal(overwrittenRecords(parseImportReport(CREATE_NEW)).length, 0);
  assert.equal(overwrittenRecords(undefined).length, 0);
});

test("fetchImportReport: a failing query gives undefined", async () => {
  const client = { query: async () => { throw new Error("boom"); } };
  assert.equal(await fetchImportReport(client, "g"), undefined);
});

test("hints: report codes and wordings; warnings only with warningsToo", () => {
  assert.match(explainImportError("[-50001] Požadovaná číselná řada"), /numericalSeriePrefix/);
  assert.match(explainImportError("[-37069] Doklad nelze opravovat. Doklad vytváří úhrady."), /přímo v Money S3/);
  const reposted = "[37111] Má se nyní zrušit původní zaúčtování tohoto dokladu v účetním deníku a vytvořit zaúčtování nové?";
  assert.equal(explainImportError(reposted), undefined);
  assert.match(explainImportError(reposted, { warningsToo: true }), /znovu zaúčtovalo/);
  // Code 37006 also means "posting cancelled" — the wording decides, not the code.
  const unposted = "[37006] Na dokladu není vyplněna předkontace. Pokud takto opravený doklad uložíte, zruší se zaúčtování dokladu v účetním deníku.";
  const hint = explainImportError(unposted, { warningsToo: true });
  assert.match(hint, /není zaúčtovaný/);
  assert.doesNotMatch(hint, /znovu zaúčtovalo/);
  assert.match(explainImportError("[30048] x", { warningsToo: true }), /opravné/);
  assert.match(explainImportError("[-20002] Pro záznamy bez klíče je nastaven režim zpracování „chyba“."), /zadej code/);
  assert.match(explainImportError("[37050] Importovaný doklad neobsahuje datum účetního připadu.", { warningsToo: true }), /moneyMessages/);
  // A code inside another number never matches.
  assert.equal(explainImportError("[300481] x", { warningsToo: true }), undefined);
});

/** Minimal client for executeMutationWithCheck: one import with the given state and report. */
function fakeClient(state, reportXml) {
  const queries = [];
  return {
    queries,
    getAgendaGuid: () => "11111111-1111-1111-1111-111111111111",
    mutate: async () => ({ createIssuedInvoice: { guid: "22222222-2222-2222-2222-222222222222", isSuccess: true } }),
    waitForImport: async (guid) => ({
      success: state !== "ERROR",
      state,
      stateInfo: "Import dat: podrobnosti – viz výstupní zpráva importu.",
      guid,
    }),
    query: async (q, vars, opts) => {
      queries.push({ q, vars, opts });
      return { importStatus: { ReportXmlString: reportXml } };
    },
  };
}

const MUTATION = "mutation ($issuedInvoice: IssuedInvoiceInput!) { createIssuedInvoice(issuedInvoice: $issuedInvoice) { guid isSuccess } }";

test("ERROR: the reason is Money's messages, with the hint; the report is read in the agenda of the write", async () => {
  const client = fakeClient("ERROR", ERROR_REPORT);
  const r = await executeMutationWithCheck(client, MUTATION, { issuedInvoice: {} }, "createIssuedInvoice");
  assert.ok(r.isError);
  const text = r.content[0].text;
  assert.match(text, /Money S3 hlásí:\n- \[37000\]/);
  assert.match(text, /\[-50001\] Požadovaná číselná řada/);
  assert.doesNotMatch(text.split("\n\n")[0], /viz výstupní zpráva/);
  assert.match(text, /Nápověda: .*numericalSeriePrefix/);
  assert.equal(client.queries.length, 1);
  assert.equal(client.queries[0].opts.agendaGuid, "11111111-1111-1111-1111-111111111111");
});

test("WARNING: moneyMessages + moneyReport + napoveda in the JSON", async () => {
  const client = fakeClient("WARNING", CREATE_NEW);
  const r = await executeMutationWithCheck(client, MUTATION, { issuedInvoice: {} }, "createIssuedInvoice");
  assert.ok(!r.isError, r.content[0].text);
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.state, "WARNING");
  assert.deepEqual(body.moneyMessages, ["[-37095] Na dokladu není vyplněna předkontace. Pokud doklad uložíte, tak nebude zaúčtován."]);
  assert.equal(body.moneyReport[0].action, "Add");
  assert.match(body.napoveda, /accountAssignmentShortCut/);
});

test("#73 a create_* Money paired with an existing record → error, never success", async () => {
  const client = fakeClient("WARNING", CREATE_OVERWRITE);
  const r = await executeMutationWithCheck(client, MUTATION, { issuedInvoice: {} }, "createIssuedInvoice");
  assert.ok(r.isError);
  assert.match(r.content[0].text, /PŘEPSALO existující \(MCPT24FV25\)/);
  assert.match(r.content[0].text, /NEOPAKUJ/);
  assert.match(r.content[0].text, /"guid": "22222222-2222-2222-2222-222222222222"/);
});

test("an update_* reporting Update is the normal case", async () => {
  const client = fakeClient("WARNING", WARNING_UPDATE);
  client.mutate = async () => ({ updateCashVoucher: { guid: "33333333-3333-3333-3333-333333333333", isSuccess: true } });
  const r = await executeMutationWithCheck(client, "mutation ($cashVoucher: CashVoucherInput!) { updateCashVoucher(cashVoucher: $cashVoucher) { guid isSuccess } }", { cashVoucher: {} }, "updateCashVoucher");
  assert.ok(!r.isError, r.content[0].text);
  assert.match(JSON.parse(r.content[0].text).napoveda, /znovu zaúčtovalo/);
});

test("no report (query fails) → the old response, nothing breaks", async () => {
  const client = fakeClient("OK", undefined);
  client.query = async () => { throw new Error("network"); };
  const r = await executeMutationWithCheck(client, MUTATION, { issuedInvoice: {} }, "createIssuedInvoice");
  assert.ok(!r.isError, r.content[0].text);
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.moneyMessages, undefined);
  assert.equal(body.state, "OK");
});

// #74: update_company with another partner code than the stored one — Money did
// not pair it and founded a second company (real report, agenda 019, 2026-12-15).
const UPDATE_FOUNDED = `<?xml version="1.0" encoding="UTF-8"?><MoneyReport Nationality="CZ"><Status>WarningError</Status><SeznamFirem><Firma><Status>WarningError</Status><Action IdentifyResult="NewValue" ImportMode="Append" DeleteImport="0">Add</Action><Reference><ID keyName="ICO">12345678</ID><ID keyName="GUID">{0379c94e-e400-4dcf-aee6-225daeddf0fc}</ID><ID keyName="KodPartn">MCPT74A2</ID></Reference><ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded><ErrorTypeOther></ErrorTypeOther><ErrorCode>65535</ErrorCode><ErrorDescription>Nalezena adresa (4091) "MCP T74 A", která má stejné IČ. Chcete zadávanou adresu opravdu uložit do seznamu?</ErrorDescription></ErrorInfo></Firma></SeznamFirem></MoneyReport>`;

test("#74 an update_* Money did not pair (report: Add) → error, never success", async () => {
  const client = fakeClient("WARNING", UPDATE_FOUNDED);
  client.mutate = async () => ({ updateCompany: { guid: "44444444-4444-4444-4444-444444444444", isSuccess: true } });
  const r = await executeMutationWithCheck(client, "mutation ($company: UpdateCompany!) { updateCompany(company: $company) { guid isSuccess } }", { company: {} }, "updateCompany");
  assert.ok(r.isError);
  assert.match(r.content[0].text, /ZALOŽILO NOVÝ \(ICO 12345678, GUID .*, KodPartn MCPT74A2\)/);
  assert.match(r.content[0].text, /NEOPAKUJ/);
});

// Review !70: only the written entity's own records (the first list) count for the
// overwrite / new-record checks — a partner Money added to the address book along
// with an invoice is another list. Record elements may carry attributes.
test("overwrite / new-record checks look only at the first list; attributes are fine", () => {
  const xml = `<MoneyReport><Status>Ok</Status><SeznamFaktVyd><FaktVyd ID="1"><Status>Ok</Status><Action IdentifyResult="NewValue">Add</Action></FaktVyd></SeznamFaktVyd><SeznamFirem><Firma><Status>Ok</Status><Action IdentifyResult="ExistingValue">Update</Action></Firma></SeznamFirem></MoneyReport>`;
  const report = parseImportReport(xml);
  assert.deepEqual(report.records.map((r) => [r.list, r.kind, r.action]), [["SeznamFaktVyd", "FaktVyd", "Add"], ["SeznamFirem", "Firma", "Update"]]);
  assert.equal(overwrittenRecords(report).length, 0, "the partner's Update is not the invoice's");
  assert.equal(foundedRecords(report).length, 1);
});

test("a create whose report cannot be read gets a warning, not a silent success", async () => {
  const client = fakeClient("OK", undefined);
  client.query = async () => { throw new Error("network"); };
  const { collectToolWarnings } = await import("../dist/helpers/warnings.js");
  const { result, warnings } = await collectToolWarnings(() => executeMutationWithCheck(client, MUTATION, { issuedInvoice: {} }, "createIssuedInvoice"));
  assert.ok(!result.isError);
  assert.match(warnings.join("\n"), /Výstupní zprávu importu se nepodařilo načíst/);
});
