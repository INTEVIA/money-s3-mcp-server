// Issue #69 (decision 21): every create_* whose arguments carry the matching key
// of Money S3's XML import (a codebook's shortcut / account + accounting year, a
// company's IČO or code, an article's GUID / bar code / catalogue / PLU, a warehouse stock's article + warehouse, a parameter's name, …) first
// reads whether a record with that key exists — a copy from get_* / list_* could
// otherwise overwrite the original through the shared XML definition. A live
// match is refused, nothing is sent. Every create_* is classified here, derived
// from tools/list: a document-number check (#64,
// test/create-document-number.test.mjs), a key check, or a reasoned exception.
// The real tool handlers from dist/ run against the fake Money S3
// (scripts/fake-money.mjs) through the real MCP SDK; every request is validated
// against docs/schema.graphql. All data is synthetic. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerCompanyTools } from "../dist/tools/companies.js";
import { CALL_CANCELLED_MESSAGE } from "../dist/helpers/cancellation.js";
import { pinAgendaPerToolCall } from "../dist/helpers/tool.js";
import { ALL_CREATE_CHECK_QUERIES } from "../dist/graphql/queries/create-lookups.js";
import { executeKeyedCreate } from "../dist/helpers/document-number-check.js";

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
const isCheck = (req) => /CreateKeyCheck_/.test(req.query);
const checkRoot = (req) => /CreateKeyCheck_(\w+)/.exec(req.query)?.[1];
const checks = () => fake.requests.filter(isCheck);
const mutations = () => fake.requests.filter(isMutation);

const YEARS = [
  { id: "001", year: 2025, dateFrom: "2025-01-01T00:00:00", dateTo: "2025-12-31T00:00:00" },
  { id: "002", year: 2026, dateFrom: "2026-01-01T00:00:00", dateTo: "2026-12-31T00:00:00" },
];

/**
 * Every create_* with a key check: minimal arguments, the collection root and
 * filter of the check (without year), whether the key is yearly, and the
 * subject of the refusal. create_warehouse_stock (two references resolved
 * first) and create_stock_taking_document (#68) have tests of their own.
 */
const KEYED = {
  create_centre: { args: { shortCut: "S1" }, root: "centres", where: { shortCut: { eq: "S1" } }, yearly: true, subject: /^Chyba: Středisko se zkratkou "S1"/, update: "update_centre" },
  create_operation: { args: { shortCut: "C1" }, root: "operations", where: { shortCut: { eq: "C1" } }, yearly: true, subject: /^Chyba: Činnost se zkratkou "C1"/, update: "update_operation" },
  create_job_order: { args: { shortCut: "Z1" }, root: "jobOrders", where: { shortCut: { eq: "Z1" } }, yearly: true, subject: /^Chyba: Zakázka se zkratkou "Z1"/, update: "update_job_order" },
  create_vat_accounting_acc: { args: { shortCut: "ZD1" }, root: "vatAccountingAccs", where: { shortCut: { eq: "ZD1" } }, yearly: true, subject: /^Chyba: Účtování DPH se zkratkou "ZD1"/, update: "update_vat_accounting_acc" },
  create_vat_accounting_tr: { args: { shortCut: "ZD1" }, root: "vatAccountingTrs", where: { shortCut: { eq: "ZD1" } }, yearly: true, subject: /^Chyba: Účtování DPH se zkratkou "ZD1"/, update: "update_vat_accounting_tr" },
  create_account_assignment_acc: { args: { shortCut: "1FV" }, root: "accountAssignmentAccs", where: { shortCut: { eq: "1FV" } }, yearly: true, subject: /^Chyba: Předkontace se zkratkou "1FV"/, update: "update_account_assignment_acc" },
  create_account_assignment_tr: { args: { shortCut: "1FV" }, root: "accountAssignmentTrs", where: { shortCut: { eq: "1FV" } }, yearly: true, subject: /^Chyba: Předkontace se zkratkou "1FV"/, update: "update_account_assignment_tr" },
  create_account_chart: { args: { account: "211", type: "BALANCE_SHEET" }, root: "accountCharts", where: { account: { eq: "211" } }, yearly: true, subject: /^Chyba: Účet s číslem "211"/, update: "update_account_chart" },
  create_account_movement: { args: { shortCut: "P1" }, root: "accountMovements", where: { shortCut: { eq: "P1" } }, yearly: true, subject: /^Chyba: Účetní pohyb se zkratkou "P1"/, update: "update_account_movement" },
  create_bank_account_cash_box: { args: { shortCut: "BU1" }, root: "bankAccountCashBoxes", where: { shortCut: { eq: "BU1" } }, yearly: true, subject: /^Chyba: Bankovní účet \/ pokladna se zkratkou "BU1"/, update: "update_bank_account_cash_box" },
  create_vat_classification: {
    args: { shortCut: "19Ř40", dateFrom: "2026-01-01" },
    root: "vatClassifications",
    where: { shortCut: { eq: "19Ř40" } },
    yearly: false,
    stored: { dateFrom: "2026-01-01T00:00:00" },
    subject: /^Chyba: Členění DPH se zkratkou "19Ř40" platné od 2026-01-01/,
    update: "update_vat_classification",
  },
  create_parameter: { args: { name: "Barva" }, root: "parameters", where: { name: { eq: "Barva" } }, yearly: false, subject: /^Chyba: Parametr s názvem "Barva"/, update: "update_parameter" },
  create_company: { args: { name: "Firma", identificationNumber: "12345678" }, root: "companies", where: { identificationNumber: { eq: "12345678" } }, yearly: false, subject: /^Chyba: Firma s IČO "12345678"/, update: "update_company" },
  create_article: { args: { description: "Šroub", barCode: "8590001" }, root: "articles", where: { barCode: { eq: "8590001" } }, yearly: false, subject: /^Chyba: Artikl s čárovým kódem "8590001"/, update: "update_article" },
};

