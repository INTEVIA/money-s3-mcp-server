// SK/CZ field stripping keeps the document valid and the agent informed (#30):
// unused variables and dead fragments are removed, a strip that empties the
// operation fails like every other client error, and a last-resort strip by
// name adds a visible warning. Runs the real MoneyS3Client from dist/ against
// a fake fetch; nothing here talks to a real Money S3, all data is synthetic.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parse, visit } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const dist = new URL("../dist/", import.meta.url);
const {
  stripSkFields,
  stripCzFields,
  pruneVariables,
  setLegislation,
  setGlobalLegislation,
  SK_ONLY_GENERIC_MESSAGE,
  CZ_ONLY_GENERIC_MESSAGE,
  CZ_ONLY_ROOT_FIELDS,
  SK_ONLY_ROOT_FIELDS,
  INCOMPLETE_DATA_WARNING,
  SK_ONLY_FIELD_NAMES,
} = await import(new URL("helpers/legislation.js", dist));
const { attachToolWarnings, addToolWarning, collectToolWarnings } = await import(new URL("helpers/warnings.js", dist));
const { defineTool } = await import(new URL("helpers/tool.js", dist));
const { toolSuccess, toolError } = await import(new URL("helpers/response.js", dist));
const { MoneyS3Client } = await import(new URL("graphql/client.js", dist));

const AGENDA = "00000000-0000-4000-8000-0000000000cc";
const SK_MSG = (f) => `Member is available only for 'Sk' legislation: ${f}`;

const variableNames = (q) =>
  parse(q).definitions.flatMap((d) => (d.variableDefinitions ?? []).map((v) => v.variable.name.value));
const fragmentNames = (q) => parse(q).definitions.filter((d) => d.kind === "FragmentDefinition").map((d) => d.name.value);

// ---------------------------------------------------------------------------
// 1. Unused variables
// ---------------------------------------------------------------------------
test("a variable used only by a stripped field is removed; the others stay", () => {
  // brandNewRoot is unknown to the map → name-based matching below it.
  const q = `query Q($skip: Int, $flag: Boolean!) {
    brandNewRoot(skip: $skip) { items { id vatIdentificationNumberSk @include(if: $flag) } }
  }`;
  const out = stripSkFields(q);
  assert.doesNotMatch(out, /vatIdentificationNumberSk/);
  assert.deepEqual(variableNames(out), ["skip"]);
});

test("a variable used inside a kept fragment is not removed", () => {
  const q = `query Q($flag: Boolean!) { brandNewRoot { ...F } }
    fragment F on Unknown { id name @include(if: $flag) vatIdentificationNumberSk }`;
  const out = stripSkFields(q);
  assert.deepEqual(variableNames(out), ["flag"]);
  assert.deepEqual(fragmentNames(out), ["F"]);
});

test("stripCzFields removes the variables of a dropped CZ-only field too", () => {
  const q = `query Q($flag: Boolean!) { brandNewRoot { items { id idReport @include(if: $flag) } } }`;
  assert.deepEqual(variableNames(stripCzFields(q)), []);
});

test("pruneVariables drops only keys whose declaration the strip removed", () => {
  const original = `query Q($skip: Int, $flag: Boolean!) { a(skip: $skip) { b @include(if: $flag) } }`;
  const stripped = `query Q($skip: Int) { a(skip: $skip) { id } }`;
  assert.deepEqual(pruneVariables(original, stripped, { skip: 0, flag: true, other: 1 }), { skip: 0, other: 1 });
  const same = { skip: 0 };
  assert.equal(pruneVariables(original, original, same), same);
  assert.equal(pruneVariables(original, stripped, undefined), undefined);
});

// ---------------------------------------------------------------------------
// 2. Fragments
// ---------------------------------------------------------------------------
test("an emptied fragment is removed together with its spreads", () => {
  const q = `query { brandNewRoot { items { id ...F } } }
    fragment F on Unknown { vatIdentificationNumberSk }`;
  const out = stripSkFields(q);
  assert.deepEqual(fragmentNames(out), []);
  assert.doesNotMatch(out, /\.\.\.F/);
  assert.match(out, /\bid\b/);
});

