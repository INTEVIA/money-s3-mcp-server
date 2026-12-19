// Contract check against docs/schema.graphql (no network, no real Money S3).
//
//  1. Every GraphQL document exported from src/graphql/** (built to dist/) must
//     validate against the schema.
//  2. Every tool is called through MCP against the fake transport — with all
//     arguments, required arguments only, and once per further value of each
//     top-level enum argument. Every request it sends (document + variables)
//     must validate against the schema, and the tool must succeed.
//  3. The same calls run against a fake *Czech* agenda: SK-only fields must be
//     stripped (or never sent), so the tools still succeed on CZ agendas.
//  4. Every get_* with `year` is called with a key that misses, so its derived
//     `OtherYears_<root>` query (#59) is sent and validated too (#60).
//
// Usage: npm run check:contract       (builds first)
// Adapted from hlebtkachenko/moneys3-mcp, MIT (scripts/check-contract.mjs).
import fs from "node:fs";
import { isInterfaceType, isObjectType, parse } from "graphql";
import { startFake, AGENDA, callWithOtherYearsMiss, toolsWithOtherYearsHint } from "./fake-money.mjs";
import {
  KNOWN_CONTRACT_GAPS,
  SK_TOOLS,
  callsFor,
  schema,
  skOnlyFields,
  validateRequest,
} from "./contract-lib.mjs";

const verbose = process.argv.includes("--verbose");
let failed = 0;
const fail = (msg) => {
  failed++;
  console.log(`FAIL ${msg}`);
};
const ok = (msg) => verbose && console.log(`ok   ${msg}`);

// 1. Static documents ---------------------------------------------------------
const dist = new URL("../dist/", import.meta.url);
let docCount = 0;
for (const dir of ["queries", "mutations"]) {
  const base = new URL(`graphql/${dir}/`, dist);
  for (const file of fs.readdirSync(base).filter((f) => f.endsWith(".js")).sort()) {
    const mod = await import(new URL(file, base));
    for (const [name, value] of Object.entries(mod)) {
      // Read-before-delete lookups (delete-lookups.ts) export { query, root }.
      const doc = typeof value === "string" ? value : typeof value?.query === "string" ? value.query : undefined;
      if (doc === undefined) continue;
      docCount++;
      const label = `${dir}/${file.replace(/\.js$/, ".ts")} ${name}`;
      try {
        const { errors, deprecated } = validateRequest(doc, null);
        // Variables are checked in step 2; here only the document itself counts.
        const docErrors = [...errors.filter((e) => !/^Variable "\$/.test(e)), ...deprecated];
        if (docErrors.length) fail(`${label}\n     ${docErrors.join("\n     ")}`);
        else ok(label);
      } catch (e) {
        fail(`${label}: ${e.message}`);
      }
    }
  }
}

// Generated (type, field) legislation map used at runtime must match the schema
{
  const { SK_ONLY_TYPE_FIELDS, CZ_ONLY_TYPE_FIELDS } = await import(new URL("helpers/legislation.js", dist));
  const legislationOf = (field) => {
    for (const d of field.astNode?.directives ?? []) {
      if (d.name.value !== "legislationDirective") continue;
      const value = d.arguments?.find((a) => a.name.value === "legislationType")?.value;
      if (value?.kind === "EnumValue") return value.value;
    }
    return undefined;
  };
  const expected = { SK: new Set(), CZ: new Set() };
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith("__") || !(isObjectType(type) || isInterfaceType(type))) continue;
    for (const field of Object.values(type.getFields())) {
      const leg = legislationOf(field);
      if (leg === "SK" || leg === "CZ") expected[leg].add(`${type.name}.${field.name}`);
    }
  }
  const pairs = (sets) => new Set(Object.entries(sets).flatMap(([type, fields]) => [...fields].map((f) => `${type}.${f}`)));
  for (const [leg, sets] of [["SK", SK_ONLY_TYPE_FIELDS], ["CZ", CZ_ONLY_TYPE_FIELDS]]) {
    const actual = pairs(sets);
    const missing = [...expected[leg]].filter((f) => !actual.has(f));
    const extra = [...actual].filter((f) => !expected[leg].has(f));
    if (missing.length || extra.length) {
      fail(`helpers/sk-fields.generated.ts ${leg}-only (type, field) map out of sync with schema — missing: ${missing.join(", ") || "-"}; extra: ${extra.join(", ") || "-"} (npm run generate:sk-fields -- docs/schema.graphql)`);
    } else ok(`${leg}-only (type, field) map matches the schema (${actual.size} pairs)`);
  }
}

