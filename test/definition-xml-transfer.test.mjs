// Tests for XML transfer definitions (issue #3): the definitionShortcut
// parameter that defineTool() adds to create/update tools, the read-only
// list/check tools and the comparison logic. The real tool handlers from dist/
// run through an in-memory MCP client against the fake Money S3
// (scripts/fake-money.mjs), which validates every request against
// docs/schema.graphql. Nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";

import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { callsFor, validateRequest, SCHEMA_URL } from "../scripts/contract-lib.mjs";
import {
  MUTATION_DEFINITION_DEFAULTS,
  compareDefinitionDefaults,
  injectDefinitionTransfer,
  passesDefinitionTransfer,
  toolNameToMutationField,
  withDefinitionShortcut,
} from "../dist/helpers/definition-xml-transfer.js";
import { defineTool } from "../dist/helpers/tool.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";
import * as invoiceMutations from "../dist/graphql/mutations/invoices.js";
import * as companyMutations from "../dist/graphql/mutations/companies.js";
import * as documentMutations from "../dist/graphql/mutations/documents.js";
import * as warehouseMutations from "../dist/graphql/mutations/warehouse.js";
import * as orderMutations from "../dist/graphql/mutations/orders.js";
import * as codebookMutations from "../dist/graphql/mutations/codebooks.js";
import * as employeeMutations from "../dist/graphql/mutations/employees.js";
import * as agendaMutations from "../dist/graphql/mutations/agenda.js";

let fake;
let tools;

