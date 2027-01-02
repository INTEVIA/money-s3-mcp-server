// Contract helpers shared by scripts/check-contract.mjs and the tests in test/.
//
// Validates GraphQL documents *and their variables* against docs/schema.graphql
// (full SDL of a live Money S3 S3Api, see `npm run introspect`), finds fields
// that only Slovak agendas accept, and samples tool arguments from the tools'
// JSON input schemas.
//
// Adapted from hlebtkachenko/moneys3-mcp, MIT (scripts/contract-lib.mjs).
// Differences: our tools send GraphQL *variables* (not inline literals), so the
// variables are coerced against the operation's variable definitions too — this
// is where wrong input-type fields and enum values show up.
import fs from "node:fs";
import {
  GraphQLInterfaceType,
  GraphQLObjectType,
  GraphQLScalarType,
  Kind,
  NoDeprecatedCustomRule,
  TypeInfo,
  buildSchema,
  getNamedType,
  getVariableValues,
  isEnumType,
  parse,
  validate as validateDocument,
  visit,
  visitWithTypeInfo,
} from "graphql";

export const SCHEMA_URL = new URL("../docs/schema.graphql", import.meta.url);

export const schema = buildSchema(fs.readFileSync(SCHEMA_URL, "utf8"));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

// SDL custom scalars accept any value by default. Pin the ones our tools send
// to what Money S3 (Hot Chocolate) accepts, so e.g. a number sent as a string,
// a malformed GUID or a "15.1.2026" date fails here instead of in production.
const SCALARS = {
  UUID: { kinds: [Kind.STRING], check: (v) => typeof v === "string" && UUID_RE.test(v) },
  Date: { kinds: [Kind.STRING], check: (v) => typeof v === "string" && DATE_RE.test(v) },
  DateTime: { kinds: [Kind.STRING], check: (v) => typeof v === "string" && DATETIME_RE.test(v) },
  TimeOnly: { kinds: [Kind.STRING], check: (v) => typeof v === "string" },
  ByteArray: { kinds: [Kind.STRING], check: (v) => typeof v === "string" },
  Decimal: { kinds: [Kind.INT, Kind.FLOAT], check: (v) => typeof v === "number" && Number.isFinite(v) },
  Long: { kinds: [Kind.INT], check: (v) => Number.isInteger(v) },
};
for (const [name, { kinds, check }] of Object.entries(SCALARS)) {
  const type = schema.getType(name);
  if (!(type instanceof GraphQLScalarType)) continue;
  type.parseLiteral = (ast) => {
    if (!kinds.includes(ast.kind)) throw new TypeError(`${ast.kind} literal is not a valid ${name}`);
    const value = ast.kind === Kind.STRING ? ast.value : Number(ast.value);
    if (!check(value)) throw new TypeError(`${JSON.stringify(value)} is not a valid ${name}`);
    return value;
  };
  type.parseValue = (value) => {
    if (!check(value)) throw new TypeError(`${JSON.stringify(value)} is not a valid ${name}`);
    return value;
  };
}

// Fields marked @legislationDirective(legislationType: SK) fail at runtime on
// Czech agendas ("Member is available only for 'Sk' legislation").
const isSkOnly = (def) =>
  def?.astNode?.directives?.some(
    (d) => d.name.value === "legislationDirective" && d.arguments.some((a) => a.value.value === "SK"),
  ) ?? false;

/** Output field names that are SK-legislation only somewhere in the schema. */
export const SK_ONLY_FIELD_NAMES = new Set();
for (const type of Object.values(schema.getTypeMap())) {
  if (type.name.startsWith("__")) continue;
  if (!(type instanceof GraphQLObjectType || type instanceof GraphQLInterfaceType)) continue;
  for (const field of Object.values(type.getFields())) {
    if (isSkOnly(field)) SK_ONLY_FIELD_NAMES.add(field.name);
  }
}

