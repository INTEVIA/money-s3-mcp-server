// CZ/SK legislation detection (issue #8). Runs the real MoneyS3Client and the
// real tool handlers from dist/ against a fake Money S3 that replaces global
// fetch. Nothing here talks to a real Money S3; all data is synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const dist = new URL("../dist/", import.meta.url);
const legislation = await import(new URL("helpers/legislation.js", dist));
const {
  classifyLegislationError,
  stripSkFields,
  stripCzFields,
  czOnlyRootMessage,
  setLegislation,
  getLegislation,
  setGlobalLegislation,
  SK_ONLY_FIELD_NAMES,
  CZ_ONLY_FIELD_NAMES,
  CZ_ONLY_ROOT_FIELDS,
} = legislation;
// This file's fake rejects by field name (the queries below use root fields
// unknown to the schema map, where the client also falls back to names).
// Type-aware stripping is covered by test/sk-fields-by-type.test.mjs.
const { MoneyS3Client } = await import(new URL("graphql/client.js", dist));
const { OAuthManager } = await import(new URL("auth/oauth.js", dist));
const { registerEmployeeTools } = await import(new URL("tools/employees.js", dist));
const { registerCompanyTools } = await import(new URL("tools/companies.js", dist));

const AGENDA = "00000000-0000-4000-8000-0000000000aa";
const SK_MSG = (f) => `Member is available only for 'Sk' legislation: ${f}`;
const CZ_MSG = (f) => `Member is available only for 'Cz' legislation: ${f}`;

/** Names of the fields selected anywhere in a document. */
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
const hasSkField = (q) => [...selectedFields(q)].some((f) => SK_ONLY_FIELD_NAMES.has(f));

// ---------------------------------------------------------------------------
// Fake Money S3
// ---------------------------------------------------------------------------
const fake = {
  /** "SK" agenda rejects CZ-only fields, "CZ" agenda rejects SK-only fields. */
  legislation: "SK",
  requests: [],
  tokenRequests: 0,
  /** Queue of one-shot responders; each returns a Response or undefined. */
  script: [],
};

function gqlError(message, status = 200) {
  return Response.json({ errors: [{ message }], data: null }, { status });
}

/** Minimal synthetic data: every root field answers an empty-ish collection. */
function okResponse(query) {
  const data = {};
  for (const d of parse(query).definitions) {
    for (const s of d.selectionSet?.selections ?? []) {
      if (s.kind === "Field") data[s.alias?.value ?? s.name.value] = { totalCount: 1, items: [{ id: 1 }] };
    }
  }
  return Response.json({ data });
}

const originalFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes("/connect/token")) {
      fake.tokenRequests += 1;
      return Response.json({ access_token: `t${fake.tokenRequests}`, token_type: "Bearer", expires_in: 3600 });
    }
    const body = JSON.parse(init.body);
    const req = { query: body.query, headers: Object.fromEntries(new Headers(init.headers).entries()) };
    fake.requests.push(req);
    const scripted = fake.script.shift();
    const custom = scripted?.(req);
    if (custom) return custom;
    const fields = selectedFields(body.query);
    if (fake.legislation === "CZ") {
      const sk = [...fields].find((f) => SK_ONLY_FIELD_NAMES.has(f));
      if (sk) return gqlError(SK_MSG(sk));
    } else {
      // CZ-only: root employmentCode and nested idReport. Nested employmentCode
      // (employment periods) is fine on SK agendas.
      const root = parse(body.query).definitions[0].selectionSet.selections.map((s) => s.name.value);
      const cz = root.find((f) => CZ_ONLY_ROOT_FIELDS.has(f)) ?? [...fields].find((f) => CZ_ONLY_FIELD_NAMES.has(f));
      if (cz) return gqlError(CZ_MSG(cz));
    }
    return okResponse(body.query);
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

let m3;
let mcp;
before(async () => {
  m3 = new MoneyS3Client(config, new OAuthManager(config));
  const server = new McpServer({ name: "money-s3-test", version: "0" });
  registerEmployeeTools(server, m3);
  registerCompanyTools(server, m3);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
});
after(() => mcp?.close());

beforeEach(() => {
  fake.requests.length = 0;
  fake.script.length = 0;
  fake.legislation = "SK";
  setGlobalLegislation(undefined);
  setLegislation(AGENDA, undefined);
});

