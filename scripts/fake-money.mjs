// Fake Money S3 transport for the tests and the contract check.
//
// Replaces global fetch, answers the OAuth token endpoint and the GraphQL
// endpoint with synthetic data and records every GraphQL request. Responses are
// produced by *executing* the request against docs/schema.graphql with mock
// resolvers, so every answer has the exact shape the schema promises (and an
// invalid request or variable gets a real GraphQL error back). The tools are the
// real handlers from dist/, connected to an MCP client in memory.
//
// Nothing here talks to a real Money S3; all data is synthetic.
// Adapted from hlebtkachenko/moneys3-mcp, MIT (scripts/fake-money.mjs).
import {
  GraphQLEnumType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLScalarType,
  execute,
  isAbstractType,
  parse,
} from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { schema, skOnlyFields, validateRequest } from "./contract-lib.mjs";

export const AGENDA = "00000000-0000-4000-8000-0000000000aa";
export const IMPORT_GUID = "00000000-0000-4000-8000-0000000000bb";
export const TOKEN = "synthetic-token";

const SCALAR_SAMPLES = {
  String: "X",
  ID: "1",
  Int: 1,
  Float: 1.5,
  Boolean: false,
  UUID: "00000000-0000-4000-8000-0000000000cc",
  Date: "2026-01-15",
  DateTime: "2026-01-15T00:00:00.000+01:00",
  TimeOnly: "08:00:00",
  Decimal: 1,
  Long: 1,
  ByteArray: "",
};

// Field-name overrides so the happy path of the tools completes: mutations are
// accepted, imports finish, totals are consistent.
const FIELD_SAMPLES = { isSuccess: true, state: "OK", totalCount: 1, isDeleted: false, guid: IMPORT_GUID };

function mockValue(type, fieldName) {
  if (type instanceof GraphQLNonNull) return mockValue(type.ofType, fieldName);
  if (type instanceof GraphQLList) return [mockValue(type.ofType, fieldName)];
  if (fieldName in FIELD_SAMPLES) {
    const v = FIELD_SAMPLES[fieldName];
    if (type instanceof GraphQLEnumType ? type.getValue(v) : true) return v;
  }
  if (type instanceof GraphQLEnumType) return type.getValues()[0].value;
  if (type instanceof GraphQLScalarType) return SCALAR_SAMPLES[type.name] ?? "X";
  return {}; // object, interface, union — resolved field by field
}

const fieldResolver = (source, _args, _ctx, info) =>
  source && Object.prototype.hasOwnProperty.call(source, info.fieldName)
    ? source[info.fieldName]
    : mockValue(info.returnType, info.fieldName);

const typeResolver = (_value, _ctx, _info, abstractType) =>
  isAbstractType(abstractType) ? schema.getPossibleTypes(abstractType)[0].name : undefined;

/**
 * Default answer: execute the request against the schema with mock resolvers.
 * `overrides` maps root field names to raw values (merged before mocking).
 */
export function defaultResponse(query, variables, overrides = {}) {
  const result = execute({
    schema,
    document: parse(query),
    variableValues: variables ?? {},
    rootValue: overrides,
    fieldResolver,
    typeResolver,
  });
  return Response.json(JSON.parse(JSON.stringify(result)));
}

/**
 * Scalar `eq` values of a `where` filter, flattened over `or` / `and`
 * (nested object filters such as `article: { id: … }` are skipped).
 */
function eqValues(where, out = {}) {
  if (!where || typeof where !== "object") return out;
  for (const [key, value] of Object.entries(where)) {
    if ((key === "or" || key === "and") && Array.isArray(value)) {
      for (const branch of value) eqValues(branch, out);
    } else if (value && typeof value === "object" && "eq" in value && typeof value.eq !== "object") {
      out[key] = value.eq;
    }
  }
  return out;
}

/**
 * Read-before-write lookups of update tools (`query Lookup_<root>`, see
 * src/graphql/queries/lookups.ts): answer with exactly one live record that
 * carries the key values from `where`, so the guard lets the update through.
 * Fields the item type does not have are ignored by the mock resolvers. The
 * record lives in the synthetic accounting year 2026 — the year the generated
 * tool arguments use — so year-scoped codebook updates (#11) find it in the
 * target year.
 */
function lookupOverrides(query, variables) {
  const match = /query\s+Lookup_(\w+)/.exec(query);
  if (!match) return {};
  return { [match[1]]: { totalCount: 1, items: [{ year: 2026, ...eqValues(variables?.where) }] } };
}

/** GraphQL error response in the shape Hot Chocolate returns it. */
export function errorResponse(message, status = 200) {
  return Response.json({ errors: [{ message }], data: null }, { status });
}

/**
 * Start a fake Money S3 and an in-memory MCP client with every tool registered.
 *
 * Options:
 *   legislation — "SK" (default; accepts SK-only fields) or "CZ" (answers any
 *                 request that selects an SK-only field with the legislation
 *                 error Money S3 returns on Czech agendas)
 *   config      — overrides of the client config
 */
export async function startFake({ dist = new URL("../dist/", import.meta.url), legislation = "SK", config = {} } = {}) {
  const requests = [];
  const tokenRequests = [];
  const fake = {
    requests,
    tokenRequests,
    legislation,
    /** Replace to answer differently; return undefined to fall back to the default. */
    respond: () => undefined,
  };

  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes("/connect/token")) {
      tokenRequests.push({ url: href, body: String(init.body) });
      return Response.json({ access_token: TOKEN, token_type: "Bearer", expires_in: 3600 });
    }
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = JSON.parse(init.body);
    const req = { url: href, method: init.method, headers, query: body.query, variables: body.variables ?? {} };
    requests.push(req);
    const custom = await fake.respond(req);
    if (custom) return custom;
    if (fake.legislation === "CZ") {
      const sk = skOnlyFields(parse(body.query));
      if (sk.length) {
        req.rejectedAsSk = true;
        return errorResponse(`Member is available only for 'Sk' legislation: ${sk[0]}`);
      }
    }
    // Invalid requests get a GraphQL error back, like the real API would.
    const { errors } = validateRequest(body.query, body.variables);
    if (errors.length) return errorResponse(errors.join("; "));
    return defaultResponse(body.query, body.variables, lookupOverrides(body.query, body.variables));
  };

  const { MoneyS3Client } = await import(new URL("graphql/client.js", dist));
  const { OAuthManager } = await import(new URL("auth/oauth.js", dist));
  const clientConfig = {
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
    ...config,
  };
  const m3 = new MoneyS3Client(clientConfig, new OAuthManager(clientConfig));

  // Build the server exactly as production does (all tools via defineTool/registerTool).
  const { createMcpServer } = await import(new URL("server.js", dist));
  const server = createMcpServer(m3);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);

  fake.client = client;
  fake.m3 = m3;
  fake.dist = dist;
  fake.call = (name, args = {}) => client.callTool({ name, arguments: args });
  fake.close = () => client.close();
  return fake;
}