/** create_* checked by their own tests. */
const OWN_TESTS = {
  create_warehouse_stock: "article + warehouse, resolved to ids first — tests below",
  create_stock_taking_document: "stockTakingId + stockTakingDocumentId + year — test/create-document-number.test.mjs (#68)",
};

/** create_* without a check, with the reason (decision 21: documented exception). */
const EXEMPT = {
  create_wage: "the API has no wage query (#23): personal number + year + month cannot be read before the write",
};

/**
 * Answer the years query with `years` and every key check with `matches(req)`
 * (a list of records, default none); the rest falls back to the default fake.
 */
function answer({ matches = () => [], years = YEARS, failCheck = false } = {}) {
  fake.respond = (req) => {
    if (/ListYears/.test(req.query)) return Response.json({ data: { years } });
    if (isCheck(req)) {
      if (failCheck) return Response.json({ errors: [{ message: "Server je dočasně nedostupný" }] });
      const items = matches(req);
      return defaultResponse(req.query, req.variables, { [checkRoot(req)]: { totalCount: items.length, items } });
    }
    return undefined;
  };
}

function assertValid() {
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

/** The year a yearly create wrote into: definitionXMLTransfer.year or the record's own year. */
function sentYear(mutation) {
  const v = mutation.variables;
  if (v.definitionXMLTransfer?.year !== undefined) return v.definitionXMLTransfer.year;
  const record = Object.entries(v).find(([k]) => k !== "definitionXMLTransfer")?.[1];
  return record?.year;
}

test("#69 every create_* is classified: document number, key check, or a reasoned exception", () => {
  const creates = tools.filter((t) => t.name.startsWith("create_"));
  const unclassified = creates
    .filter((t) => t.inputSchema.properties?.documentNumber === undefined)
    .map((t) => t.name)
    .filter((name) => !(name in KEYED) && !(name in OWN_TESTS) && !(name in EXEMPT));
  assert.deepEqual(unclassified, [], "a new create_* needs a key check (or a reasoned entry in EXEMPT)");
  const known = new Set(creates.map((t) => t.name));
  for (const name of [...Object.keys(KEYED), ...Object.keys(OWN_TESTS), ...Object.keys(EXEMPT)]) {
    assert.ok(known.has(name), `${name} is not registered`);
  }
  for (const [name, reason] of Object.entries(EXEMPT)) assert.ok(reason.length > 20, `${name}: reason`);
});

test("#69 every key check query is valid against the schema", () => {
  for (const { query } of ALL_CREATE_CHECK_QUERIES) {
    assert.deepEqual(validateRequest(query, {}).errors, [], query);
  }
});

test("#69 every create_* with a key check says so in its description; the exception warns", () => {
  for (const name of [...Object.keys(KEYED), ...Object.keys(OWN_TESTS)]) {
    const tool = tools.find((t) => t.name === name);
    assert.match(tool.description, /Před zápisem se ověří, že .* ještě neexistuje/, name);
  }
  const wage = tools.find((t) => t.name === "create_wage");
  assert.match(wage.description, /ověřit nedá \(API nemá dotaz na mzdy\)/);
});

test("#69 every keyed create_*: the key exists → refused with advice, nothing is sent", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    fake.requests.length = 0;
    answer({ matches: () => [{ id: 42, year: 2026, ...spec.stored }] });
    const r = await fake.call(name, spec.args);
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.match(text(r), spec.subject, name);
    assert.match(text(r), new RegExp(`${spec.yearly ? " v roce 2026" : ""} už existuje( \\(id 42\\))? — nic se do Money neodeslalo`), name);
    assert.match(text(r), new RegExp(`Pro změnu existujícího záznamu použij ${spec.update}, nebo zvol`), name);
    assert.deepEqual(mutations(), [], `${name}: mutation sent`);
    const [check] = checks();
    assert.ok(check, `${name}: no check`);
    assert.equal(checkRoot(check), spec.root, name);
    assert.deepEqual(check.variables.where, spec.yearly ? { ...spec.where, year: { eq: 2026 } } : spec.where, name);
    assertValid();
  }
});