const COMPANY_QUERY = `query { companies { items { id name vatIdentificationNumberSk } } }`;
const call = (name, args = {}) => mcp.callTool({ name, arguments: args });

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------
test("classifyLegislationError distinguishes SK-only, CZ-only and unrelated errors", () => {
  const resp = (message) => ({ response: { errors: [{ message }] }, message: "x" });
  assert.equal(classifyLegislationError(resp(SK_MSG("vatPurpose"))), "SK_ONLY");
  assert.equal(classifyLegislationError(resp("Member is available only for Sk legislation")), "SK_ONLY");
  assert.equal(classifyLegislationError(resp(CZ_MSG("employmentCode"))), "CZ_ONLY");
  assert.equal(classifyLegislationError(resp("Invalid legislation settings of the agenda")), null);
  assert.equal(classifyLegislationError(new Error("legislation changed in 2024")), null);
  assert.equal(classifyLegislationError(undefined), null);
  assert.equal(classifyLegislationError(resp(CZ_MSG("idReport"))), "CZ_ONLY");
  assert.equal(classifyLegislationError(resp(SK_MSG("insured"))), "SK_ONLY");
  assert.equal(legislation.isLegislationError, undefined, "replaced by classifyLegislationError (#30)");
});

test("stripCzFields drops nested idReport but keeps nested employmentCode", () => {
  const q = `query { employee { items { id idReport employmentRelationshipTimePeriods { employmentCode { code } } } } }`;
  const out = stripCzFields(q);
  assert.doesNotMatch(out, /idReport/);
  assert.match(out, /employmentCode/);
  assert.equal(czOnlyRootMessage(q), undefined);
  assert.match(czOnlyRootMessage("query { employmentCode { items { code } } }"), /českou legislativou/);
});

test("stripSkFields removes scalar and nested SK fields and keeps the document valid", () => {
  const q = `query { companies { items {
    id
    vatIdentificationNumberSk
    vatPurpose { shortCut name }
    partnerAddress { vatIdentificationNumberSk }
    name
  } } }`;
  const out = stripSkFields(q);
  assert.doesNotThrow(() => parse(out));
  assert.doesNotMatch(out, /vatIdentificationNumberSk|vatPurpose|partnerAddress/);
  assert.match(out, /\bname\b/);
  assert.throws(() => stripSkFields("query { vatPurposes { items { shortCut } } }"), /slovenskou legislativou/);
});

// ---------------------------------------------------------------------------
// Client behaviour against the fake
// ---------------------------------------------------------------------------
test("SK agenda + CZ-only root query: readable Czech error, cache unchanged, SK fields kept afterwards", async () => {
  const r = await call("list_employment_codes", {});
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Číselník kódů zaměstnání.*českou legislativou.*slovenská \(SK\)/);
  assert.equal(fake.requests.length, 1, "no retry for a CZ-only root query");
  assert.equal(getLegislation(AGENDA), undefined, "CZ-only error must not change the cache");

  fake.requests.length = 0;
  await m3.query(COMPANY_QUERY);
  assert.equal(fake.requests.length, 1);
  assert.ok(hasSkField(fake.requests[0].query), "next query still carries SK fields");
});

test("SK agenda + nested CZ-only field: retried without it, cache unchanged", async () => {
  const q = `query { employee { items { id idReport vatIdentificationNumberSk } } }`;
  await m3.query(q);
  assert.equal(fake.requests.length, 2);
  assert.match(fake.requests[0].query, /idReport/);
  assert.doesNotMatch(fake.requests[1].query, /idReport/);
  assert.match(fake.requests[1].query, /vatIdentificationNumberSk/);
  assert.equal(getLegislation(AGENDA), undefined);
});

test("known SK agenda: CZ-only root query is refused without a request", async () => {
  setLegislation(AGENDA, "SK");
  const r = await call("list_employment_codes", {});
  assert.ok(r.isError);
  assert.match(r.content[0].text, /českou legislativou/);
  assert.equal(fake.requests.length, 0);
});

test("CZ agenda: detected on the SK-only error, cached only after the retry succeeds", async () => {
  fake.legislation = "CZ";
  await m3.query(COMPANY_QUERY);
  assert.equal(fake.requests.length, 2);
  assert.ok(hasSkField(fake.requests[0].query));
  assert.ok(!hasSkField(fake.requests[1].query));
  assert.equal(getLegislation(AGENDA), "CZ");

  fake.requests.length = 0;
  await m3.query(COMPANY_QUERY);
  assert.equal(fake.requests.length, 1, "stripped right away, no wasted round trip");
});

