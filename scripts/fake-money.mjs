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
import fs from "node:fs";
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

const typeResolver = (value, _ctx, _info, abstractType) => {
  if (!isAbstractType(abstractType)) return undefined;
  const possible = schema.getPossibleTypes(abstractType).map((t) => t.name);
  // A recorded value names its concrete type (test/recordings/).
  return value && possible.includes(value.__typename) ? value.__typename : possible[0];
};

/**
 * Data Money really returned (#78): per root field of the query type, the
 * items of the first recorded response with items, from test/recordings/*.json
 * (live recordings from the TEST agenda, anonymized with the structure kept).
 */
let recordedRoots;
export function recordedData() {
  if (recordedRoots) return recordedRoots;
  recordedRoots = new Map();
  const dir = new URL("../test/recordings/", import.meta.url);
  if (!fs.existsSync(dir)) return recordedRoots;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const rec = JSON.parse(fs.readFileSync(new URL(file, dir), "utf8"));
    for (const step of rec.steps) {
      for (const e of step.exchanges) {
        if (!/^\s*query\b/.test(e.query) || e.response?.errors) continue;
        for (const [root, value] of Object.entries(e.response?.data ?? {})) {
          if (recordedRoots.has(root) || !value || typeof value !== "object") continue;
          if (Array.isArray(value.items) && value.items.length > 0 && value.items.every((i) => i !== null)) recordedRoots.set(root, value);
        }
      }
    }
  }
  return recordedRoots;
}

