// Year-scoped codebook updates (issue #11): centres, operations, job orders,
// accounts, ... exist once per accounting year and their update inputs carry no
// year. A shortcut found only in another year must not pass the read-before-write
// check, because Money S3 would then add a new record in the target year.
// Runs the real tool handlers from dist/ against a fake MoneyS3Client; all data
// is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";

const GUID = "11111111-2222-3333-4444-555555555555";

/** Fake MoneyS3Client: `records` = years in which the key exists; `years` = agenda years. */
const fake = {
  records: [2026],
  years: [2024, 2025, 2026],
  failYears: false,
  queries: [],
  mutations: [],
  getAgendaGuid() {
    return "00000000-0000-4000-8000-0000000000aa";
  },
  async query(query, variables, options = {}) {
    this.queries.push({ query, variables, agendaGuid: options.agendaGuid });
    if (/importStatus/.test(query)) return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
    if (/\byears\s*\{/.test(query)) {
      if (this.failYears) throw new Error("fetch failed");
      return { years: this.years.map((year, i) => ({ id: String(i + 1).padStart(3, "0"), year })) };
    }
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    const items = this.records.map((year, i) => ({ __typename: "X", id: i + 1, year }));
    return { [root]: { totalCount: items.length, items } };
  },
  async mutate(mutation, variables) {
    this.mutations.push({ mutation, variables });
    const key = mutation.match(/\{\s*(\w+)\(/)[1];
    return { [key]: { guid: GUID, isSuccess: true } };
  },
  async waitForImport(guid) {
    return { success: true, state: "OK", guid };
  },
  formatError(error) {
    return error instanceof Error ? error : new Error(String(error));
  },
};

/** Year-scoped update tools: key, one change, schema-default XML definition, mutation name. */
const YEARLY = {
  update_job_order: { key: { shortCut: "ZAK1" }, change: { name: "Nový název" }, definition: "_ZAK", mutation: "updateJobOrder" },
  update_operation: { key: { shortCut: "CIN1" }, change: { name: "Nový název" }, definition: "_CIN", mutation: "updateOperation" },
  update_vat_accounting_acc: { key: { shortCut: "DPH1" }, change: { description: "Popis" }, definition: "_ZAUCDPH", mutation: "updateVatAccountingAcc" },
  update_vat_accounting_tr: { key: { shortCut: "DPH1" }, change: { description: "Popis" }, definition: "_ZAUCDPH", mutation: "updateVatAccountingTr" },
  update_account_assignment_acc: { key: { shortCut: "1FV" }, change: { description: "Popis" }, definition: "_PREDK", mutation: "updateAccountAssignmentAcc" },
  update_account_assignment_tr: { key: { shortCut: "1FV" }, change: { description: "Popis" }, definition: "_PREDK", mutation: "updateAccountAssignmentTr" },
  update_account_chart: { key: { account: "311000" }, change: { name: "Odběratelé" }, definition: "_UCOSN+POH", mutation: "updateAccountChart" },
  update_account_movement: { key: { shortCut: "P1" }, change: { description: "Popis" }, definition: "_UCOSN+POH", mutation: "updateAccountMovement" },
  update_centre: { key: { shortCut: "STR1" }, change: { name: "Nový název" }, definition: "_STR", mutation: "updateCentre" },
  update_bank_account_cash_box: { key: { shortCut: "BAN" }, change: { description: "Popis" }, definition: "_BU+POKL", mutation: "updateBankAccountCashBox" },
};

let client;
let tools;

before(async () => {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerAgendaTools(server, fake);
  registerCodebookTools(server, fake);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  tools = (await client.listTools()).tools;
});
after(() => client?.close());
beforeEach(() => {
  fake.records = [2026];
  fake.years = [2024, 2025, 2026];
  fake.failYears = false;
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

const call = (name, args) => client.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;
const yearQueries = () => fake.queries.filter((q) => /\byears\s*\{/.test(q.query)).length;

test("every year-scoped update tool offers an optional integer year", () => {
  for (const name of Object.keys(YEARLY)) {
    const t = tools.find((x) => x.name === name);
    assert.ok(t, `${name} is registered`);
    assert.equal(t.inputSchema.properties.year?.type, "integer", `${name}: year must be an integer`);
    assert.ok(!(t.inputSchema.required ?? []).includes("year"), `${name}: year is optional`);
  }
});

for (const [name, { key, change, definition, mutation }] of Object.entries(YEARLY)) {
  test(`${name}: key only in the previous year → refused, nothing sent`, async () => {
    fake.records = [2025];
    const r = await call(name, { ...key, ...change });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /existuje jen v roce 2025; v roce 2026 by Money založil nový záznam/);
    assert.match(text(r), /Nic se do Money neodeslalo/);
    assert.match(text(r), /parametr year/);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: key in the current year → update sent into that year`, async () => {
    fake.records = [2025, 2026];
    const r = await call(name, { ...key, ...change });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    assert.match(fake.mutations[0].mutation, new RegExp(`${mutation}\\(`));
    assert.match(fake.mutations[0].mutation, /definitionXMLTransfer: \$definitionXMLTransfer/);
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: definition, year: 2026 });
    // The entity input itself carries no year (Update* inputs have none).
    const entity = Object.entries(fake.mutations[0].variables).find(([k]) => k !== "definitionXMLTransfer")[1];
    assert.ok(!("year" in entity), JSON.stringify(entity));
  });

  test(`${name}: explicit year → checked and sent, no years query`, async () => {
    fake.records = [2025];
    const r = await call(name, { ...key, ...change, year: 2025 });
    assert.ok(!r.isError, text(r));
    assert.equal(yearQueries(), 0);
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: definition, year: 2025 });
  });
}

// definitionShortcut (#3): the year-scoped write must carry the definition the
// caller asked for — together with the checked year — not the schema default.
for (const [name, { key, change, definition }] of Object.entries(YEARLY)) {
  test(`${name}: definitionShortcut is sent with the target year, the default only without it`, async () => {
    fake.records = [2025, 2026];
    const r = await call(name, { ...key, ...change, definitionShortcut: " _VLASTNI " });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.mutations.length, 1);
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: "_VLASTNI", year: 2026 });
    const entity = Object.entries(fake.mutations[0].variables).find(([k]) => k !== "definitionXMLTransfer")[1];
    assert.ok(!JSON.stringify(entity).includes("_VLASTNI"), `${name}: parameter leaked into the input`);

    fake.mutations.length = 0;
    const explicit = await call(name, { ...key, ...change, year: 2025, definitionShortcut: "_VLASTNI" });
    assert.ok(!explicit.isError, text(explicit));
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: "_VLASTNI", year: 2025 });

    fake.mutations.length = 0;
    const plain = await call(name, { ...key, ...change });
    assert.ok(!plain.isError, text(plain));
    assert.deepEqual(fake.mutations[0].variables.definitionXMLTransfer, { shortCut: definition, year: 2026 });
  });
}

test("definitionShortcut alone is not a change (key-only update refused)", async () => {
  const r = await call("update_centre", { shortCut: "STR1", definitionShortcut: "_STR" });
  assert.ok(r.isError);
  assert.match(text(r), /jen identifikaci záznamu/);
  assert.equal(fake.mutations.length, 0);
});

test("explicit year without the record lists the years it exists in", async () => {
  fake.records = [2025, 2026];
  const r = await call("update_centre", { shortCut: "STR1", name: "x", year: 2024 });
  assert.ok(r.isError);
  assert.match(text(r), /Zkratka "STR1" existuje jen v roce 2025, 2026; v roce 2024 by Money založil nový záznam/);
  assert.equal(fake.mutations.length, 0);
});

test("account chart message names the account", async () => {
  fake.records = [2025];
  const r = await call("update_account_chart", { account: "311000", name: "x" });
  assert.match(text(r), /Chyba: Účet "311000" existuje jen v roce 2025/);
});

test("default year is the latest accounting year of the agenda, not the calendar year", async () => {
  fake.years = [2030, 2029];
  fake.records = [2029];
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /v roce 2030 by Money/);
  fake.records = [2030];
  fake.mutations.length = 0;
  const ok = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(!ok.isError, text(ok));
  assert.equal(fake.mutations[0].variables.definitionXMLTransfer.year, 2030);
});

test("lookup and years query run against the agenda pinned at the start of the call (#1)", async () => {
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(!r.isError, text(r));
  const years = fake.queries.filter((q) => /\byears\s*\{/.test(q.query));
  assert.equal(years.length, 1);
  for (const q of fake.queries) assert.equal(q.agendaGuid, "00000000-0000-4000-8000-0000000000aa");
});

test("missing record in every year still reports it does not exist", async () => {
  fake.records = [];
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /neexistuje/);
  assert.equal(yearQueries(), 0, "no years query when the lookup already refused");
  assert.equal(fake.mutations.length, 0);
});

test("agenda without accounting years → refused, asks for year", async () => {
  fake.years = [];
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /Nepodařilo se zjistit aktuální účetní rok/);
  assert.equal(fake.mutations.length, 0);
});

test("failing years query → refused, nothing sent", async () => {
  fake.failYears = true;
  const r = await call("update_centre", { shortCut: "STR1", name: "x" });
  assert.ok(r.isError);
  assert.match(text(r), /nepodařilo před zápisem načíst/);
  assert.equal(fake.mutations.length, 0);
});

test("year alone is not a change (key-only update refused)", async () => {
  const r = await call("update_centre", { shortCut: "STR1", year: 2026 });
  assert.ok(r.isError);
  assert.match(text(r), /jen identifikaci záznamu/);
  assert.equal(fake.queries.length, 0);
});

test("non-integer year is rejected by input validation", async () => {
  const r = await call("update_centre", { shortCut: "STR1", name: "x", year: 2025.5 });
  assert.ok(r.isError);
  assert.equal(fake.mutations.length, 0);
});

test("non-yearly update (parameter) sends no definitionXMLTransfer", async () => {
  fake.records = [2026];
  const r = await call("update_parameter", { name: "Barva", measureUnit: "ks" });
  assert.ok(!r.isError, text(r));
  assert.ok(!("definitionXMLTransfer" in fake.mutations[0].variables));
});

// The definition shortcut sent with the year must equal the schema default of
// each mutation, otherwise naming the year would also switch the definition.
// Text match: works even when the schema copy does not parse.
const schemaPath = process.env.MONEY_S3_SCHEMA ?? new URL("../docs/schema.graphql", import.meta.url);
const schemaText = readFileSync(schemaPath, "utf8");
test("definition shortcuts equal the schema defaults; DefinitionXMLTransferRefInput has year", () => {
  assert.match(schemaText, /input DefinitionXMLTransferRefInput \{\s*shortCut: String!\s*year: Int\s*\}/);
  for (const { mutation, definition } of Object.values(YEARLY)) {
    const m = schemaText.match(new RegExp(`\\b${mutation}\\([^)]*?definitionXMLTransfer: DefinitionXMLTransferRefInput = \\{\\s*shortCut: "([^"]+)"`));
    assert.ok(m, `${mutation}: no definitionXMLTransfer default in schema`);
    assert.equal(m[1], definition, mutation);
  }
});
