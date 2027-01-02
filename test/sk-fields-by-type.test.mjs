// SK-only fields are stripped by (parent type, field), not by name (issue #18).
// Runs the real MoneyS3Client and tool handlers from dist/ against a fake
// Money S3 that replaces global fetch and rejects SK-only (type, field) pairs
// like a CZ agenda does. Nothing here talks to a real Money S3; data is synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parse } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const dist = new URL("../dist/", import.meta.url);
const {
  stripSkFields,
  stripSkFieldsByName,
  stripCzFields,
  skOnlyRootMessage,
  setLegislation,
  getLegislation,
  setGlobalLegislation,
  SK_ONLY_TYPE_FIELDS,
} = await import(new URL("helpers/legislation.js", dist));
const { FIELD_TYPES, ROOT_TYPES } = await import(new URL("helpers/sk-fields.generated.js", dist));
const { MoneyS3Client } = await import(new URL("graphql/client.js", dist));
const { OAuthManager } = await import(new URL("auth/oauth.js", dist));
const { registerDocumentTools } = await import(new URL("tools/documents.js", dist));
const { registerInvoiceTools } = await import(new URL("tools/invoices.js", dist));
const { registerCodebookTools } = await import(new URL("tools/codebooks.js", dist));
const Q = {
  ...(await import(new URL("graphql/queries/documents.js", dist))),
  ...(await import(new URL("graphql/queries/invoices.js", dist))),
};

const AGENDA = "00000000-0000-4000-8000-0000000000bb";
const SK_MSG = (f) => `Member is available only for 'Sk' legislation: ${f}`;

/** Every selected field as "Type.field" (parent type resolved via the map). */
function typedFields(query) {
  const out = new Set();
  const walk = (selectionSet, parent) => {
    for (const s of selectionSet?.selections ?? []) {
      if (s.kind === "Field") {
        out.add(`${parent}.${s.name.value}`);
        walk(s.selectionSet, FIELD_TYPES[parent]?.[s.name.value] ?? "?");
      } else {
        walk(s.selectionSet, s.typeCondition?.name.value ?? parent);
      }
    }
  };
  for (const d of parse(query).definitions) walk(d.selectionSet, ROOT_TYPES[d.operation]);
  return out;
}
const skPairs = (q) => [...typedFields(q)].filter((tf) => {
  const [type, field] = tf.split(".");
  return SK_ONLY_TYPE_FIELDS[type]?.has(field);
});

/** Synthetic data mirroring the selection; collections get one item. */
function dataFor(selectionSet) {
  const obj = {};
  for (const s of selectionSet.selections) {
    if (s.kind !== "Field") continue;
    const key = s.alias?.value ?? s.name.value;
    if (!s.selectionSet) obj[key] = s.name.value === "isSimplifiedTaxReceipt" ? true : s.name.value === "id" ? 1 : `${s.name.value}-x`;
    else if (s.name.value === "items") obj[key] = [dataFor(s.selectionSet)];
    else obj[key] = dataFor(s.selectionSet);
  }
  if ("totalCount" in obj) obj.totalCount = 1;
  return obj;
}

// ---------------------------------------------------------------------------
// Fake Money S3 (CZ agenda by default)
// ---------------------------------------------------------------------------
const fake = { legislation: "CZ", requests: [], script: [], extraRejected: new Set() };
const gqlError = (message) => Response.json({ errors: [{ message }], data: null });

const originalFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes("/connect/token")) {
      return Response.json({ access_token: "t", token_type: "Bearer", expires_in: 3600 });
    }
    const body = JSON.parse(init.body);
    fake.requests.push(body.query);
    const scripted = fake.script.shift()?.(body.query);
    if (scripted) return scripted;
    if (fake.legislation === "CZ") {
      const bad = skPairs(body.query)[0] ?? [...typedFields(body.query)].find((f) => fake.extraRejected.has(f));
      if (bad) return gqlError(SK_MSG(bad));
    }
    return Response.json({ data: dataFor(parse(body.query).definitions[0].selectionSet) });
  };
});
after(() => {
  globalThis.fetch = originalFetch;
});

const config = {
  domain: "example",
  clientId: "client",
  clientSecret: "secret",
  appId: "app",
  agendaGuid: AGENDA,
  isLocal: false,
  importPollTimeoutMs: 50,
  importPollIntervalMs: 10,
  transport: "stdio",
  port: 3000,
  host: "127.0.0.1",
  maxPageSize: 50,
};

let mcp;
before(async () => {
  const m3 = new MoneyS3Client(config, new OAuthManager(config));
  const server = new McpServer({ name: "money-s3-test", version: "0" });
  registerDocumentTools(server, m3);
  registerInvoiceTools(server, m3);
  registerCodebookTools(server, m3);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
});
after(() => mcp?.close());

