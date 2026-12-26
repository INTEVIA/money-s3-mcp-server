#!/usr/bin/env node
// Generate src/helpers/sk-fields.generated.ts from a Money S3 GraphQL SDL.
//
// Collects every output field marked `@legislationDirective(legislationType: SK|CZ)`
// as a (parent type, field) pair, plus a pruned "field → return type" map that
// lets the runtime stripper (src/helpers/legislation.ts) track the parent type
// of each selected field without loading the whole schema. The map only keeps
// types from which a legislation-restricted field is reachable; everything
// else can never contain such a field and is skipped at runtime.
//
// The directive detection follows scripts/contract-lib.mjs of
// hlebtkachenko/moneys3-mcp (MIT) — adapted from hlebtkachenko/moneys3-mcp, MIT.
//
// Usage:
//   node scripts/generate-sk-fields.mjs <schema.graphql>           # write the file
//   node scripts/generate-sk-fields.mjs <schema.graphql> --check   # exit 1 if stale
// The schema path may also come from MONEY_S3_SCHEMA.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, getNamedType, isInterfaceType, isObjectType } from "graphql";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "src/helpers/sk-fields.generated.ts");

const args = process.argv.slice(2);
const check = args.includes("--check");
const schemaPath = args.find((a) => !a.startsWith("--")) ?? process.env.MONEY_S3_SCHEMA;
if (!schemaPath) {
  console.error("Usage: node scripts/generate-sk-fields.mjs <schema.graphql> [--check]");
  process.exit(2);
}

const sdl = fs.readFileSync(schemaPath, "utf8");
const schema = buildSchema(sdl);

/** Legislation of a field definition: "SK", "CZ" or undefined. */
function legislationOf(field) {
  for (const d of field.astNode?.directives ?? []) {
    if (d.name.value !== "legislationDirective") continue;
    const arg = d.arguments?.find((a) => a.name.value === "legislationType");
    if (arg?.value.kind === "EnumValue") return arg.value.value;
  }
  return undefined;
}

const outputTypes = Object.values(schema.getTypeMap())
  .filter((t) => !t.name.startsWith("__") && (isObjectType(t) || isInterfaceType(t)))
  .sort((a, b) => a.name.localeCompare(b.name));

const restricted = { SK: {}, CZ: {} };
for (const type of outputTypes) {
  for (const field of Object.values(type.getFields())) {
    const leg = legislationOf(field);
    if (leg !== "SK" && leg !== "CZ") continue;
    (restricted[leg][type.name] ??= []).push(field.name);
  }
}
for (const leg of ["SK", "CZ"]) for (const list of Object.values(restricted[leg])) list.sort();

// Types from which a restricted field is reachable (fixpoint).
const reach = new Set([...Object.keys(restricted.SK), ...Object.keys(restricted.CZ)]);
for (let changed = true; changed; ) {
  changed = false;
  for (const type of outputTypes) {
    if (reach.has(type.name)) continue;
    const hit = Object.values(type.getFields()).some((f) => reach.has(getNamedType(f.type).name));
    // Interfaces: an inline fragment may narrow to a reachable implementation.
    const viaImpl = isInterfaceType(type)
      && schema.getPossibleTypes(type).some((t) => reach.has(t.name));
    if (hit || viaImpl) {
      reach.add(type.name);
      changed = true;
    }
  }
}

const fieldTypes = {};
const otherFields = {};
for (const type of outputTypes) {
  if (!reach.has(type.name)) continue;
  const fields = {};
  const other = [];
  const skip = new Set([...(restricted.SK[type.name] ?? []), ...(restricted.CZ[type.name] ?? [])]);
  for (const field of Object.values(type.getFields()).sort((a, b) => a.name.localeCompare(b.name))) {
    const named = getNamedType(field.type).name;
    if (reach.has(named)) fields[field.name] = named;
    else if (!skip.has(field.name)) other.push(field.name);
  }
  if (Object.keys(fields).length > 0) fieldTypes[type.name] = fields;
  if (other.length > 0) otherFields[type.name] = other.join(" ");
}

const roots = {
  query: schema.getQueryType()?.name ?? "Query",
  mutation: schema.getMutationType()?.name ?? "Mutation",
  subscription: schema.getSubscriptionType()?.name ?? "Subscription",
};

const header = sdl.split("\n").find((l) => l.startsWith("#"))?.replace(/^#\s*/, "") ?? "";
// The only provenance written is the schema file itself and its first comment
// line (docs/schema.graphql: "Money S3 GraphQL schema from a live S3Api ...").
// Repo-relative when the schema lives in the repo, else just the file name, so
// the output does not depend on the checkout location.
const schemaRel = path.relative(root, path.resolve(schemaPath));
const schemaLabel = schemaRel.startsWith("..") || path.isAbsolute(schemaRel)
  ? path.basename(schemaPath)
  : schemaRel.split(path.sep).join("/");
const json = (v) => JSON.stringify(v, null, 2);
const out = `// GENERATED FILE — do not edit by hand.
// Regenerate: node scripts/generate-sk-fields.mjs <schema.graphql>
// Source schema: ${schemaLabel}${header ? ` (${header})` : ""}
//
// Output fields marked @legislationDirective in the Money S3 schema, keyed by
// the parent type (SK-only and CZ-only), and a pruned field → return type map
// covering only the types from which such a field is reachable.

/** Root operation type names. */
export const ROOT_TYPES = ${json(roots)} as const;

/** (type → fields) marked @legislationDirective(legislationType: SK). */
export const SK_ONLY_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = ${json(restricted.SK)};

/** (type → fields) marked @legislationDirective(legislationType: CZ). */
export const CZ_ONLY_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = ${json(restricted.CZ)};

/**
 * type → field → named return type, only for types from which a
 * legislation-restricted field is reachable (fields whose subtree can contain
 * a restricted field). See OTHER_FIELDS for the rest of those types' fields.
 */
export const FIELD_TYPES: Readonly<Record<string, Readonly<Record<string, string>>>> = ${json(fieldTypes)};

/**
 * type → space-separated names of the remaining (non-restricted) fields of the
 * types in FIELD_TYPES whose subtree cannot contain a restricted field. A field
 * that is in none of the maps is unknown to this schema version (newer API);
 * the stripper then falls back to matching restricted field names.
 */
export const OTHER_FIELDS: Readonly<Record<string, string>> = ${json(otherFields)};
`;

if (check) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
  if (current !== out) {
    console.error(`${path.relative(root, OUT)} is out of date — run: node scripts/generate-sk-fields.mjs ${schemaPath}`);
    process.exit(1);
  }
  console.error(`${path.relative(root, OUT)} is up to date.`);
} else {
  fs.writeFileSync(OUT, out);
  const count = (r) => Object.values(r).reduce((n, l) => n + l.length, 0);
  console.error(
    `Wrote ${path.relative(root, OUT)}: ${count(restricted.SK)} SK-only and ${count(restricted.CZ)} CZ-only fields, ` +
      `${Object.keys(fieldTypes).length} types in the field map.`,
  );
}
