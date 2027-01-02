// Integer parameters (#14): no tool parameter that maps to a GraphQL `Int`
// may accept a fraction. Three independent views over ALL registered tools:
//  1. the published MCP inputSchema (JSON Schema from tools/list) of every tool,
//     served by the real server from dist/ against the fake Money S3,
//  2. the Zod shapes themselves (registerTool captured on a stub server),
//     which also check value ranges (year 1990–2100, id > 0; #29), and
//  3. the request record: each numeric parameter is traced into the variables
//     actually sent, so a parameter named differently from its Int field is
//     covered too (#31).
// Int fields are taken from the input types in docs/schema.graphql, so a new
// tool or helper with a `year`/`id`/`month`/... parameter is covered without
// touching this file. No network, no real Money S3. Run with `npm test`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getNamedType, isInputObjectType, Kind, parse, typeFromAST } from "graphql";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { argsFor, schema as contractSchema } from "../scripts/contract-lib.mjs";
import { kindOf, unwrap } from "./zod-schema.mjs";

const MODULES = [
  "invoices", "companies", "documents", "warehouse", "orders",
  "codebooks", "accounting", "employees", "import-status", "agenda",
];

/**
 * Field names declared as Int in schema input types and never as a fractional type.
 * Limitation: the check is by field name across all input types, so a name that is
 * Int in one type and Decimal/Float in another is skipped (today only `amount`,
 * Int solely in WageSupplementInput, which no tool exposes). The per-operation
 * contract check (`npm run check:contract`) covers the request side.
 */