beforeEach(() => {
  fake.requests.length = 0;
  fake.script.length = 0;
  fake.extraRejected.clear();
  fake.legislation = "CZ";
  setGlobalLegislation(undefined);
  setLegislation(AGENDA, undefined);
});

const call = (name, args = {}) => mcp.callTool({ name, arguments: args });
const json = (r) => JSON.parse(r.content[0].text);

// ---------------------------------------------------------------------------
// stripSkFields — type-aware
// ---------------------------------------------------------------------------
test("generated map: the ticket's CZ-valid fields are not SK-only, their SK siblings are", () => {
  assert.ok(!SK_ONLY_TYPE_FIELDS.ICashVoucher.has("isSimplifiedTaxReceipt"));
  assert.ok(!SK_ONLY_TYPE_FIELDS.IIssuedInvoice.has("isSimplifiedTaxReceipt"));
  assert.equal(SK_ONLY_TYPE_FIELDS.IInternalDocumentPartnerAddress, undefined);
  assert.equal(SK_ONLY_TYPE_FIELDS.IReceivableLiabilityPartnerAddress, undefined);
  assert.ok(SK_ONLY_TYPE_FIELDS.IReceivedInvoice.has("isSimplifiedTaxReceipt"));
  assert.ok(SK_ONLY_TYPE_FIELDS.CashVoucherPartnerAddress.has("vatIdentificationNumberSk"));
  assert.ok(SK_ONLY_TYPE_FIELDS.Query.has("vatPurposes"));
});

test("CZ stripping keeps isSimplifiedTaxReceipt on ICashVoucher/IIssuedInvoice, drops it on IReceivedInvoice", () => {
  for (const [name, type] of [["GET_CASH_VOUCHER", "ICashVoucher"], ["GET_ISSUED_INVOICE", "IIssuedInvoice"]]) {
    const out = typedFields(stripSkFields(Q[name]));
    assert.ok(out.has(`${type}.isSimplifiedTaxReceipt`), `${name} keeps ${type}.isSimplifiedTaxReceipt`);
    assert.deepEqual(skPairs(stripSkFields(Q[name])), [], `${name} has no SK-only pair left`);
  }
  const received = stripSkFields(Q.GET_RECEIVED_INVOICE);
  assert.doesNotMatch(received, /isSimplifiedTaxReceipt|vatPurpose/);
});

test("CZ stripping keeps vatIdentificationNumberSk on internal-document and receivable/liability addresses", () => {
  for (const name of ["GET_INTERNAL_DOCUMENT", "GET_RECEIVABLE", "GET_LIABILITY"]) {
    const fields = [...typedFields(stripSkFields(Q[name]))];
    assert.ok(
      fields.some((f) => /^(IInternalDocumentPartnerAddress|IReceivableLiabilityPartnerAddress)\.vatIdentificationNumberSk$/.test(f)),
      `${name} keeps the partner VAT ID (SK)`,
    );
    assert.deepEqual(skPairs(stripSkFields(Q[name])), []);
  }
  // …but drops it where the type carries the SK directive.
  for (const name of ["GET_CASH_VOUCHER", "GET_ISSUED_INVOICE", "GET_BANK_STATEMENT"]) {
    assert.doesNotMatch(stripSkFields(Q[name]), /vatIdentificationNumberSk/, name);
  }
});

test("unknown parent type falls back to name matching; inline fragments set the type", () => {
  const unknownRoot = `query { brandNewRoot { items { id vatIdentificationNumberSk isSimplifiedTaxReceipt } } }`;
  const out = stripSkFields(unknownRoot);
  assert.doesNotMatch(out, /vatIdentificationNumberSk|isSimplifiedTaxReceipt/);
  assert.match(out, /\bid\b/);

  const fragment = `query { cashVouchers { items { ... on IReceivedInvoice { id isSimplifiedTaxReceipt } ... on ICashVoucher { isSimplifiedTaxReceipt } } } }`;
  const printed = stripSkFields(fragment);
  assert.match(printed, /on IReceivedInvoice \{\s*id\s*\}/);
  assert.match(printed, /on ICashVoucher \{\s*isSimplifiedTaxReceipt\s*\}/);
});

test("stripSkFieldsByName removes every SK name; stripCzFields keeps nested employmentCode", () => {
  assert.doesNotMatch(stripSkFieldsByName(Q.GET_CASH_VOUCHER), /isSimplifiedTaxReceipt|vatIdentificationNumberSk/);
  const emp = `query { employees { items { id idReport } } }`;
  assert.doesNotMatch(stripCzFields(emp), /idReport/);
});

test("skOnlyRootMessage recognises vatPurposes only as a root query", () => {
  assert.match(skOnlyRootMessage(`query { vatPurposes { items { shortCut } } }`), /Číselník účelů DPH existuje jen v SK legislativě/);
  assert.equal(skOnlyRootMessage(Q.GET_RECEIVED_INVOICE), undefined);
});