test("removing a spread cascades: a field left empty and a fragment left empty go too", () => {
  const q = `query { brandNewRoot { id partner { ...Outer } } }
    fragment Outer on Unknown { ...Inner }
    fragment Inner on Unknown { vatIdentificationNumberSk }`;
  const out = stripSkFields(q);
  assert.deepEqual(fragmentNames(out), []);
  assert.doesNotMatch(out, /partner/);
});

test("a fragment no longer reached from any operation is removed", () => {
  const vatPurposeName = [...SK_ONLY_FIELD_NAMES].find((n) => n === "vatPurpose");
  assert.ok(vatPurposeName, "vatPurpose is an SK-only name");
  const q = `query { brandNewRoot { id vatPurpose { ...G } } }
    fragment G on Unknown { code }`;
  const out = stripSkFields(q);
  assert.deepEqual(fragmentNames(out), []);
  assert.doesNotMatch(out, /vatPurpose/);
});

test("an operation emptied through its fragment fails with the readable message", () => {
  const q = `query { brandNewRoot { ...F } } fragment F on Unknown { vatIdentificationNumberSk }`;
  assert.throws(() => stripSkFields(q), { message: SK_ONLY_GENERIC_MESSAGE });
});

test("queries and mutations in src/graphql use no named fragments", async () => {
  for (const dir of ["graphql/queries", "graphql/mutations"]) {
    for (const file of fs.readdirSync(new URL(dir, dist)).filter((f) => f.endsWith(".js"))) {
      const mod = await import(new URL(`${dir}/${file}`, dist));
      for (const [name, value] of Object.entries(mod)) {
        if (typeof value !== "string" || !/^\s*(query|mutation)\b/.test(value)) continue;
        assert.deepEqual(fragmentNames(value), [], `${dir}/${file} ${name}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Neutral texts
// ---------------------------------------------------------------------------
test("legislation messages do not claim the agenda is the active one", () => {
  for (const text of [CZ_ONLY_GENERIC_MESSAGE, SK_ONLY_GENERIC_MESSAGE, ...CZ_ONLY_ROOT_FIELDS.values(), ...SK_ONLY_ROOT_FIELDS.values()]) {
    assert.doesNotMatch(text, /aktivní agenda/, text);
  }
});

// ---------------------------------------------------------------------------
// Client against a fake CZ agenda (rejects every SK-only field name)
// ---------------------------------------------------------------------------
const requests = [];

/** Names of the fields selected anywhere in a document (fragments included). */
function selectedFields(query) {
  const names = new Set();
  const walk = (sel) => {
    for (const s of sel?.selections ?? []) {
      if (s.kind === "Field") names.add(s.name.value);
      walk(s.selectionSet);
    }
  };
  for (const d of parse(query).definitions) walk(d.selectionSet);
  return names;
}

async function fakeFetch(url, init = {}) {
  if (String(url).includes("/connect/token")) {
    return Response.json({ access_token: "t", token_type: "Bearer", expires_in: 3600 });
  }
  const body = JSON.parse(init.body);
  requests.push(body);
  const fields = [...selectedFields(body.query)];
  const bad = fields.find((f) => SK_ONLY_FIELD_NAMES.has(f));
  if (bad) return Response.json({ errors: [{ message: SK_MSG(bad) }], data: null });
  // A real server rejects an unused variable — so does the fake.
  const used = new Set();
  visit(parse(body.query), { VariableDefinition: () => false, Variable: (v) => void used.add(v.name.value) });
  const unused = variableNames(body.query).find((name) => !used.has(name));
  if (unused) return Response.json({ errors: [{ message: `Variable $${unused} is never used` }], data: null });
  return Response.json({ data: { brandNewRoot: { id: 1 } } });
}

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
const tokens = { getToken: async () => "t" };
const client = new MoneyS3Client(config, tokens, { fetch: fakeFetch });

beforeEach(() => {
  requests.length = 0;
  setGlobalLegislation(undefined);
  setLegislation(AGENDA, undefined);
});

test("client: the CZ retry sends neither the unused variable definition nor its value", async () => {
  const q = `query Q($skip: Int, $flag: Boolean!) { brandNewRoot(skip: $skip) { id vatIdentificationNumberSk @include(if: $flag) } }`;
  await client.query(q, { skip: 0, flag: true });
  assert.equal(requests.length, 2);
  assert.deepEqual(variableNames(requests[1].query), ["skip"]);
  assert.deepEqual(requests[1].variables, { skip: 0 });

  // Known CZ: stripped up front, the variable is pruned on the first request.
  requests.length = 0;
  await client.query(q, { skip: 0, flag: true });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].variables, { skip: 0 });
});

test("client: a strip that empties the operation fails through formatError (with cause)", async () => {
  const q = `query { brandNewRoot { vatIdentificationNumberSk } }`;
  await assert.rejects(client.query(q), (error) => {
    assert.ok(error.message.startsWith(SK_ONLY_GENERIC_MESSAGE), error.message);
    assert.match(error.message, /Detail: GraphQL chyba: Member is available only for 'Sk' legislation/);
    assert.ok(error.cause && typeof error.cause === "object" && "response" in error.cause, "cause is the Money error");
    return true;
  });
  assert.equal(requests.length, 1);
});

// ---------------------------------------------------------------------------
// 4. Warning of the last-resort strip by name
// ---------------------------------------------------------------------------
test("client: the by-name retry records INCOMPLETE_DATA_WARNING, the type-aware one does not", async () => {
  // ICashVoucher.isSimplifiedTaxReceipt is valid on CZ; this fake (like a stale
  // map) rejects every SK-only name, so only the by-name retry gets through.
  const q = `query { cashVouchers(skip: 0, take: 1) { items { id isSimplifiedTaxReceipt } } }`;
  setLegislation(AGENDA, "CZ");
  const stale = await collectToolWarnings(() => client.query(q));
  assert.deepEqual(stale.warnings, [INCOMPLETE_DATA_WARNING]);
  assert.doesNotMatch(requests.at(-1).query, /isSimplifiedTaxReceipt/);

  // IReceivedInvoice.isSimplifiedTaxReceipt is SK-only: the type-aware retry suffices.
  setLegislation(AGENDA, undefined);
  requests.length = 0;
  const invoices = `query { receivedInvoices(skip: 0, take: 1) { items { id isSimplifiedTaxReceipt } } }`;
  const fine = await collectToolWarnings(() => client.query(invoices));
  assert.equal(requests.length, 2);
  assert.deepEqual(fine.warnings, []);
});

test("attachToolWarnings: JSON object gets `warning` first, other responses an extra text block", () => {
  const ok = attachToolWarnings(toolSuccess({ id: 1, warning: "jiné" }), ["A", "B"]);
  assert.equal(ok.content.length, 1);
  const data = JSON.parse(ok.content[0].text);
  assert.equal(Object.keys(data)[0], "warning");
  assert.equal(data.warning, "jiné A B");
  assert.equal(data.id, 1);

  const err = attachToolWarnings(toolError("x"), ["A"]);
  assert.equal(err.isError, true);
  assert.equal(err.content[0].text, "Chyba: x");
  assert.equal(err.content[1].text, "Upozornění: A");

  const list = attachToolWarnings(toolSuccess([1, 2]), ["A"]);
  assert.equal(list.content[1].text, "Upozornění: A");

  const none = toolSuccess({ id: 1 });
  assert.equal(attachToolWarnings(none, []), none);
});

test("defineTool puts warnings recorded during the call into the response; calls do not share them", async () => {
  const server = new McpServer({ name: "money-s3-test", version: "0" });
  defineTool(server, "get_warned", "Testovací nástroj", {}, async () => {
    addToolWarning(INCOMPLETE_DATA_WARNING);
    return toolSuccess({ id: 1 });
  });
  defineTool(server, "get_plain", "Testovací nástroj", {}, async () => toolSuccess({ id: 2 }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
  try {
    const [warned, plain] = await Promise.all([
      mcp.callTool({ name: "get_warned", arguments: {} }),
      mcp.callTool({ name: "get_plain", arguments: {} }),
    ]);
    assert.equal(JSON.parse(warned.content[0].text).warning, INCOMPLETE_DATA_WARNING);
    assert.equal(JSON.parse(plain.content[0].text).warning, undefined);
  } finally {
    await mcp.close();
  }
});