function intOnlyInputFields() {
  // Tolerant line-based reader: we only need `name: Type` pairs from input
  // object definitions.
  const sdl = readFileSync(new URL("../docs/schema.graphql", import.meta.url), "utf8");
  const types = new Map();
  let inInput = false;
  for (const line of sdl.split("\n")) {
    if (/^input\s+\w+/.test(line)) { inInput = true; continue; }
    if (/^\S/.test(line)) { inInput = false; continue; }
    if (!inInput) continue;
    const m = /^\s{2}(\w+)\s*:\s*\[?\s*(\w+)/.exec(line);
    if (!m) continue;
    const set = types.get(m[1]) ?? new Set();
    set.add(m[2]);
    types.set(m[1], set);
  }
  const FRACTIONAL = ["Decimal", "Float", "DecimalOperationFilterInput", "FloatOperationFilterInput"];
  const result = new Set();
  for (const [name, set] of types) {
    const isInt = set.has("Int") || set.has("IntOperationFilterInput");
    if (isInt && !FRACTIONAL.some((t) => set.has(t))) result.add(name);
  }
  return result;
}

const intFields = intOnlyInputFields();
/** A tool parameter that must be a whole number. */
const mustBeInt = (name) => intFields.has(name) || /Id$/.test(name);

// ---------------------------------------------------------------------------
// 1. Published MCP inputSchema (JSON Schema) of every tool
// ---------------------------------------------------------------------------

// Collected before any test is registered: on Node 22 a top-level await between
// tests lets the root `after` (closing the fake) run before the later tests.
const tools = await collectTools();
const leaves = tools.flatMap(zodNumericLeaves);

let fake;
let listed;
before(async () => {
  fake = await startFake();
  listed = (await fake.client.listTools()).tools;
});
after(() => fake?.close());

/** All numeric leaves of a JSON Schema: { path, name, schema }. */
function jsonNumericLeaves(tool) {
  const out = [];
  const walk = (schema, path, name) => {
    if (!schema || typeof schema !== "object") return;
    for (const alt of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) walk(alt, path, name);
    const types = [].concat(schema.type ?? []);
    if (types.includes("number") || types.includes("integer")) out.push({ path, name, schema });
    if (schema.properties) for (const [k, v] of Object.entries(schema.properties)) walk(v, `${path}.${k}`, k);
    if (schema.items) walk(schema.items, `${path}[]`, name);
  };
  walk(tool.inputSchema, tool.name, "");
  return out;
}

test("inputSchema: every Int-mapped parameter of every tool is published as integer", () => {
  assert.ok(listed.length > 150, `only ${listed.length} tools listed`);
  for (const name of ["year", "id", "month", "sequence", "bankStatementNumber"]) {
    assert.ok(intFields.has(name), `schema sanity: ${name} should be an Int input field`);
  }
  const leaves = listed.flatMap(jsonNumericLeaves);
  assert.ok(leaves.length > 100, `only ${leaves.length} numeric leaves found in inputSchema`);
  const offenders = leaves
    .filter((l) => mustBeInt(l.name) && [].concat(l.schema.type).includes("number"))
    .map((l) => l.path);
  assert.deepEqual(offenders, [], `published as number (accepts fractions): ${offenders.join(", ")}`);
});

test("inputSchema: year is 1990–2100 and id is positive in every tool", () => {
  const leaves = listed.flatMap(jsonNumericLeaves);
  const years = leaves.filter((l) => l.name === "year");
  assert.ok(years.length > 40, `expected many year params, got ${years.length}`);
  for (const { path, schema } of years) {
    assert.equal(schema.minimum, 1990, `${path} minimum`);
    assert.equal(schema.maximum, 2100, `${path} maximum`);
  }
  const ids = leaves.filter((l) => l.name === "id");
  assert.ok(ids.length > 20, `expected many id params, got ${ids.length}`);
  for (const { path, schema } of ids) {
    assert.ok(schema.exclusiveMinimum === 0 || schema.minimum >= 1, `${path} accepts 0`);
  }
});

test("a fractional year is refused locally, nothing is sent to Money", async () => {
  fake.requests.length = 0;
  const r = await fake.call("list_issued_invoices", { year: 2026.5 });
  assert.ok(r.isError, "list_issued_invoices accepted year 2026.5");
  assert.equal(fake.requests.length, 0);
});

// ---------------------------------------------------------------------------
// 2. Zod shapes (registerTool captured on a stub server)
// ---------------------------------------------------------------------------

async function collectTools() {
  const tools = [];
  const stub = {
    // create_/update_ tools register a strict ZodObject (#46), the others a raw shape
    registerTool: (name, config) => tools.push({ name, shape: config?.inputSchema?.shape ?? config?.inputSchema ?? {} }),
  };
  for (const m of MODULES) {
    const mod = await import(`../dist/tools/${m}.js`);
    for (const [key, register] of Object.entries(mod)) {
      if (key.startsWith("register")) register(stub, {});
    }
  }
  return tools;
}


/** All numeric leaves of a tool's Zod shape: { path, name, schema }. */
function zodNumericLeaves(tool) {
  const out = [];
  const walk = (schema, path, name) => {
    const s = unwrap(schema);
    const t = kindOf(s);
    if (t === "number") out.push({ path, name, schema });
    else if (t === "object") for (const [k, v] of Object.entries(s.shape)) walk(v, `${path}.${k}`, k);
    else if (t === "array") walk(s._zod.def.element, `${path}[]`, name);
  };
  for (const [k, v] of Object.entries(tool.shape)) walk(v, `${tool.name}.${k}`, k);
  return out;
}

const accepts = (schema, value) => schema.safeParse(value).success;

test("zod: tools were collected", () => {
  assert.ok(tools.length > 150, `only ${tools.length} tools collected`);
  // A broken walker (e.g. after a Zod major bump changes _def internals)
  // would find almost no leaves; fail loudly instead of passing vacuously.
  assert.ok(leaves.length > 100, `only ${leaves.length} numeric leaves found`);
});

test("zod: no parameter mapped to a GraphQL Int accepts a fraction", () => {
  const offenders = leaves
    .filter((l) => mustBeInt(l.name))
    .filter((l) => accepts(l.schema, 2026.5))
    .map((l) => l.path);
  assert.deepEqual(offenders, [], `fractional value accepted by: ${offenders.join(", ")}`);
});

test("zod: year parameters accept a plausible whole year only", () => {
  const years = leaves.filter((l) => l.name === "year");
  assert.ok(years.length > 40, `expected many year params, got ${years.length}`);
  for (const { path, schema } of years) {
    for (const ok of [1990, 1999, 2026, 2100]) assert.ok(accepts(schema, ok), `${path} rejects ${ok}`);
    for (const bad of [2026.5, 1989, 2101, "2026"]) {
      assert.ok(!accepts(schema, bad), `${path} accepts ${JSON.stringify(bad)}`);
    }
  }
});

test("zod: id parameters accept positive whole numbers only", () => {
  const ids = leaves.filter((l) => l.name === "id");
  assert.ok(ids.length > 20, `expected many id params, got ${ids.length}`);
  for (const { path, schema } of ids) {
    assert.ok(accepts(schema, 42), `${path} rejects 42`);
    for (const bad of [42.5, 0, -1]) {
      assert.ok(!accepts(schema, bad), `${path} accepts ${bad}`);
    }
  }
});

test("zod: decimal fields still accept fractions", () => {
  for (const name of ["vatRate", "unitPriceHc", "exchangeRateAmount"]) {
    const found = leaves.filter((l) => l.name === name);
    assert.ok(found.length > 0, `no ${name} params found`);
    for (const { path, schema } of found) assert.ok(accepts(schema, 12.5), `${path} rejects 12.5`);
  }
});

// ---------------------------------------------------------------------------
// 3. Request record: where does each numeric parameter end up? (#31)
// ---------------------------------------------------------------------------
// Pairing by name (above) misses a parameter named differently from its
// GraphQL field (e.g. `amountInt` → `count`) that does not end in `Id`. Here
// every numeric leaf of every tool's inputSchema gets a distinctive marker
// value, the tool is called against the fake Money S3, and the marker is looked
// up in the variables of the requests actually sent. If it lands in a GraphQL
// `Int` (directly or as `eq`/`gte`/… of an Int filter), the parameter must be
// published as an integer.

/** Named GraphQL input type at `path` (keys; array indices skipped) under a variable. */
function inputTypeAt(type, path) {
  let t = getNamedType(type);
  for (const key of path) {
    if (/^\d+$/.test(key)) continue;
    if (!isInputObjectType(t)) return undefined;
    const field = t.getFields()[key];
    if (!field) return undefined;
    t = getNamedType(field.type);
  }
  return t?.name;
}

/** Every path in `value` whose leaf equals `marker`. */
function pathsOf(value, marker, path = []) {
  if (value === marker) return [path];
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => pathsOf(v, marker, [...path, k]));
  }
  return [];
}