test("#69 every keyed create_*: a free key → checked first, then sent (yearly: into the checked year)", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    fake.requests.length = 0;
    answer();
    const r = await fake.call(name, spec.args);
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.equal(mutations().length, 1, name);
    const checkAt = fake.requests.findIndex(isCheck);
    const mutationAt = fake.requests.findIndex(isMutation);
    assert.ok(checkAt >= 0 && checkAt < mutationAt, `${name}: check not before the mutation`);
    if (spec.yearly) assert.equal(sentYear(mutations()[0]), 2026, `${name}: not written into the checked year`);
    assertValid();
  }
});

test("#69 yearly creates: an explicit year is checked and written, list_years is not read", async () => {
  for (const [name, spec] of Object.entries(KEYED).filter(([, s]) => s.yearly)) {
    fake.requests.length = 0;
    answer({ matches: (req) => (req.variables.where.year.eq === 2026 ? [{ id: 1, year: 2026 }] : []) });
    const r = await fake.call(name, { ...spec.args, year: 2025 });
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.deepEqual(checks().map((c) => c.variables.where.year.eq), [2025], name);
    assert.equal(fake.requests.some((req) => /ListYears/.test(req.query)), false, name);
    assert.equal(sentYear(mutations()[0]), 2025, name);
  }
});

test("#69 the check cannot be completed → refused with „Zkus to znovu.“ only, nothing is sent", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    fake.requests.length = 0;
    answer({ failCheck: true });
    const r = await fake.call(name, spec.args);
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.match(text(r), /^Chyba: Nepodařilo se ověřit, zda .* už neexistuje \(.*\)\. Nic se do Money neodeslalo\. Zkus to znovu\.$/s, name);
    assert.doesNotMatch(text(r), /zvol|update_/, `${name}: a failed read must not advise another key`);
    assert.deepEqual(mutations(), [], name);
  }
});

test("#69 yearly creates without year: the agenda's current year cannot be found → refused", async () => {
  answer({ years: [] });
  const r = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Nepodařilo se zjistit aktuální účetní rok agendy .* zda středisko se zkratkou "S1" už neexistuje\. Nic se do Money neodeslalo\. Zadej parametr year\./);
  assert.deepEqual(checks(), []);
  assert.deepEqual(mutations(), []);

  fake.requests.length = 0;
  fake.respond = (req) => (/ListYears/.test(req.query) ? Response.json({ errors: [{ message: "Výpadek" }] }) : undefined);
  const r2 = await fake.call("create_centre", { shortCut: "S1" });
  assert.ok(r2.isError, text(r2));
  assert.match(text(r2), /Nepodařilo se zjistit aktuální účetní rok agendy, a tedy ověřit, zda středisko se zkratkou "S1" už neexistuje \(.*Výpadek.*\)\. Nic se do Money neodeslalo\. Zkus to znovu\.$/s);
  assert.deepEqual(mutations(), []);
});