test("detection is cached for the agenda the request went to, not the session's active agenda", async () => {
  const OTHER = "00000000-0000-4000-8000-0000000000bb";
  setLegislation(OTHER, undefined);
  fake.legislation = "CZ";
  await m3.query(COMPANY_QUERY, undefined, { agendaGuid: OTHER });
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.requests[1].headers.agendaid, OTHER, "retry stays on the pinned agenda");
  assert.equal(getLegislation(OTHER), "CZ");
  assert.equal(getLegislation(AGENDA), undefined, "active agenda of the session is untouched");
  setLegislation(OTHER, undefined);
});

test("SK-only error whose stripped retry fails does not cache CZ and is formatted", async () => {
  fake.legislation = "CZ";
  fake.script.push(undefined, () => gqlError("Some other failure"));
  await assert.rejects(m3.query(COMPANY_QUERY), (e) => {
    assert.equal(e.message, "GraphQL chyba: Some other failure");
    return true;
  });
  assert.equal(fake.requests.length, 2);
  assert.equal(getLegislation(AGENDA), undefined);
});

test("401 → token refresh → SK-only error → CZ detection and successful retry", async () => {
  fake.legislation = "CZ";
  const tokensBefore = fake.tokenRequests;
  fake.script.push(() => gqlError("Unauthorized", 401));
  await m3.query(COMPANY_QUERY);
  assert.equal(fake.requests.length, 3);
  assert.ok(hasSkField(fake.requests[1].query), "same document after token refresh");
  assert.ok(!hasSkField(fake.requests[2].query), "then retried without SK fields");
  assert.ok(fake.tokenRequests > tokensBefore, "token was refreshed");
  assert.equal(getLegislation(AGENDA), "CZ");
});

test("repeated 401 is retried once and the error is formatted", async () => {
  fake.script.push(() => gqlError("Unauthorized", 401), () => gqlError("Unauthorized", 401));
  await assert.rejects(m3.query(COMPANY_QUERY), /^Error: GraphQL chyba: Unauthorized$/);
  assert.equal(fake.requests.length, 2);
});

test("an unrelated error mentioning 'legislation' leaves the cache alone and is not retried", async () => {
  fake.script.push(() => gqlError("Agenda legislation could not be loaded"));
  await assert.rejects(m3.query(COMPANY_QUERY), /GraphQL chyba: Agenda legislation could not be loaded/);
  assert.equal(fake.requests.length, 1);
  assert.equal(getLegislation(AGENDA), undefined);
});

test("SK-only error that stripping cannot fix (e.g. a mutation) is not retried", async () => {
  fake.script.push(() => gqlError(SK_MSG("vatMode")));
  const mutation = `mutation { createCompany(input: { name: "X" }) { guid isSuccess } }`;
  await assert.rejects(m3.mutate(mutation), /GraphQL chyba: Member is available only for 'Sk' legislation/);
  assert.equal(fake.requests.length, 1);
  assert.equal(getLegislation(AGENDA), undefined);
});

// ---------------------------------------------------------------------------
// Generated field map vs. schema
// ---------------------------------------------------------------------------
test("sk-fields.generated.ts matches @legislationDirective in the schema", () => {
  const path = process.env.MONEY_S3_SCHEMA ?? fileURLToPath(new URL("../docs/schema.graphql", import.meta.url));
  const sdl = fs.readFileSync(path, "utf8");
  // docs/schema.graphql is the SDL of a live S3Api with @legislationDirective
  // (npm run introspect); MONEY_S3_SCHEMA can point at a newer one. A schema
  // without the directives would make the comparison meaningless, so it fails
  // loudly.
  assert.match(sdl, /@legislationDirective\(\s*legislationType:\s*(SK|CZ)/, "schema carries no @legislationDirective on fields");
  const script = fileURLToPath(new URL("../scripts/generate-sk-fields.mjs", import.meta.url));
  const res = spawnSync(process.execPath, [script, path, "--check"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  // Root queries with a specific Czech message must really be restricted.
  const doc = parse(sdl);
  const root = { SK: new Set(), CZ: new Set() };
  for (const def of doc.definitions) {
    if (def.kind !== "ObjectTypeDefinition" || def.name.value !== "Query") continue;
    for (const field of def.fields ?? []) {
      for (const d of field.directives ?? []) {
        if (d.name.value !== "legislationDirective") continue;
        const value = d.arguments?.find((a) => a.name.value === "legislationType")?.value?.value;
        if (value === "SK" || value === "CZ") root[value].add(field.name.value);
      }
    }
  }
  for (const name of CZ_ONLY_ROOT_FIELDS.keys()) assert.ok(root.CZ.has(name), `${name} is not CZ-only in the schema`);
  for (const name of legislation.SK_ONLY_ROOT_FIELDS.keys()) assert.ok(root.SK.has(name), `${name} is not SK-only in the schema`);
});