before(async () => {
  fake = await startFake();
  tools = (await fake.client.listTools()).tools;
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content[0].text;
const mutations = () => fake.requests.filter((r) => /^\s*mutation\b/.test(r.query));
const withShortcut = () => tools.filter((t) => "definitionShortcut" in (t.inputSchema.properties ?? {}));

/** Mutation defaults extracted from `type Mutation` of an SDL file. */
function schemaDefaults(sdl) {
  const block = /type Mutation \{([\s\S]*?)\n\}/.exec(sdl)[1].replace(/\s+/g, " ");
  const out = {};
  for (const m of block.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const def = /definitionXMLTransfer: DefinitionXMLTransferRefInput = \{ shortCut: "([^"]+)" \}/.exec(m[2]);
    if (def) out[m[1]] = def[1];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Schema defaults and documents
// ---------------------------------------------------------------------------

test("MUTATION_DEFINITION_DEFAULTS matches the schema defaults exactly", () => {
  const fromSchema = schemaDefaults(readFileSync(SCHEMA_URL, "utf8"));
  assert.equal(Object.keys(fromSchema).length, 72);
  assert.deepEqual({ ...MUTATION_DEFINITION_DEFAULTS }, fromSchema);
});

const ALL_MUTATIONS = {
  ...invoiceMutations,
  ...companyMutations,
  ...documentMutations,
  ...warehouseMutations,
  ...orderMutations,
  ...codebookMutations,
  ...employeeMutations,
  ...agendaMutations,
};

test("every create/update mutation can carry a definition and validates against the schema", () => {
  const covered = new Set();
  for (const [name, doc] of Object.entries(ALL_MUTATIONS)) {
    if (typeof doc !== "string" || !/^\s*mutation\b/.test(doc)) continue;
    const field = /^\s*mutation\b[^{]*\{\s*(\w+)/.exec(doc)[1];
    if (!(field in MUTATION_DEFINITION_DEFAULTS)) {
      assert.match(field, /^delete/, `${name}: ${field} has no definition default but is not a delete`);
      continue;
    }
    covered.add(field);
    // Year-scoped updates (#11) already pass $definitionXMLTransfer; the rest gets it injected.
    const withDef = passesDefinitionTransfer(doc, field) ? doc : injectDefinitionTransfer(doc, field);
    assert.match(withDef, new RegExp(`${field}\\([^)]*definitionXMLTransfer: \\$definitionXMLTransfer`), name);
    const docErrors = validateRequest(withDef, null).errors.filter((e) => !/^Variable "\$/.test(e));
    assert.deepEqual(docErrors, [], name);
  }
  assert.deepEqual([...covered].sort(), Object.keys(MUTATION_DEFINITION_DEFAULTS).sort());
});

test("injectDefinitionTransfer refuses a missing field or a definition that is already passed", () => {
  assert.throws(() => injectDefinitionTransfer(companyMutations.CREATE_COMPANY, "createCentre"), /nebyla v dokumentu nalezena/);
  const twice = injectDefinitionTransfer(companyMutations.CREATE_COMPANY, "createCompany");
  assert.throws(() => injectDefinitionTransfer(twice, "createCompany"), /už definici XML přenosu předává/);
  assert.throws(() => injectDefinitionTransfer(codebookMutations.UPDATE_CENTRE, "updateCentre"), /už definici/);
});

// ---------------------------------------------------------------------------
// Registration via defineTool()
// ---------------------------------------------------------------------------

test("exactly the 72 create/update tools get definitionShortcut, with the default in the description", () => {
  const withParam = withShortcut();
  assert.equal(withParam.length, 72);
  assert.deepEqual(
    withParam.map((t) => toolNameToMutationField(t.name)).sort(),
    Object.keys(MUTATION_DEFINITION_DEFAULTS).sort(),
  );
  for (const t of withParam) {
    const def = MUTATION_DEFINITION_DEFAULTS[toolNameToMutationField(t.name)];
    assert.ok(t.description.includes(`výchozí „${def}“`), `${t.name}: ${t.description}`);
    assert.ok(!(t.inputSchema.required ?? []).includes("definitionShortcut"), `${t.name}: must be optional`);
    assert.match(t.inputSchema.properties.definitionShortcut.description, new RegExp(def.replace(/[+]/g, "\\+")));
    // The title is derived from the original description, not from the appended note
    assert.ok(!t.title.includes("XML definice"), `${t.name}: ${t.title}`);
  }
  for (const t of tools.filter((x) => /^(list|get|delete|check|switch)_/.test(x.name))) {
    assert.ok(!("definitionShortcut" in (t.inputSchema.properties ?? {})), t.name);
  }
});

test("the read-only definition tools are registered with read-only annotations", () => {
  for (const name of ["list_xml_transfer_definitions", "check_xml_transfer_definitions"]) {
    const t = tools.find((x) => x.name === name);
    assert.ok(t, name);
    assert.equal(t.annotations.readOnlyHint, true, name);
  }
  assert.ok(tools.length > 150, `only ${tools.length} tools registered`);
});

test("withDefinitionShortcut leaves other tools alone and reserves the parameter name", () => {
  const handler = () => undefined;
  const shape = { id: z.number() };
  const parts = withDefinitionShortcut("delete_centre", "Smaže středisko", shape, handler);
  assert.equal(parts.inputSchema, shape);
  assert.equal(parts.handler, handler);
  assert.equal(parts.description, "Smaže středisko");
  assert.equal(withDefinitionShortcut("create_unknown_thing", "x", shape, handler).inputSchema, shape);
  assert.throws(
    () => withDefinitionShortcut("create_centre", "x", { definitionShortcut: z.string() }, handler),
    /je vyhrazený/,
  );
});

// ---------------------------------------------------------------------------
// definitionShortcut on the wire
// ---------------------------------------------------------------------------

test("without definitionShortcut the mutation is sent unchanged (schema default applies)", async () => {
  const r = await fake.call("create_parameter", { name: "Barva" });
  assert.ok(!r.isError, text(r));
  const [req] = mutations();
  assert.equal(req.query, codebookMutations.CREATE_PARAMETER);
  assert.doesNotMatch(req.query, /definitionXMLTransfer/);
  assert.deepEqual(Object.keys(req.variables), ["parameter"]);
});

test("with definitionShortcut the mutation passes definitionXMLTransfer and the input stays clean", async () => {
  const r = await fake.call("create_parameter", { name: "Barva", definitionShortcut: "_PAR2" });
  assert.ok(!r.isError, text(r));
  const [req] = mutations();
  assert.match(req.query, /createParameter\(\s*parameter: \$parameter,?\s+definitionXMLTransfer: \$definitionXMLTransfer\s*\)/);
  assert.deepEqual(req.variables.definitionXMLTransfer, { shortCut: "_PAR2" });
  assert.ok(!JSON.stringify(req.variables.parameter).includes("_PAR2"));
});

test("a yearly codebook create keeps the requested definition next to the checked year (#69)", async () => {
  const r = await fake.call("create_centre", { shortCut: "S1", definitionShortcut: "_STR2" });
  assert.ok(!r.isError, text(r));
  const [req] = mutations();
  assert.match(req.query, /createCentre\(centre: \$centre, definitionXMLTransfer: \$definitionXMLTransfer\)/);
  assert.equal(req.variables.definitionXMLTransfer.shortCut, "_STR2");
  assert.equal(typeof req.variables.definitionXMLTransfer.year, "number");
  assert.ok(!JSON.stringify(req.variables.centre).includes("_STR2"));
});

test("definitionShortcut is trimmed and an empty one is refused", async () => {
  const ok = await fake.call("create_company", { name: "Firma", definitionShortcut: "  _ADR  " });
  assert.ok(!ok.isError, text(ok));
  assert.deepEqual(mutations()[0].variables.definitionXMLTransfer, { shortCut: "_ADR" });

  fake.requests.length = 0;
  const r = await fake.call("create_company", { name: "Firma", definitionShortcut: "   " });
  assert.ok(r.isError);
  assert.equal(fake.requests.length, 0);
});

test("all 72 create/update tools send the requested definition to their own mutation", async () => {
  const failures = [];
  for (const t of withShortcut()) {
    const field = toolNameToMutationField(t.name);
    const base = { ...callsFor(t)[0].args };
    delete base.definitionShortcut;
    for (const shortcut of [undefined, "_TEST"]) {
      fake.requests.length = 0;
      const args = shortcut ? { ...base, definitionShortcut: shortcut } : base;
      const r = await fake.call(t.name, args);
      const muts = mutations();
      if (r.isError || muts.length !== 1) {
        failures.push(`${t.name} (${shortcut ?? "default"}): ${text(r)}`);
        continue;
      }
      const [req] = muts;
      assert.match(req.query, new RegExp(`\\b${field}\\(`), t.name);
      assert.deepEqual(validateRequest(req.query, req.variables).errors, [], t.name);
      const sent = req.variables.definitionXMLTransfer;
      const yearScoped = passesDefinitionTransfer(req.query, field) && sent?.year !== undefined;
      // The year written: a given `year` (document creates write it too, #73), else 2026 (dates / current year).
      // A document create writes the year it checked the number in; the fake's `years`
      // decide which one, so only "some year" is asserted for them here
      // (test/create-document-number.test.mjs checks the exact year).
      const documentCreate = field.startsWith("create") && Object.values(req.variables).some((v) => v && typeof v === "object" && "documentNumber" in v);
      const year = documentCreate && Number.isInteger(sent?.year) ? sent.year : typeof base.year === "number" ? base.year : 2026;
      if (shortcut) {
        assert.equal(sent?.shortCut, "_TEST", t.name);
        // Year-scoped writes keep the checked year next to the requested shortcut
        assert.deepEqual(sent, yearScoped ? { shortCut: "_TEST", year } : { shortCut: "_TEST" }, t.name);
      } else if (yearScoped) {
        assert.deepEqual(sent, { shortCut: MUTATION_DEFINITION_DEFAULTS[field], year }, t.name);
      } else {
        assert.ok(!("definitionXMLTransfer" in req.variables), t.name);
        assert.doesNotMatch(req.query, /definitionXMLTransfer/, t.name);
      }
      const inputs = Object.entries(req.variables).filter(([k]) => k !== "definitionXMLTransfer");
      assert.ok(!JSON.stringify(inputs).includes("definitionShortcut"), `${t.name}: parameter leaked into input`);
      assert.ok(!JSON.stringify(inputs).includes("_TEST"), `${t.name}: shortcut leaked into input`);
    }
  }
  assert.deepEqual(failures, []);
});

test("concurrent calls keep their own definitionShortcut", async () => {
  const calls = Array.from({ length: 20 }, (_, i) => ({
    name: i % 2 ? "create_operation" : "create_centre",
    shortCut: `S${i}`,
    definitionShortcut: i % 3 === 0 ? undefined : `_D${i}`,
  }));
  const results = await Promise.all(
    calls.map(({ name, shortCut, definitionShortcut }) =>
      fake.call(name, definitionShortcut ? { shortCut, definitionShortcut } : { shortCut }),
    ),
  );
  for (const r of results) assert.ok(!r.isError, text(r));
  const muts = mutations();
  assert.equal(muts.length, 20);
  for (const { shortCut, definitionShortcut } of calls) {
    const req = muts.find((m) => Object.values(m.variables).some((v) => v?.shortCut === shortCut));
    // Yearly codebook creates always name the checked year (#69); the shortcut is the call's own.
    const sent = req.variables.definitionXMLTransfer;
    const field = /createOperation\(/.test(req.query) ? "createOperation" : "createCentre";
    assert.equal(sent?.shortCut, definitionShortcut ?? MUTATION_DEFINITION_DEFAULTS[field], shortCut);
    assert.equal(typeof sent?.year, "number", shortCut);
  }
});

test("a tool that runs a different mutation refuses the requested definition, nothing is sent", async () => {
  const sent = [];
  const local = {
    getAgendaGuid: () => AGENDA,
    async mutate(query, variables) {
      sent.push({ query, variables });
      return { createCompany: { guid: AGENDA, isSuccess: true } };
    },
    async waitForImport(guid) {
      return { success: true, state: "OK", guid };
    },
  };
  const server = new McpServer({ name: "mismatch", version: "0.0.0" });
  defineTool(server, "create_centre", "Vytvoří středisko", { shortCut: z.string() }, async (params) =>
    executeMutationWithCheck(local, companyMutations.CREATE_COMPANY, { company: { name: params.shortCut } }, "createCompany"),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mismatch", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const refused = await client.callTool({ name: "create_centre", arguments: { shortCut: "S1", definitionShortcut: "_X" } });
    assert.ok(refused.isError);
    assert.match(text(refused), /nástroj pro createCentre volá mutaci createCompany/);
    assert.equal(sent.length, 0);
    const plain = await client.callTool({ name: "create_centre", arguments: { shortCut: "S1" } });
    assert.ok(!plain.isError, text(plain));
    assert.equal(sent.length, 1);
  } finally {
    await client.close();
  }
});

// ---------------------------------------------------------------------------
// list / check tools (read only)
// ---------------------------------------------------------------------------

const def = (id, shortCut, type = "IMPORT", description = `Definice ${shortCut}`) => ({
  id,
  type,
  shortCut,
  description,
  isCsw: true,
  systemDefinition: "STANDARD",
  note: null,
});

test("list_xml_transfer_definitions sends filters and sorting", async () => {
  fake.respond = (req) =>
    /definitionXMLTransfers/.test(req.query)
      ? Response.json({
          data: { definitionXMLTransfers: { totalCount: 1, pageInfo: { hasNextPage: false }, items: [def(1, "_FP+FV")] } },
        })
      : undefined;
  const r = await fake.call("list_xml_transfer_definitions", { type: "IMPORT", shortCut: "_FP+FV" });
  assert.ok(!r.isError, text(r));
  const [req] = fake.requests;
  assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  assert.deepEqual(req.variables.where, { type: { eq: "IMPORT" }, shortCut: { eq: "_FP+FV" } });
  assert.deepEqual(req.variables.order, [{ shortCut: "ASC" }, { id: "ASC" }]);
  assert.equal(req.variables.skip, 0);
  const body = JSON.parse(text(r));
  assert.equal(body.totalCount, 1);
  assert.equal(body.items[0].shortCut, "_FP+FV");
});

test("check_xml_transfer_definitions pages through the agenda and reports missing defaults", async () => {
  const present = [...new Set(Object.values(MUTATION_DEFINITION_DEFAULTS))].filter((s) => s !== "_ADR" && s !== "_MZDY");
  const all = [...present.map((s, i) => def(i + 1, s)), def(500, "_MZDY", "EXPORT")];
  fake.respond = (req) => {
    if (!/definitionXMLTransfers/.test(req.query)) return undefined;
    const v = req.variables;
    const items = all.slice(v.skip, v.skip + v.take);
    return Response.json({
      data: { definitionXMLTransfers: { totalCount: all.length, pageInfo: { hasNextPage: v.skip + v.take < all.length }, items } },
    });
  };
  const r = await fake.call("check_xml_transfer_definitions", {});
  assert.ok(!r.isError, text(r));
  const report = JSON.parse(text(r));
  assert.equal(report.agendaGuid, AGENDA);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ["_ADR", "_MZDY"]);
  assert.equal(report.definitionsInAgenda, all.length);
  const byShortcut = Object.fromEntries(report.rows.map((x) => [x.shortCut, x]));
  assert.equal(byShortcut._ADR.status, "MISSING");
  assert.deepEqual(byShortcut._ADR.mutations, ["createCompany", "updateCompany"]);
  assert.equal(byShortcut._MZDY.status, "EXPORT_ONLY");
  assert.equal(byShortcut["_FP+FV"].status, "OK");
  assert.ok(fake.requests.length >= 1);
  for (const req of fake.requests) {
    assert.match(req.query, /definitionXMLTransfers/);
    assert.doesNotMatch(req.query, /^\s*mutation/, "check must be read-only");
    assert.equal(req.headers.agendaid, AGENDA);
    assert.deepEqual(validateRequest(req.query, req.variables).errors, []);
  }
});

test("compareDefinitionDefaults matches case-insensitively and ignores null shortcuts", () => {
  const report = compareDefinitionDefaults([def(1, "_fp+fv"), def(2, null)], { createIssuedInvoice: "_FP+FV", createWage: "_MZDY" });
  assert.equal(report.checkedDefaults, 2);
  assert.deepEqual(report.missing, ["_MZDY"]);
  assert.equal(report.rows.find((x) => x.shortCut === "_FP+FV").status, "OK");
});

// ---------------------------------------------------------------------------
// scripts/check-definitions.mjs argument handling (no network: fails before config)
// ---------------------------------------------------------------------------

test("check-definitions script rejects bad arguments with exit code 2", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = new URL("../scripts/check-definitions.mjs", import.meta.url).pathname;
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
  for (const [args, message] of [
    [["--agenda"], /Chybí GUID agendy za --agenda/],
    [["--agenda", "--json"], /Chybí GUID agendy za --agenda/],
    [["--agenda", "nope"], /Neplatný GUID agendy/],
    [["--all", "--agenda", AGENDA], /nelze kombinovat/],
    [["--bogus"], /Neznámý argument/],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, message, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
  }
  assert.equal(run("--help").status, 0);
});