/** Field paths of a document that only Slovak agendas accept. */
export function skOnlyFields(doc) {
  const typeInfo = new TypeInfo(schema);
  const found = [];
  visit(
    doc,
    visitWithTypeInfo(typeInfo, {
      Field(node) {
        if (isSkOnly(typeInfo.getFieldDef())) found.push(`${typeInfo.getParentType()}.${node.name.value}`);
      },
      ObjectField(node) {
        const parent = getNamedType(typeInfo.getParentInputType());
        if (isSkOnly(parent?.getFields?.()[node.name.value])) found.push(`${parent}.${node.name.value}`);
      },
    }),
  );
  return found;
}

/** SK-only input fields reached through a variable value (walks the coerced input). */
function skOnlyInputs(type, value, path, out) {
  if (value === null || value === undefined) return;
  const named = getNamedType(type);
  if (Array.isArray(value)) {
    for (const v of value) skOnlyInputs(named, v, path, out);
    return;
  }
  if (typeof named?.getFields !== "function" || typeof value !== "object") return;
  const fields = named.getFields();
  for (const [key, v] of Object.entries(value)) {
    const field = fields[key];
    if (!field) continue;
    if (isSkOnly(field)) out.push(`${named}.${key} (${path})`);
    skOnlyInputs(field.type, v, `${path}.${key}`, out);
  }
}

/**
 * Deprecated input fields and enum values reached through a variable value
 * (#21, #40). `value` is the coerced variable (enum values are internal values).
 * Exported for the tests, which run it against a small schema of their own —
 * the production schema has no deprecated enum value today.
 */
export function deprecatedInputs(type, value, path, out) {
  if (value === null || value === undefined) return;
  const named = getNamedType(type);
  if (Array.isArray(value)) {
    for (const v of value) deprecatedInputs(named, v, path, out);
    return;
  }
  if (isEnumType(named)) {
    const enumValue = named.getValues().find((v) => v.value === value);
    if (enumValue?.deprecationReason != null) {
      out.push(`${named}.${enumValue.name} (${path}) is deprecated: ${enumValue.deprecationReason}`);
    }
    return;
  }
  if (typeof named?.getFields !== "function" || typeof value !== "object") return;
  const fields = named.getFields();
  for (const [key, v] of Object.entries(value)) {
    const field = fields[key];
    if (!field) continue;
    if (field.deprecationReason != null) out.push(`${named}.${key} (${path}) is deprecated: ${field.deprecationReason}`);
    deprecatedInputs(field.type, v, `${path}.${key}`, out);
  }
}

/**
 * Deprecated fields, arguments and enum values used by the document itself
 * (graphql's NoDeprecatedCustomRule) — the project never uses deprecated schema
 * members (CLAUDE.md §8, #21).
 */
export function deprecatedInDocument(doc) {
  return validateDocument(schema, doc, [NoDeprecatedCustomRule]).map((e) => e.message);
}

/**
 * Validate one request. Returns
 *   errors — GraphQL validation errors of the document and coercion errors of
 *            the variables against the operation's variable definitions,
 *   skOnly — fields and input fields (in the document or in the variables)
 *            that work only on Slovak agendas,
 *   deprecated — deprecated schema members used by the document or reached
 *            through the variables.
 * Syntax errors throw.
 */
export function validateRequest(query, variables = {}) {
  const doc = parse(query);
  const errors = validateDocument(schema, doc).map((e) => e.message);
  if (errors.length) return { errors, skOnly: [], deprecated: [] };
  const deprecated = deprecatedInDocument(doc);
  const op = doc.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION);
  const coerced = getVariableValues(schema, op.variableDefinitions ?? [], variables ?? {});
  if (coerced.errors) return { errors: coerced.errors.map((e) => e.message), skOnly: [], deprecated };
  const skOnly = skOnlyFields(doc);
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    const type = schema.getType(getNamedTypeName(def.type));
    skOnlyInputs(type, coerced.coerced[name], `$${name}`, skOnly);
    deprecatedInputs(type, coerced.coerced[name], `$${name}`, deprecated);
  }
  return { errors, skOnly, deprecated };
}