test("#69 create_vat_classification: the same shortcut with another dateFrom is a different record", async () => {
  answer({ matches: () => [{ shortCut: "19Ř40", dateFrom: "2025-01-01T00:00:00" }] });
  const r = await fake.call("create_vat_classification", { shortCut: "19Ř40", dateFrom: "2026-01-01" });
  assert.ok(!r.isError, text(r));
  assert.equal(mutations().length, 1);
});

test("#69 create_company: IČO and code are both checked; without either nothing is read", async () => {
  answer({ matches: (req) => (req.variables.where.code ? [{ id: 9, code: "HL" }] : []) });
  const r = await fake.call("create_company", { name: "Firma", identificationNumber: "12345678", code: "HL" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /^Chyba: Firma s kódem "HL" už existuje \(id 9\)/);
  assert.deepEqual(checks().map((c) => c.variables.where), [{ identificationNumber: { eq: "12345678" } }, { code: { eq: "HL" } }]);
  assert.deepEqual(mutations(), []);

  fake.requests.length = 0;
  answer({ matches: () => [{ id: 9 }] });
  const r2 = await fake.call("create_company", { name: "Firma bez IČO" });
  assert.ok(!r2.isError, text(r2));
  assert.deepEqual(checks(), []);
  assert.equal(mutations().length, 1);
});

test("#69 create_article: every given pairing key is checked (GUID, bar code, catalogue, PLU), never the shortcut", async () => {
  const guid = "00000000-0000-4000-8000-000000000123";
  answer({ matches: (req) => (req.variables.where.plu ? [{ id: 5, plu: "77" }] : []) });
  const r = await fake.call("create_article", { description: "Šroub", guid, shortCut: "SR", barCode: "859", catalogue: "K-1", plu: "77" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /^Chyba: Artikl s PLU "77" už existuje \(id 5\)/);
  assert.deepEqual(checks().map((c) => c.variables.where), [
    { guid: { eq: guid } },
    { barCode: { eq: "859" } },
    { catalogue: { eq: "K-1" } },
    { plu: { eq: "77" } },
  ]);
  assert.deepEqual(mutations(), []);
  assertValid();

  // The shortcut is not guaranteed unique: an existing one does not refuse (it is not even read).
  fake.requests.length = 0;
  answer({ matches: (req) => (req.variables.where.shortcut ? [{ id: 6, shortcut: "SR" }] : []) });
  const r2 = await fake.call("create_article", { description: "Šroub", shortCut: "SR" });
  assert.ok(!r2.isError, text(r2));
  assert.deepEqual(checks(), []);
  assert.equal(mutations().length, 1);
});

test("#69 review: an empty or white-space key value counts as not given — nothing is read, the create is sent", async () => {
  // A get_company copy of a company without IČO carries identificationNumber: "".
  for (const [name, args] of [
    ["create_company", { name: "Firma bez IČO", identificationNumber: "", code: "  " }],
    ["create_article", { description: "Šroub", barCode: "", catalogue: " ", plu: "\t" }],
  ]) {
    fake.requests.length = 0;
    answer({ matches: () => [{ id: 9 }] });
    const r = await fake.call(name, args);
    assert.ok(!r.isError, `${name}: ${text(r)}`);
    assert.deepEqual(checks(), [], `${name}: a blank key was read`);
    assert.equal(mutations().length, 1, name);
  }

  // A blank key next to a given one: only the given one is read.
  fake.requests.length = 0;
  answer();
  const r = await fake.call("create_company", { name: "Firma", identificationNumber: " ", code: "HL" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(checks().map((c) => c.variables.where), [{ code: { eq: "HL" } }]);
});

test("#69 review: more matches than the check reads → „klíč není jednoznačný (nalezeno N)“, no retry or other-key advice", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    fake.requests.length = 0;
    // The page shows no live match (not every lookup selects isDeleted), but more records exist: not unique.
    fake.respond = (req) => {
      if (/ListYears/.test(req.query)) return Response.json({ data: { years: YEARS } });
      if (isCheck(req)) {
        return defaultResponse(req.query, req.variables, { [checkRoot(req)]: { totalCount: 12, items: [] } });
      }
      return undefined;
    };
    const r = await fake.call(name, spec.args);
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.match(text(r), spec.subject, name);
    assert.match(text(r), /: klíč není jednoznačný \(nalezeno 12\) — nic se neodeslalo\.$/, name);
    assert.doesNotMatch(text(r), /Zkus to znovu|zvol|update_/, name);
    assert.deepEqual(mutations(), [], name);
  }
});

// create_warehouse_stock: IWarehouseStockFilterInput filters article and warehouse by id only.
const STOCK_ARGS = { articleGuid: "00000000-0000-4000-8000-000000000321", warehouseCode: "HL" };

function answerStock({ articles = [{ id: 11 }], warehouses = [{ id: 3 }], stocks = [] } = {}) {
  answer({
    matches: (req) => ({ articles, warehouses, warehouseStocks: stocks })[checkRoot(req)] ?? [],
  });
}

test("#69 create_warehouse_stock: the stock of the article on the warehouse exists → refused", async () => {
  answerStock({ stocks: [{ id: 77 }] });
  const r = await fake.call("create_warehouse_stock", STOCK_ARGS);
  assert.ok(r.isError, text(r));
  assert.match(text(r), /^Chyba: Zásoba artiklu GUID "00000000-0000-4000-8000-000000000321" na skladu "HL" už existuje \(id 77\)/);
  assert.match(text(r), /update_warehouse_stock/);
  assert.deepEqual(checks().map((c) => [checkRoot(c), c.variables.where]), [
    ["articles", { guid: { eq: STOCK_ARGS.articleGuid } }],
    ["warehouses", { code: { eq: "HL" } }],
    ["warehouseStocks", { article: { id: { eq: 11 } }, warehouse: { id: { eq: 3 } } }],
  ]);
  assert.deepEqual(mutations(), []);
  assertValid();
});

test("#69 create_warehouse_stock: a free key, or an article / warehouse not in the agenda → sent", async () => {
  for (const variant of [{}, { articles: [] }, { warehouses: [] }]) {
    fake.requests.length = 0;
    answerStock(variant);
    const r = await fake.call("create_warehouse_stock", STOCK_ARGS);
    assert.ok(!r.isError, `${JSON.stringify(variant)}: ${text(r)}`);
    assert.equal(mutations().length, 1);
  }
});

test("#69 create_warehouse_stock: an ambiguous article / warehouse → a permanent refusal, not „Zkus to znovu.“", async () => {
  for (const [variant, expected] of [
    [{ warehouses: [{ id: 3 }, { id: 4 }] }, /^Chyba: Sklad "HL" není v agendě jednoznačný \(nalezeno 2\)/],
    [{ articles: [{ id: 11 }, { id: 12 }] }, /^Chyba: Artikl GUID "00000000-0000-4000-8000-000000000321" není v agendě jednoznačný \(nalezeno 2\)/],
  ]) {
    fake.requests.length = 0;
    answerStock(variant);
    const r = await fake.call("create_warehouse_stock", STOCK_ARGS);
    assert.ok(r.isError, text(r));
    assert.match(text(r), expected);
    assert.match(text(r), /— nic se neodeslalo\.$/);
    assert.doesNotMatch(text(r), /Zkus to znovu/);
    assert.equal(checks().some((c) => checkRoot(c) === "warehouseStocks"), false);
    assert.deepEqual(mutations(), []);
  }
});

test("#69 a cancelled call stays a cancellation: nothing is read further, nothing is sent", async () => {
  const registered = new Map();
  const server = { registerTool: (name, _config, cb) => (registered.set(name, cb), { name }) };
  pinAgendaPerToolCall(server, fake.m3);
  registerCodebookTools(server, fake.m3);
  registerCompanyTools(server, fake.m3);
  const extra = (signal) => ({ signal, requestId: 1, sendNotification: async () => {}, sendRequest: async () => {} });

  for (const [name, args] of [["create_centre", { shortCut: "S1" }], ["create_company", { name: "F", identificationNumber: "1", code: "K" }]]) {
    // cancelled before the call
    fake.requests.length = 0;
    answer();
    const r = await registered.get(name)(args, extra(AbortSignal.abort()));
    assert.ok(r.isError, name);
    assert.equal(text(r), `Chyba: ${CALL_CANCELLED_MESSAGE}`, name);
    assert.deepEqual(checks(), [], name);
    assert.deepEqual(mutations(), [], name);

    // cancelled while the (first) check is in flight
    fake.requests.length = 0;
    const controller = new AbortController();
    fake.respond = (req) => {
      if (/ListYears/.test(req.query)) return Response.json({ data: { years: YEARS } });
      if (isCheck(req)) {
        controller.abort("agent zrušil volání");
        return defaultResponse(req.query, req.variables, { [checkRoot(req)]: { totalCount: 0, items: [] } });
      }
      return undefined;
    };
    const r2 = await registered.get(name)(args, extra(controller.signal));
    assert.ok(r2.isError, name);
    assert.equal(text(r2), `Chyba: ${CALL_CANCELLED_MESSAGE}`, name);
    assert.equal(checks().length, 1, `${name}: a further key was read after the cancel`);
    assert.deepEqual(mutations(), [], name);
  }
});

// Issue #71: key values are validated before anything is read.
/** The parameter of a KEYED tool's key (the filter field of its check). */
const keyParam = (spec) => Object.keys(spec.where)[0];
/** Optional keys: a blank value counts as not given (#69 review). */
const OPTIONAL_KEYS = new Set(["create_company", "create_article"]);

test("#71 a required key that is empty or white space → refused, nothing is read or sent (a given year is never dropped)", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    if (OPTIONAL_KEYS.has(name)) continue;
    const param = keyParam(spec);
    for (const blank of ["", " ", "\t"]) {
      fake.requests.length = 0;
      answer();
      const args = { ...spec.args, [param]: blank, ...(spec.yearly ? { year: 2025 } : {}) };
      const r = await fake.call(name, args);
      assert.ok(r.isError, `${name} ${JSON.stringify(blank)}: ${text(r)}`);
      assert.match(text(r), new RegExp(`^Chyba: Parametr ${param} je prázdný — nic se do Money neodeslalo\\.`), name);
      assert.deepEqual(fake.requests, [], `${name}: something was read or sent`);
    }
  }
});