// ---------------------------------------------------------------------------
// Tools against the fake CZ agenda
// ---------------------------------------------------------------------------
test("CZ agenda: get_cash_voucher returns isSimplifiedTaxReceipt", async () => {
  const r = await call("get_cash_voucher", { id: 1 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(fake.requests.length, 2, "first try with all fields, then without SK-only pairs");
  assert.equal(getLegislation(AGENDA), "CZ");
  assert.match(fake.requests[1], /isSimplifiedTaxReceipt/);
  assert.match(r.content[0].text, /"isSimplifiedTaxReceipt":\s*true/);

  // Known CZ: stripped up front, one request, flag still present.
  fake.requests.length = 0;
  const again = await call("get_cash_voucher", { id: 1 });
  assert.equal(fake.requests.length, 1);
  assert.match(again.content[0].text, /"isSimplifiedTaxReceipt":\s*true/);
});

test("CZ agenda: get_issued_invoice returns isSimplifiedTaxReceipt", async () => {
  setLegislation(AGENDA, "CZ");
  const r = await call("get_issued_invoice", { id: 1 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(fake.requests.length, 1);
  assert.match(r.content[0].text, /"isSimplifiedTaxReceipt":\s*true/);
  assert.doesNotMatch(fake.requests[0], /vatIdentificationNumberSk/);
});

test("CZ agenda: get_internal_document / get_receivable keep the partner vatIdentificationNumberSk", async () => {
  setLegislation(AGENDA, "CZ");
  for (const tool of ["get_internal_document", "get_receivable", "get_liability"]) {
    fake.requests.length = 0;
    const r = await call(tool, { id: 1 });
    assert.ok(!r.isError, `${tool}: ${r.content[0].text}`);
    assert.match(fake.requests[0], /vatIdentificationNumberSk/, tool);
    assert.match(r.content[0].text, /vatIdentificationNumberSk/, tool);
  }
});

test("SK agenda: all fields are requested (nothing stripped)", async () => {
  fake.legislation = "SK";
  setLegislation(AGENDA, "SK");
  const r = await call("get_received_invoice", { id: 1 });
  assert.ok(!r.isError);
  assert.match(fake.requests[0], /isSimplifiedTaxReceipt/);
  assert.match(fake.requests[0], /vatPurpose/);
});

test("stale map: API rejects a field the map keeps → one more retry without all SK names", async () => {
  setLegislation(AGENDA, "CZ");
  fake.extraRejected.add("ICashVoucher.isSimplifiedTaxReceipt");
  const r = await call("get_cash_voucher", { id: 1 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(fake.requests.length, 2);
  assert.match(fake.requests[0], /isSimplifiedTaxReceipt/);
  assert.doesNotMatch(fake.requests[1], /isSimplifiedTaxReceipt/);
  // #30: the agent is told the data may be incomplete (first key of the record).
  const data = json(r);
  assert.equal(Object.keys(data)[0], "warning");
  assert.match(data.warning, /data mohou být neúplná/);
  assert.match(data.warning, /Přegenerujte mapu SK polí/);
});

test("type-aware CZ retry adds no incomplete-data warning (#30)", async () => {
  const r = await call("get_cash_voucher", { id: 1 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(fake.requests.length, 2);
  assert.equal(json(r).warning, undefined);
});

// ---------------------------------------------------------------------------
// list_vat_purposes
// ---------------------------------------------------------------------------
test("list_vat_purposes description says it is SK-only", async () => {
  const { tools } = await mcp.listTools();
  const tool = tools.find((t) => t.name === "list_vat_purposes");
  assert.match(tool.description, /^Jen pro slovenské \(SK\) agendy/);
});

test("known CZ agenda: list_vat_purposes returns a Czech message without calling the API", async () => {
  setLegislation(AGENDA, "CZ");
  const r = await call("list_vat_purposes", {});
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Číselník účelů DPH existuje jen v SK legislativě/);
  assert.equal(fake.requests.length, 0);
});

test("forced CZ (MONEY_S3_LEGISLATION) behaves the same for list_vat_purposes", async () => {
  setGlobalLegislation("CZ");
  const r = await call("list_vat_purposes", {});
  assert.ok(r.isError);
  assert.equal(fake.requests.length, 0);
});

test("unknown legislation on a CZ agenda: one request, then the Czech message, no retry", async () => {
  const r = await call("list_vat_purposes", {});
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Číselník účelů DPH existuje jen v SK legislativě/);
  assert.equal(fake.requests.length, 1);
  assert.equal(getLegislation(AGENDA), undefined, "a refused root query does not cache CZ");
});

test("SK agenda: list_vat_purposes works", async () => {
  fake.legislation = "SK";
  const r = await call("list_vat_purposes", {});
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(json(r).totalCount, 1);
});