function getNamedTypeName(typeNode) {
  return typeNode.kind === Kind.NAMED_TYPE ? typeNode.name.value : getNamedTypeName(typeNode.type);
}

/**
 * Known contract gaps: tool arguments that still send something the schema does
 * not accept and are tracked in a separate issue. The contract check leaves these
 * arguments out of its sampled calls (and lists them), and verifies that each
 * entry still names an existing argument, so the list cannot go stale silently.
 * Remove an entry together with the fix.
 */
export const KNOWN_CONTRACT_GAPS = [
  // (empty) partnerIco on order documents was fixed in #15 (!18): IČO →
  // company.id lookup + optional partnerName filter.
];

/** Arguments of a tool excluded by KNOWN_CONTRACT_GAPS. */
export function knownGapArguments(toolName) {
  return KNOWN_CONTRACT_GAPS.filter((g) => g.tools.includes(toolName)).map((g) => g.argument);
}

/** Tools that exist for Slovak agendas only; their SK-only fields are expected. */
export const SK_TOOLS = new Set(["list_vat_purposes"]);

// ---------------------------------------------------------------------------
// Argument sampling
// ---------------------------------------------------------------------------

export const SAMPLE_GUID = "00000000-0000-4000-8000-000000000001";

/** Sample value for a key/schema pair; keys decide formats the JSON schema does not carry. */
function sample(prop, key = "", requiredOnly = false) {
  if (prop.enum) return prop.enum[0];
  if (prop.const !== undefined) return prop.const;
  if (prop.anyOf) return sample(prop.anyOf.find((s) => s.type !== "null") ?? prop.anyOf[0], key, requiredOnly);
  switch (prop.type) {
    case "number":
    case "integer": {
      if (/year/i.test(key)) return 2026;
      if (/month/i.test(key)) return 3;
      const min = prop.minimum ?? (prop.exclusiveMinimum !== undefined ? prop.exclusiveMinimum + 1 : 1);
      return Math.max(1, min);
    }
    case "boolean":
      return true;
    case "array":
      return [sample(prop.items ?? {}, key, requiredOnly)];
    case "object": {
      const keys = Object.keys(prop.properties ?? {}).filter((k) => !requiredOnly || prop.required?.includes(k));
      return Object.fromEntries(keys.map((k) => [k, sample(prop.properties[k], k, requiredOnly)]));
    }
    default:
      if (prop.format === "uuid" || /guid$/i.test(key)) return SAMPLE_GUID;
      if (/^date|Date|From$|To$/.test(key)) return "2026-01-15";
      if (prop.format === "email" || /email/i.test(key)) return "test@example.com";
      if (/currency(Code)?$/i.test(key)) return "CZK";
      if (/country(Code)?$/i.test(key)) return "CZ";
      return `X-${key}`;
  }
}

/** Arguments for one tool call: all fields, or required fields only. */
export function argsFor(tool, requiredOnly = false) {
  return sample(tool.inputSchema, "", requiredOnly);
}

/**
 * Every call the contract check makes for a tool: all fields, required fields
 * only, and all fields once per further value of each top-level enum argument
 * (so every sortBy / filter enum value reaches the schema).
 */
export function callsFor(tool) {
  const skip = knownGapArguments(tool.name);
  const omit = (args) => Object.fromEntries(Object.entries(args).filter(([k]) => !skip.includes(k)));
  const full = omit(argsFor(tool));
  const calls = [
    { label: "full", args: full },
    { label: "required", args: omit(argsFor(tool, true)) },
  ];
  for (const [key, prop] of Object.entries(tool.inputSchema.properties ?? {})) {
    if (skip.includes(key)) continue;
    for (const value of (prop.enum ?? []).slice(1)) {
      calls.push({ label: `${key}=${value}`, args: { ...full, [key]: value } });
    }
  }
  return calls;
}