test("#71 a key with white space at the start or the end → refused, nothing is read or sent", async () => {
  for (const [name, spec] of Object.entries(KEYED)) {
    const param = keyParam(spec);
    const value = spec.args[param];
    for (const padded of [` ${value}`, `${value} `, `${value}\n`]) {
      fake.requests.length = 0;
      answer({ matches: () => [{ id: 42, year: 2026, ...spec.stored }] });
      const r = await fake.call(name, { ...spec.args, [param]: padded });
      assert.ok(r.isError, `${name} ${JSON.stringify(padded)}: ${text(r)}`);
      assert.match(text(r), new RegExp(`^Chyba: Parametr ${param} \\([\\s\\S]*\\) má na začátku nebo na konci mezeru — nic se do Money neodeslalo\\.`), name);
      assert.match(text(r), new RegExp(`bez okrajových mezer \\("${value}"\\)`), name);
      assert.deepEqual(fake.requests, [], `${name}: something was read or sent`);
    }
  }
});

test("#71 create_warehouse_stock: a blank or padded article / warehouse → refused, nothing is read or sent", async () => {
  for (const [args, expected] of [
    [{ ...STOCK_ARGS, warehouseCode: " " }, /^Chyba: Parametr warehouseCode je prázdný/],
    [{ ...STOCK_ARGS, articleGuid: "" }, /^Chyba: Parametr articleGuid je prázdný/],
    [{ ...STOCK_ARGS, warehouseCode: "HL " }, /^Chyba: Parametr warehouseCode \("HL "\) má na začátku nebo na konci mezeru/],
  ]) {
    fake.requests.length = 0;
    answerStock({ stocks: [{ id: 77 }] });
    const r = await fake.call("create_warehouse_stock", args);
    assert.ok(r.isError, text(r));
    assert.match(text(r), expected);
    assert.deepEqual(fake.requests, []);
  }
});

test("#71 an optional key with white space at the edges is refused; a blank one still counts as not given", async () => {
  fake.requests.length = 0;
  answer();
  const r = await fake.call("create_company", { name: "Firma", identificationNumber: "", code: " HL" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /^Chyba: Parametr code \(" HL"\) má na začátku nebo na konci mezeru/);
  assert.deepEqual(fake.requests, []);
});

test("#71 a yearly create without a key left to read still writes into the year: given, else the current one", async () => {
  for (const [year, expected] of [[2025, 2025], [undefined, 2026]]) {
    fake.requests.length = 0;
    answer();
    let sent;
    const r = await executeKeyedCreate(fake.m3, [], { kind: "agendaYear", year }, async (y) => {
      sent = y;
      return { content: [{ type: "text", text: "ok" }] };
    });
    assert.ok(!r.isError, text(r));
    assert.equal(sent, expected, `year ${year}`);
  }
});
