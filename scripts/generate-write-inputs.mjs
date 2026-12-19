#!/usr/bin/env node
// Generate src/helpers/write-inputs.generated.ts from a Money S3 GraphQL SDL.
//
// For every create*/update* mutation: the input object type of its record
// argument, and for every input object type reachable from those: field name →
// named input object type ("" for a scalar or enum). The runtime
// (src/helpers/unknown-keys.ts, #50) uses it to tell a field a get_* tool
// returns only for reading (no counterpart in the mutation's input type —
// id, computed totals, lastChange, …; silently dropped from write arguments)
// from a writable field the tool has no parameter for (refused).
//
// Usage:
//   node scripts/generate-write-inputs.mjs <schema.graphql>           # write the file
//   node scripts/generate-write-inputs.mjs <schema.graphql> --check   # exit 1 if stale
// The schema path may also come from MONEY_S3_SCHEMA.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, getNamedType, isInputObjectType } from "graphql";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "src/helpers/write-inputs.generated.ts");

const args = process.argv.slice(2);
const check = args.includes("--check");
const schemaPath = args.find((a) => !a.startsWith("--")) ?? process.env.MONEY_S3_SCHEMA;
if (!schemaPath) {
  console.error("Usage: node scripts/generate-write-inputs.mjs <schema.graphql> [--check]");
  process.exit(2);
}

const sdl = fs.readFileSync(schemaPath, "utf8");
const schema = buildSchema(sdl);
const mutationType = schema.getMutationType();
if (!mutationType) {
  console.error("The schema has no Mutation type.");
  process.exit(1);
}

/** The record argument of a write mutation: the one input object argument that is not definitionXMLTransfer. */
const mutationInputs = {};
for (const field of Object.values(mutationType.getFields()).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!/^(create|update)[A-Z]/.test(field.name)) continue;
  const record = field.args.filter((a) => a.name !== "definitionXMLTransfer" && isInputObjectType(getNamedType(a.type)));
  if (record.length !== 1) continue;
  mutationInputs[field.name] = getNamedType(record[0].type).name;
}

const inputFields = {};
const pending = [...new Set(Object.values(mutationInputs))];
while (pending.length > 0) {
  const name = pending.pop();
  if (inputFields[name]) continue;
  const type = schema.getType(name);
  const fields = {};
  for (const field of Object.values(type.getFields()).sort((a, b) => a.name.localeCompare(b.name))) {
    const named = getNamedType(field.type);
    if (isInputObjectType(named)) {
      fields[field.name] = named.name;
      if (!inputFields[named.name]) pending.push(named.name);
    } else {
      fields[field.name] = "";
    }
  }
  inputFields[name] = fields;
}
const sortedInputFields = Object.fromEntries(Object.keys(inputFields).sort().map((k) => [k, inputFields[k]]));

const header = sdl.split("\n").find((l) => l.startsWith("#"))?.replace(/^#\s*/, "") ?? "";
const schemaRel = path.relative(root, path.resolve(schemaPath));
const schemaLabel = schemaRel.startsWith("..") || path.isAbsolute(schemaRel)
  ? path.basename(schemaPath)
  : schemaRel.split(path.sep).join("/");
const json = (v) => JSON.stringify(v, null, 2);
const out = `// GENERATED FILE — do not edit by hand.
// Regenerate: node scripts/generate-write-inputs.mjs <schema.graphql>
// Source schema: ${schemaLabel}${header ? ` (${header})` : ""}
//
// Input types of the create/update mutations of the Money S3 schema (#50):
// which fields a write can carry, so that a field a get_* tool returns can be
// told apart as read-only (no counterpart in the input type) or writable.

/** create/update mutation field → input object type of its record argument. */
export const MUTATION_INPUT_TYPES: Readonly<Record<string, string>> = ${json(mutationInputs)};

/**
 * Input object type → field → named input object type of the field ("" for a
 * scalar or enum), for every input type reachable from MUTATION_INPUT_TYPES.
 */
export const INPUT_TYPE_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = ${json(sortedInputFields)};
`;

if (check) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
  if (current !== out) {
    console.error(`${path.relative(root, OUT)} is out of date — run: node scripts/generate-write-inputs.mjs ${schemaPath}`);
    process.exit(1);
  }
  console.error(`${path.relative(root, OUT)} is up to date.`);
} else {
  fs.writeFileSync(OUT, out);
  console.error(
    `Wrote ${path.relative(root, OUT)}: ${Object.keys(mutationInputs).length} mutations, ` +
      `${Object.keys(sortedInputFields).length} input types.`,
  );
}