/** Root fields of `query` with recorded data (the recorded collection as the root value). */
function recordedOverrides(query) {
  const data = recordedData();
  const op = parse(query).definitions.find((d) => d.kind === "OperationDefinition");
  if (op?.operation !== "query") return {};
  const out = {};
  for (const sel of op.selectionSet.selections) {
    if (sel.kind === "Field" && data.has(sel.name.value)) out[sel.alias?.value ?? sel.name.value] = data.get(sel.name.value);
  }
  return out;
}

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
 * target year. Read-before-delete lookups (`query LookupDelete_<root>`, see
 * src/graphql/queries/delete-lookups.ts, #16) are answered the same way; their
 * year filter (if any) wins over 2026, so a delete without `year` finds the
 * record in the agenda's synthetic current year. Document-number checks of
 * create_* (`query CreateNumberCheck_<root>`, #64) and key checks of the other
 * create_* (`query CreateKeyCheck_<root>`, #69) find nothing.
 */
function lookupOverrides(query, variables) {
  // Document-number checks of create_* (`query CreateNumberCheck_<root>`,
  // src/graphql/queries/create-lookups.ts, #64): the number is free, so a
  // create with all arguments goes through. Key checks of the other create_*
  // (`query CreateKeyCheck_<root>`, #69) find nothing either.
  // Articles referenced by GUID in a write (#24): every requested article exists and
  // has a catalogue number, so Money could pair it.
  if (/query\s+ArticlePairingKeys\b/.test(query)) {
    const guids = variables?.where?.guid?.in ?? [];
    return {
      articles: {
        totalCount: guids.length,
        items: guids.map((guid, i) => ({ guid, catalogue: `KAT-${i + 1}`, barCode: "", plu: "" })),
      },
    };
  }
  const free = /query\s+Create(?:Number|Key)Check_(\w+)/.exec(query);
  if (free) return { [free[1]]: { totalCount: 0, items: [] } };
  const match = /query\s+Lookup(?:Delete)?_(\w+)/.exec(query);
  if (!match) return {};
  const blocks = /query\s+Lookup_/.test(query) ? (PLAIN_BLOCKS[match[1]] ?? {}) : {};
  // An article has a catalogue number: Money pairs update_article by it, not by GUID (#24).
  if (match[1] === "articles") blocks.catalogue ??= "KAT-1";
  return { [match[1]]: { totalCount: 1, items: [{ year: 2026, ...blocks, ...eqValues(variables?.where) }] } };
}

/**
 * Blocks of the record an update lookup reads (#72, src/helpers/replaced-blocks.ts):
 * a plain document — an invoice with one non-stock item and no deduction of an
 * advance, accounting documents without the read-only item lists, order and
 * stock-taking documents without items — so the update guard can send its
 * blocks back. Everything not listed is mocked as usual.
 */
const PLAIN_INVOICE_ITEM = {
  type: "NORMAL", description: "X", amount: 2, unitPriceHc: 100, unitPrice: 4, vatRate: 21, priceType: "WITHOUT_VAT",
  discountPercentage: 5, sequence: 1, stockItem: null, depositItem: null, countryOfOrigin: null, transactionType: "",
  isCosts: false, isUserPrice: false, isNotDepositRateDifference: false, docIdDepositRateDifference: 0,
  vatSpecialRegime: "USED_GOODS", warrantyType: "MONTHS", warranty: 12, dateOfExpiration: "2026-03-01",
  dateOfPurchase: "2026-01-02", reverseChargeCode: { code: "1" },
};
// No accounting lines: the generic calls also change the předkontace, which refuses kept lines
// (test/replaced-blocks.test.mjs validates sent-back lines against the schema).
const POSTED = {
  normalItems: [], attachedDocuments: [], isNotAccounting: false,
  vatRateSummaryHc: [{ vatRate: 21, totalWithoutVat: 100, totalVat: 21 }], accountingItemsAcc: [],
};
const NO_EXTRA = { attachedDocuments: [], userFields: [], paymentMeans: [] };
const PLAIN_BLOCKS = {
  issuedInvoices: { items: [PLAIN_INVOICE_ITEM], proformaItems: [], ...NO_EXTRA },
  receivedInvoices: { items: [PLAIN_INVOICE_ITEM], proformaItems: [], ...NO_EXTRA },
  bankStatements: { normalItems: [], accountingItemsAcc: [], accountingItemsTr: [], attachedDocuments: [] },
  cashVouchers: {
    normalItems: [{ sequence: 1, description: "X", amount: 1, unitPriceHc: 10, priceType: "WITH_VAT", vatRate: 21, reverseChargeCode: "" }],
    accountingItemsAcc: [],
    accountingItemsTr: [],
    attachedDocuments: [],
  },
  liabilities: POSTED,
  receivables: POSTED,
  internalDocuments: POSTED,
  stockTakingDocuments: { items: [] },
  receivedOrders: { items: [] },
  issuedOrders: { items: [] },
  receivedOffers: { items: [] },
  issuedOffers: { items: [] },
  receivedInquiries: { items: [] },
  issuedInquiries: { items: [] },
};

/**
 * The get_* tools with a `year` parameter (#60): a key given with `year` that
 * misses is read once more by the derived query `OtherYears_<root>`
 * (otherYearsQuery() in src/helpers/document-detail.ts, #59).
 */
export function toolsWithOtherYearsHint(tools) {
  return tools.filter((t) => t.name.startsWith("get_") && t.inputSchema.properties?.year !== undefined);
}

/**
 * Call `tool` with `args` (incl. `year`) while every detail query answers with
 * an empty collection, so the key misses and the tool sends its
 * `OtherYears_<root>` query (answered by the default fake). Returns the result,
 * the requests of the call and the problems: no / more than one OtherYears
 * request, a request invalid against docs/schema.graphql (document, variables,
 * deprecated), and a refusal that is not „… nalezen(a).“ (#60). The derived
 * query is not a static document of src/graphql, so only this call puts it
 * under the contract check.
 */
export async function callWithOtherYearsMiss(fake, tool, args) {
  fake.requests.length = 0;
  const previous = fake.respond;
  fake.respond = (req) => {
    if (/OtherYears_/.test(req.query)) return undefined;
    const doc = parse(req.query);
    // CZ agenda: SK-only fields still get the legislation error of the default
    if (fake.legislation === "CZ" && skOnlyFields(doc).length) return undefined;
    if (validateRequest(req.query, req.variables).errors.length) return undefined;
    const op = doc.definitions.find((d) => d.kind === "OperationDefinition");
    const empty = {};
    for (const sel of op?.selectionSet.selections ?? []) {
      if (sel.kind === "Field") empty[sel.name.value] = { totalCount: 0, items: [] };
    }
    return defaultResponse(req.query, req.variables, empty);
  };
  let result;
  try {
    result = await fake.call(tool.name, args);
  } finally {
    fake.respond = previous;
  }
  const requests = fake.requests.filter((req) => !req.rejectedAsSk);
  const problems = [];
  const hint = requests.filter((req) => /OtherYears_/.test(req.query));
  if (hint.length !== 1) problems.push(`expected one OtherYears_ request, got ${hint.length}`);
  for (const req of requests) {
    const { errors, deprecated } = validateRequest(req.query, req.variables);
    problems.push(...errors, ...deprecated);
  }
  const text = result.content?.[0]?.text ?? "";
  if (!result.isError || !/nalezena?\.( |$)/.test(text)) problems.push(`expected „… nalezen.“ refusal, got: ${text}`);
  if (/nepodařilo ověřit/.test(text)) problems.push(`the other years were not checked: ${text}`);
  return { result, requests, problems };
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
 *   recorded    — answer queries with the data Money really returned
 *                 (test/recordings/, anonymized) instead of synthetic
 *                 placeholders; roots never recorded stay synthetic
 */
export async function startFake({ dist = new URL("../dist/", import.meta.url), legislation = "SK", config = {}, recorded = false } = {}) {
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
    const overrides = lookupOverrides(body.query, body.variables);
    return defaultResponse(body.query, body.variables, recorded ? { ...recordedOverrides(body.query), ...overrides } : overrides);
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