/** GraphQL type names the marker reached in the requests sent. */
function typesReached(requests, marker) {
  const out = new Set();
  for (const req of requests) {
    const op = parse(req.query).definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION);
    for (const def of op?.variableDefinitions ?? []) {
      const name = def.variable.name.value;
      const varType = typeFromAST(contractSchema, def.type);
      for (const path of pathsOf(req.variables?.[name], marker)) {
        const t = inputTypeAt(varType, path);
        if (t) out.add(t);
      }
    }
  }
  return out;
}

/** Numeric leaves of a JSON Schema as key paths (array items → index 0). */
function numericJsonPaths(schema, path = []) {
  if (!schema || typeof schema !== "object") return [];
  if (schema.enum) return [];
  const alts = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (alts.length) return numericJsonPaths(alts.find((a) => a.type !== "null") ?? alts[0], path);
  const types = [].concat(schema.type ?? []);
  if (types.includes("number") || types.includes("integer")) return [{ path, schema }];
  if (schema.properties) {
    return Object.entries(schema.properties).flatMap(([k, v]) => numericJsonPaths(v, [...path, k]));
  }
  if (schema.items) return numericJsonPaths(schema.items, [...path, 0]);
  return [];
}

function setAt(obj, path, value) {
  const copy = JSON.parse(JSON.stringify(obj));
  let cur = copy;
  for (let i = 0; i < path.length - 1; i++) {
    cur[path[i]] ??= typeof path[i + 1] === "number" ? [] : {};
    cur = cur[path[i]];
  }
  cur[path.at(-1)] = value;
  return copy;
}

/** A whole-number marker inside the leaf's range that the baseline arguments do not contain. */
function markerFor(schema, baseline) {
  const min = schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : -Infinity);
  const max = schema.maximum ?? (schema.exclusiveMaximum !== undefined ? schema.exclusiveMaximum - 1 : Infinity);
  const used = JSON.stringify(baseline);
  return [2077, 8191, 773, 11, 9, 7].find((m) => m >= min && m <= max && !new RegExp(`\\b${m}\\b`).test(used));
}

const INT_TYPES = new Set(["Int"]);

test("request record: every numeric parameter that reaches a GraphQL Int is published as integer", async () => {
  let pairs = 0;
  const offenders = [];
  const skipped = [];
  for (const tool of listed) {
    const baseline = argsFor(tool);
    for (const { path, schema } of numericJsonPaths(tool.inputSchema)) {
      const marker = markerFor(schema, baseline);
      if (marker === undefined) {
        skipped.push(`${tool.name}.${path.join(".")}`);
        continue;
      }
      fake.requests.length = 0;
      fake.m3.setAgendaGuid(AGENDA);
      await fake.call(tool.name, setAt(baseline, path, marker));
      const reached = typesReached(fake.requests, marker);
      if (![...reached].some((t) => INT_TYPES.has(t) || /^Int\w*OperationFilterInput$/.test(t))) continue;
      pairs++;
      if (![].concat(schema.type).includes("integer")) offenders.push(`${tool.name}.${path.join(".")}`);
    }
  }
  // Sanity: the marker must actually have been traced into many Int fields,
  // otherwise this check would pass vacuously.
  assert.ok(pairs > 50, `only ${pairs} parameter → Int pairs found in the request record`);
  // A parameter without a usable marker (every candidate outside its range or
  // already in the baseline) would otherwise drop out of the check silently (#42).
  assert.deepEqual(skipped, [], `no marker value for (parameter not checked): ${skipped.join(", ")}`);
  assert.deepEqual(offenders, [], `reach a GraphQL Int but accept fractions: ${offenders.join(", ")}`);
});

test("request record: a leaf without a usable marker is reported, not silently skipped (#42)", () => {
  // The skip path of the check above must stay reachable and visible.
  assert.equal(markerFor({ type: "integer", minimum: 1, maximum: 5 }, {}), undefined);
  assert.equal(markerFor({ type: "integer", minimum: 1 }, { a: 2077, b: 8191, c: 773, d: 11, e: 9, f: 7 }), undefined);
  assert.equal(markerFor({ type: "integer", minimum: 1 }, { a: 2077 }), 8191);
});