// 2 + 3. Tools through MCP ----------------------------------------------------
async function runTools(legislation) {
  const fake = await startFake({ legislation });
  const { setLegislation } = await import(new URL("helpers/legislation.js", dist));
  const resetLegislation = (agenda) => setLegislation(agenda, undefined);
  const { tools } = await fake.client.listTools();
  // Known gaps must still point at existing arguments (else remove the entry).
  if (legislation === "SK") {
    for (const gap of KNOWN_CONTRACT_GAPS) {
      for (const name of gap.tools) {
        const tool = tools.find((t) => t.name === name);
        if (!tool?.inputSchema.properties?.[gap.argument]) {
          fail(`KNOWN_CONTRACT_GAPS: ${name}.${gap.argument} no longer exists — remove the entry (${gap.issue})`);
        }
      }
      console.log(`KNOWN ${gap.argument} not checked on ${gap.tools.length} tools (${gap.issue})`);
    }
  }
  let calls = 0;
  for (const tool of tools) {
    for (const { label: variant, args } of callsFor(tool)) {
      calls++;
      // Each call starts on the fake agenda with undetected legislation
      // (switch_agenda may have moved it; the CZ run must rediscover CZ).
      fake.m3.setAgendaGuid(AGENDA);
      resetLegislation(AGENDA);
      fake.requests.length = 0;
      const label = `[${legislation}] ${tool.name} (${variant})`;
      const r = await fake.call(tool.name, args);
      if (legislation === "CZ" && SK_TOOLS.has(tool.name)) {
        // SK-only tools must fail on CZ agendas, with a readable message.
        if (r.isError && /slovenskou legislativou/.test(r.content?.[0]?.text ?? "")) ok(label);
        else fail(`${label}: SK-only tool did not report the legislation limit (${r.content?.[0]?.text})`);
        continue;
      }
      // A required-only call may be refused by the tool's own validation
      // (e.g. "give warehouseCode or warehouseGuid") — fine if nothing was sent
      // and the refusal is a readable Czech validation message, not a crash.
      if (variant === "required" && r.isError && fake.requests.length === 0) {
        const text = r.content?.[0]?.text ?? "";
        if (/^Chyba: /.test(text) && !/TypeError|ReferenceError|undefined|Cannot read/.test(text)) {
          ok(`${label}: refused locally — ${text}`);
        } else {
          fail(`${label}: refused locally without a Czech validation message (${text})`);
        }
        continue;
      }
      const problems = [];
      if (r.isError) problems.push(`tool error: ${r.content?.[0]?.text}`);
      const sent = fake.requests.filter((req) => !req.rejectedAsSk);
      for (const req of sent) {
        const { errors, skOnly, deprecated } = validateRequest(req.query, req.variables);
        problems.push(...errors, ...deprecated);
        if (legislation === "CZ" && !SK_TOOLS.has(tool.name)) {
          problems.push(...skOnlyFields(parse(req.query)).map((f) => `${f} is SK-legislation only`));
          problems.push(...skOnly.filter((f) => f.includes("(")).map((f) => `${f} is SK-legislation only`));
        }
      }
      if (problems.length) fail(`${label}\n     ${[...new Set(problems)].join("\n     ")}`);
      else ok(label);
    }
  }
  // 4. The derived "which years" query of every get_* with year (#59, #60):
  //    sent only when the key misses in the given year, so the calls above
  //    (the fake always finds a record) never reach it.
  const hinted = toolsWithOtherYearsHint(tools);
  if (hinted.length === 0) fail(`[${legislation}] no get_* with year found for the OtherYears check`);
  for (const tool of hinted) {
    calls++;
    fake.m3.setAgendaGuid(AGENDA);
    resetLegislation(AGENDA);
    const label = `[${legislation}] ${tool.name} (OtherYears)`;
    const { problems } = await callWithOtherYearsMiss(fake, tool, { ...callsFor(tool)[0].args, year: 2026 });
    if (problems.length) fail(`${label}\n     ${[...new Set(problems)].join("\n     ")}`);
    else ok(label);
  }
  await fake.close();
  return { tools: tools.length, calls };
}

const sk = await runTools("SK");
const cz = await runTools("CZ");

console.log(
  `\n${docCount} GraphQL documents, ${sk.tools} tools, ${sk.calls + cz.calls} tool calls (SK + CZ agenda).`,
);
console.log(failed ? `${failed} check(s) failed.` : "Everything matches docs/schema.graphql.");
process.exit(failed ? 1 : 0);
