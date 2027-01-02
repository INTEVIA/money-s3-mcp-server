// Unknown keys in write arguments (#46, decisions 15 and 16): create_/update_
// tools refuse unknown (mistyped) keys at every level — top level, nested
// objects and objects in lists — and nothing is read or sent. Of the keys the
// corresponding read tool (get_*, or list_* without a get_*) returns, only the
// read-only ones (no counterpart in the mutation's input type) and empty values
// are dropped silently; references are mapped onto parameters and writable
// data without a parameter is refused (#50, see test/read-references.test.mjs).
// Keys are handled only at the level where the read returns them (an item's
// discountPercentage written at the top level is refused as unknown).
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client; all data is synthetic, nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerCompanyTools } from "../dist/tools/companies.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerAccountingTools } from "../dist/tools/accounting.js";
import { registerEmployeeTools } from "../dist/tools/employees.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";
import {
  KnownKeysObject,
  unchangeableFieldsOf,
  WRITE_READ_SOURCES,
  inputTypeAt,
  closestKnownKey,
  ignoredKeysForWriteTool,
  readTreeAt,
  readTreeForWriteTool,
  recordFieldTree,
  rejectUnknownKeys,
  unknownKeysMessage,
  writeEntity,
} from "../dist/helpers/unknown-keys.js";
import { INPUT_TYPE_FIELDS } from "../dist/helpers/write-inputs.generated.js";
import { z } from "zod";
import { defineTool } from "../dist/helpers/tool.js";
import { callToolOrInvalid } from "./support/validation.mjs";
import { kindOf, unwrap } from "./zod-schema.mjs";

const GUID = "11111111-2222-3333-4444-555555555555";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";
const REGISTER = [
  registerImportStatusTools, registerAgendaTools, registerCodebookTools, registerInvoiceTools,
  registerCompanyTools, registerDocumentTools, registerWarehouseTools, registerOrderTools,
  registerAccountingTools, registerEmployeeTools,
];

const fake = {
  queries: [],
  mutations: [],
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    this.queries.push({ query, variables });
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    return { [root]: { totalCount: 1, items: [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID }] } };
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

/** name → the input schema defineTool() registered (ZodObject or raw shape). */
const registered = new Map();
let client;
let tools;

before(async () => {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  const originalRegisterTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    registered.set(name, config.inputSchema);
    return originalRegisterTool(name, config, handler);
  };
  for (const register of REGISTER) register(server, fake);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  tools = (await client.listTools()).tools;
});
after(() => client?.close());
beforeEach(() => {
  fake.queries.length = 0;
  fake.mutations.length = 0;
});

/** Call a tool; an input validation error (-32602 from the SDK) becomes an error result. */
const call = (name, args) => callToolOrInvalid(client, name, args);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const writeTools = () => [...registered.keys()].filter((n) => /^(create|update)_/.test(n));

const INVOICE = { dateOfIssue: "2026-01-15", dateOfTaxing: "2026-01-15", dateOfMaturity: "2026-01-29" };
const ITEM = { description: "x", amount: 2, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" };

test("create_issued_invoice: the issue's call (discount instead of discountPercentage, bogusTop) is refused", async () => {
  const r = await call("create_issued_invoice", {
    ...INVOICE,
    items: [{ description: "x", amount: 2, unitPriceHc: 10, vatRate: 21, discount: 50 }],
    bogusTop: "y",
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole items\[0\]\.discount — nic se neodeslalo/);
  assert.match(text(r), /Neznámé pole bogusTop — nic se neodeslalo/);
  // The agent learns the right name from the closest match and the allowed fields
  assert.match(text(r), /nejspíš items\[0\]\.discount → discountPercentage/);
  assert.match(text(r), /Povolená pole v items\[0\]: /);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("create_issued_invoice: a mistyped top-level key alone is refused", async () => {
  const r = await call("create_issued_invoice", { ...INVOICE, items: [ITEM], varibleSymbol: "2026001" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole varibleSymbol/);
  assert.equal(fake.mutations.length, 0);
});

test("update_issued_invoice: a valid field plus a mistyped one is refused before the lookup", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, description: "Popis", descripton: "Popis" });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole descripton/);
  assert.equal(fake.queries.length, 0, "nothing may be read either");
  assert.equal(fake.mutations.length, 0);
});

test("update_issued_invoice: a mistyped item key is refused", async () => {
  const r = await call("update_issued_invoice", { guid: GUID, items: [{ ...ITEM, discount: 50 }] });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole items\[0\]\.discount/);
  assert.equal(fake.mutations.length, 0);
});

test("update_issued_invoice: read-only keys returned by get_issued_invoice are dropped silently", async () => {
  const r = await call("update_issued_invoice", {
    guid: GUID,
    id: 1, // the id of the record the key finds (#61)
    totalWithVatHc: 24.2,
    remainingAmountToPayHc: 24.2,
    lastChangeDate: "2026-01-15",
    vatRateSummary: null,
    payments: [],
    __typename: "IssuedInvoice",
    items: [{ ...ITEM, type: "NORMAL", plu: null, __typename: "IssuedInvoiceItem" }],
  });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.mutations.length, 1);
  const sent = JSON.stringify(fake.mutations[0].variables);
  for (const key of ["totalWithVatHc", "remainingAmountToPayHc", "lastChangeDate", "vatRateSummary", "payments", "plu", "__typename"]) {
    assert.ok(!sent.includes(`"${key}"`), `${key} was sent`);
  }
});

test("create_issued_invoice: writable data of get_issued_invoice without a parameter is refused, nothing is sent (#50)", async () => {
  const r = await call("create_issued_invoice", {
    ...INVOICE,
    vatRateSummary: { vatRate: 21, totalWithoutVat: 20, totalVat: 4.2 },
    items: [{ ...ITEM, plu: "12", serialNumber: "SN1", stockItem: { description: "Zásoba" } }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Pole vatRateSummary vrací get_issued_invoice, ale create_issued_invoice ho nezapisuje — nic se neodeslalo/);
  assert.match(text(r), /Pole items\[0\]\.plu vrací get_issued_invoice/);
  assert.match(text(r), /Pole items\[0\]\.serialNumber/);
  assert.match(text(r), /Pole items\[0\]\.stockItem/);
  assert.equal(fake.queries.length, 0);
  assert.equal(fake.mutations.length, 0);
});

test("update_issued_invoice: writable data of get_issued_invoice without a parameter that differs from the stored record is refused (#54)", async () => {
  // The fake's stored record has none of these fields → they all differ
  const r = await call("update_issued_invoice", {
    guid: GUID,
    vatRateSummary: { vatRate: 21, totalWithoutVat: 20, totalVat: 4.2 },
    items: [{ ...ITEM, plu: "12", serialNumber: "SN1", stockItem: { description: "Zásoba" } }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /nejdou přes update_issued_invoice změnit — nic se neodeslalo/);
  assert.match(text(r), /vatRateSummary \(uloženo null, zadáno \{"vatRate":21/);
  assert.match(text(r), /items\[0\]\.plu \(uloženo u položky na stejném indexu null, zadáno "12"\)/);
  assert.match(text(r), /items\[0\]\.serialNumber/);
  assert.match(text(r), /items\[0\]\.stockItem/);
  assert.match(text(r), /Položky se porovnávají podle pořadí/);
  assert.equal(fake.queries.length, 1, "only the read-before-write lookup");
  assert.equal(fake.mutations.length, 0);
});

// In-store updates take no items (#24), so the copy goes into create_received_slip.
test("create_received_slip: a stock item copied from get_received_slip goes through with its references, a typo does not", async () => {
  const item = { description: "Položka", amount: 1, vatRate: 21, priceType: "WITHOUT_VAT" };
  const ok = await call("create_received_slip", {
    dateOfIssue: "2026-01-15",
    // get_received_slip returns the items as stockItems { …, warehouse { code }, article { … } }
    items: [{ ...item, sequence: 1, amountUnit: "ks", article: { guid: GUID }, warehouse: { code: "HL" } }],
  });
  assert.ok(!ok.isError, text(ok));
  assert.equal(fake.mutations.length, 1);
  const [sentItem] = Object.values(fake.mutations[0].variables)[0].items;
  assert.deepEqual(sentItem.warehouse, { code: "HL" });
  // Money pairs the article by its catalogue, not the GUID (#24).
  assert.deepEqual(sentItem.article, { guid: GUID, catalogue: "KAT-1" });
  assert.equal("sequence" in sentItem, false);

  fake.mutations.length = 0;
  const bad = await call("create_received_slip", { dateOfIssue: "2026-01-15", items: [{ ...item, amont: 2 }] });
  assert.ok(bad.isError, text(bad));
  assert.match(text(bad), /Neznámé pole items\[0\]\.amont/);
  assert.equal(fake.mutations.length, 0);
});

// #49: in a nested level zod hands _parse a ParseInputLazyPath whose `path`
// is a prototype getter; dropping an ignored key must keep it, else a child
// that reads the path (a default, an error) throws "… is not iterable".
test("#49 create_issued_invoice: an item with an ignored key and a missing defaulted field goes through", async () => {
  const noDefault = { ...ITEM };
  delete noDefault.priceType;
  const r = await call("create_issued_invoice", {
    ...INVOICE,
    items: [{ ...noDefault, centre: { shortCut: "S" }, type: "NORMAL", plu: null, __typename: "IssuedInvoiceItem" }],
  });
  assert.ok(!r.isError, text(r));
  assert.doesNotMatch(text(r), /is not iterable/);
  assert.equal(fake.mutations.length, 1);
  const sent = JSON.stringify(fake.mutations[0].variables);
  assert.ok(!sent.includes('"plu"'), "plu was sent");
  assert.ok(!sent.includes('"__typename"'), "__typename was sent");
  assert.deepEqual(fake.mutations[0].variables.issuedInvoice.items[0].centre, { shortCut: "S" }, "the centre reference is kept");
});

test("#49 update_received_order: an item with an ignored key and an invalid value gets a validation error", async () => {
  const item = { description: "Položka", amount: "abc", unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT", sequence: 1 };
  const r = await call("update_received_order", { documentNumber: "OP001", items: [item] });
  assert.ok(r.isError, text(r));
  assert.doesNotMatch(text(r), /is not iterable/);
  assert.match(text(r), /expected number, received string at items\[0\]\.amount/);
  assert.equal(fake.mutations.length, 0);
});

test("#49 update_received_order: an item with an ignored key and an unknown key names the unknown key", async () => {
  const item = { description: "Položka", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT", sequence: 1, bogus: 2 };
  const r = await call("update_received_order", { documentNumber: "OP001", items: [item] });
  assert.ok(r.isError, text(r));
  assert.doesNotMatch(text(r), /is not iterable/);
  assert.match(text(r), /Neznámé pole items\[0\]\.bogus/);
  assert.equal(fake.mutations.length, 0);
});

test("#49 KnownKeysObject keeps the path in nested objects and list items (direct parse)", () => {
  const ignored = new Map([["ignored", new Map()]]);
  const read = new Map([
    ["outer", new Map([["inner", ignored]])],
    ["rows", ignored],
  ]);
  const level = () => z.object({ a: z.number(), b: z.string().default("x") });
  const schema = rejectUnknownKeys({ outer: z.object({ inner: level() }), rows: z.array(level()) }, read);
  // Ignored (empty) key dropped + a defaulted field missing: the default is applied, nothing throws
  assert.deepEqual(
    schema.parse({ outer: { inner: { a: 1, ignored: null } }, rows: [{ a: 2, ignored: null }] }),
    { outer: { inner: { a: 1, b: "x" } }, rows: [{ a: 2, b: "x" }] },
  );
  // Ignored key dropped + an invalid value: a ZodError with the full path
  const bad = schema.safeParse({ outer: { inner: { a: "no", ignored: null } }, rows: [{ a: 1, ignored: null, bogus: 1 }] });
  assert.equal(bad.success, false);
  const paths = bad.error.issues.map((i) => i.path.join("."));
  assert.ok(paths.includes("outer.inner.a"), paths.join(", "));
  const unknown = bad.error.issues.find((i) => i.code === "unrecognized_keys");
  assert.deepEqual(unknown.path, ["rows", 0]);
  assert.match(unknown.message, /Neznámé pole rows\[0\]\.bogus/);
});

test("update_wage (no read tool): every unknown key is refused, also in employmentRelationships", async () => {
  const r = await call("update_wage", {
    personalNumber: "007", year: 2026, month: 1, employmentRelationships: [{ workedDays: 20, id: 1, workedDay: 1 }],
  });
  assert.ok(r.isError, text(r));
  assert.match(text(r), /Neznámé pole employmentRelationships\[0\]\.workedDay/);
  assert.equal(fake.mutations.length, 0);
});

test("read tools still accept their arguments as before (only create_/update_ are strict)", async () => {
  const r = await call("list_centres", { bogus: 1 });
  assert.ok(!r.isError, text(r));
});

test("every create_/update_ tool has a read source; each source tool exists and yields its record fields", () => {
  const names = writeTools();
  assert.ok(names.length > 60, `only ${names.length} write tools`);
  const entities = new Set(names.map(writeEntity));
  assert.deepEqual([...entities].sort(), Object.keys(WRITE_READ_SOURCES).sort(), "WRITE_READ_SOURCES drifted from the tools");
  for (const [entity, source] of Object.entries(WRITE_READ_SOURCES)) {
    if (source === null) continue;
    assert.match(source.tool, /^(get|list)_/, entity);
    assert.ok(registered.has(source.tool), `${entity}: read tool ${source.tool} is not registered`);
    const fields = recordFieldTree(source.query);
    assert.ok(["id", "guid", "shortCut", "account"].some((k) => fields.has(k)), `${entity}: no record key among ${[...fields]}`);
    assert.ok(!fields.has("items") || entity.match(/invoice|order|offer|inquiry|slip|note|document|statement|voucher/),
      `${entity}: the collection wrapper "items" must not count as a record field`);
  }
});

test("a write tool without a WRITE_READ_SOURCES entry fails at registration", () => {
  const stub = { registerTool() {} };
  assert.throws(
    () => defineTool(stub, "create_unknown_thing", "Vytvoří věc", {}, async () => ({ content: [] })),
    /WRITE_READ_SOURCES/,
  );
});

/**
 * Every ZodObject reachable from a schema (through the wrappers defineTool may
 * meet), with its path as the validator reports it (`["items", 0]`).
 */
function objectsIn(schema, path, out = []) {
  const s = unwrap(schema);
  switch (kindOf(s)) {
    case "object":
      out.push({ path, schema: s });
      for (const [k, v] of Object.entries(s.shape)) objectsIn(v, [...path, k], out);
      break;
    case "array":
      objectsIn(s._zod.def.element, [...path, 0], out);
      break;
    case "union":
      for (const o of s._zod.def.options) objectsIn(o, path, out);
      break;
    default:
      break;
  }
  return out;
}
const pathText = (path) => path.map((p) => (typeof p === "number" ? `[${p}]` : `.${p}`)).join("").replace(/^\./, "") || "(root)";

/** `value` placed at `path` inside an otherwise empty argument object. */
function atPath(path, value) {
  let out = value;
  for (let i = path.length - 1; i >= 0; i--) out = typeof path[i] === "number" ? [out] : { [path[i]]: out };
  return out;
}

test("every object of every create_/update_ input schema is strict (recursively)", () => {
  let nested = 0;
  for (const name of writeTools()) {
    const schema = registered.get(name);
    assert.ok(schema instanceof KnownKeysObject, `${name}: top level is not a KnownKeysObject`);
    for (const { path, schema: obj } of objectsIn(schema, [])) {
      assert.ok(obj instanceof KnownKeysObject, `${name}: ${pathText(path)} is not a KnownKeysObject`);
      assert.equal(kindOf(obj._zod.def.catchall), "never", `${name}: ${pathText(path)} is not strict`);
      if (path.length > 0) nested++;
    }
    // A key no read tool returns is refused with the Czech message
    const result = schema.safeParse({ __surelyUnknown__: 1 });
    assert.ok(!result.success, name);
    const issue = result.error.issues.find((i) => i.code === "unrecognized_keys");
    assert.ok(issue, `${name}: unknown key not refused`);
    assert.match(issue.message, /Neznámé pole __surelyUnknown__ — nic se neodeslalo/);
  }
  assert.ok(nested >= 25, `only ${nested} nested objects found — walker broken?`);
});

/** Issues of a parse that concern `key` at the level (its own path or an unrecognized key). */
function issuesFor(result, key) {
  if (result.success) return [];
  return result.error.issues.filter((i) => i.path[0] === key || (i.code === "unrecognized_keys" && i.keys.includes(key)));
}

test("every key the read tool returns at a level is handled there: read-only / empty dropped, writable refused or compared (#50, #54)", () => {
  let readOnly = 0;
  let writable = 0;
  let recorded = 0;
  for (const name of writeTools()) {
    for (const { path, schema: obj } of objectsIn(registered.get(name), [])) {
      const rules = obj.levelRules;
      assert.ok(rules, `${name}: ${pathText(path)} has no level rules`);
      const ignored = ignoredKeysForWriteTool(name, path);
      const inputType = inputTypeAt(name, path);
      const inputFields = new Set(Object.keys(INPUT_TYPE_FIELDS[inputType] ?? {}).map((f) => f.toLowerCase()));
      for (const key of rules.readOnly) {
        assert.ok(ignored.has(key), `${name}: ${pathText(path)}: ${key}`);
        // Read-only = no counterpart in the input type (derived from the schema)
        if (key !== "__typename") assert.ok(inputType && !inputFields.has(key.toLowerCase()), `${name}: ${pathText(path)}: ${key} is writable`);
        assert.deepEqual(issuesFor(obj.safeParse({ [key]: { anything: 1 } }), key), [], `${name}: ${pathText(path)}: read-only ${key} is refused`);
        readOnly++;
      }
      for (const key of rules.read.keys()) {
        if (key in obj.shape) continue;
        // An empty value (null from get_*) never blocks a write
        assert.deepEqual(issuesFor(obj.safeParse({ [key]: null }), key), [], `${name}: ${pathText(path)}: ${key}: null is refused`);
        if (rules.readOnly.has(key) || rules.references.has(key) || rules.aliases.has(key) || rules.relocated.has(key)) continue;
        if (rules.createIdentifiers.has(key)) {
          // create_*: the record's own guid from get_* is dropped (#54)
          assert.ok(name.startsWith("create_") && key === "guid", `${name}: ${pathText(path)}: ${key}`);
          assert.deepEqual(issuesFor(obj.safeParse({ [key]: GUID }), key), [], `${name}: ${pathText(path)}: guid is refused`);
          continue;
        }
        // Writable data the tool has no parameter for is never dropped unchecked:
        // create_* refuses it, update_* records it for the comparison with the stored record (#54)
        const result = obj.safeParse({ [key]: "x" });
        if (name.startsWith("update_")) {
          assert.deepEqual(issuesFor(result, key), [], `${name}: ${pathText(path)}: writable ${key} is refused`);
          // (other required fields of the level may be missing; then only the absence of issues counts)
          if (result.success) {
            assert.ok(
              unchangeableFieldsOf(result.data).some((f) => f.path.at(-1) === key && f.value === "x"),
              `${name}: ${pathText(path)}: writable ${key} is not recorded for the comparison`,
            );
            assert.equal(key in result.data, false, `${name}: ${pathText(path)}: ${key} is passed on`);
            recorded++;
          }
        } else {
          const issues = issuesFor(result, key);
          assert.ok(issues.some((i) => /nezapisuje — nic se neodeslalo/.test(i.message)), `${name}: ${pathText(path)}: writable ${key} is not refused`);
        }
        writable++;
      }
      for (const [key, refs] of rules.references) {
        for (const ref of refs) {
          assert.ok(ref.param in obj.shape, `${name}: ${pathText(path)}: ${key} → ${ref.param} is no parameter`);
          assert.equal(ref.path[0], key);
        }
      }
    }
  }
  assert.ok(readOnly > 300, `only ${readOnly} read-only keys`);
  assert.ok(writable > 300, `only ${writable} writable keys`);
  assert.ok(recorded > 0, `no writable key of update_* recorded for the comparison`);
});

test("every nested object of a write schema has its counterpart in the read (else nothing is ignored there)", () => {
  for (const name of writeTools()) {
    const entity = writeEntity(name);
    const source = WRITE_READ_SOURCES[entity];
    if (source === null) continue;
    const read = readTreeForWriteTool(name);
    for (const [param, field] of Object.entries(source.fields ?? {})) {
      // In-store update_* take no items (Money ignores them, #24); the mapping serves their create_*.
      if (!(param in registered.get(name).shape) && name.startsWith("update_") && param === "items") continue;
      assert.ok(param in registered.get(name).shape, `${entity}.fields: ${param} is not a parameter of ${name}`);
      assert.ok(read.has(field), `${entity}.fields: ${source.tool} does not return ${field}`);
    }
    for (const { path } of objectsIn(registered.get(name), [])) {
      let node = read;
      for (const part of path) if (typeof part === "string") node = node?.get(part);
      // definitionShortcut-like scalars are not objects; every object path must exist in the read
      assert.ok(node, `${name}: ${pathText(path)} has no counterpart in ${source.tool} — add it to fields`);
    }
  }
});

test("a key is ignored only where the read returns it: a parameter of another level is refused (every write tool)", () => {
  let checked = 0;
  let itemTools = 0;
  for (const name of writeTools()) {
    const schema = registered.get(name);
    const objects = objectsIn(schema, []);
    const params = new Set(objects.flatMap(({ schema: o }) => Object.keys(o.shape)));
    if (objects.some(({ path }) => path[0] === "items")) itemTools++;
    const read = readTreeForWriteTool(name);
    for (const { path, schema: obj } of objects) {
      const returnedHere = readTreeAt(read, path);
      for (const key of params) {
        if (key in obj.shape || returnedHere.has(key)) continue;
        // e.g. the item's discountPercentage at the top level, the header's variableSymbol in items[0]
        const result = schema.safeParse(atPath(path, { [key]: 1 }));
        const issue = result.success
          ? undefined
          : result.error.issues.find((i) => i.code === "unrecognized_keys" && i.keys.includes(key));
        assert.ok(issue, `${name}: ${key} (a parameter elsewhere) is silently dropped at ${pathText(path)}`);
        checked++;
      }
    }
  }
  assert.ok(itemTools >= 18, `only ${itemTools} write tools with items[] — walker broken?`);
  assert.ok(checked > 500, `only ${checked} cross-level keys checked`);
});

for (const name of ["create_issued_invoice", "update_issued_invoice"]) {
  const base = name.startsWith("create_") ? { ...INVOICE, items: [ITEM] } : { guid: GUID, items: [ITEM] };
  for (const key of ["discountPercentage", "vatRate", "priceType", "unitPriceHc"]) {
    test(`${name}: item field ${key} at the top level is refused, nothing is sent`, async () => {
      assert.equal(ignoredKeysForWriteTool(name).has(key), false, `${key} is ignored at the top level`);
      const r = await call(name, { ...base, [key]: key === "priceType" ? "WITHOUT_VAT" : 50 });
      assert.ok(r.isError, text(r));
      assert.match(text(r), new RegExp(`Neznámé pole ${key} — nic se neodeslalo`));
      assert.equal(fake.queries.length, 0);
      assert.equal(fake.mutations.length, 0);
    });
  }
  test(`${name}: header field variableSymbol inside an item is refused`, async () => {
    const r = await call(name, { ...base, items: [{ ...ITEM, variableSymbol: "2026001" }] });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /Neznámé pole items\[0\]\.variableSymbol/);
    assert.equal(fake.mutations.length, 0);
  });
}

test("the error message suggests the closest parameter and shortens a long list", async () => {
  assert.equal(closestKnownKey("discount", ["description", "discountPercentage", "amount"]), "discountPercentage");
  assert.equal(closestKnownKey("varibleSymbol", ["variableSymbol", "specificSymbol"]), "variableSymbol");
  assert.equal(closestKnownKey("zzzz", ["variableSymbol", "amount"]), undefined);
  const r = await call("create_issued_invoice", { ...INVOICE, items: [ITEM], varibleSymbol: "1" });
  assert.match(text(r), /nejspíš varibleSymbol → variableSymbol/);
  assert.match(text(r), /a \d+ dalších \(úplný seznam v inputSchema nástroje\)/);
});

test("typos stay refused: discount (company has it) is not ignored on invoices", async () => {
  // update_company: get_company returns discount, CompanyInput can write it, the tool cannot → refused
  assert.equal(ignoredKeysForWriteTool("update_company").has("discount"), false);
  const company = await call("update_company", { guid: GUID, name: "Firma", discount: 5 });
  assert.ok(company.isError, text(company));
  assert.match(text(company), /Pole discount \(uloženo null, zadáno 5\) nejde přes update_company změnit/);
  const created = await call("create_company", { name: "Firma", discount: 5 });
  assert.ok(created.isError, text(created));
  assert.match(text(created), /Pole discount vrací get_company, ale create_company ho nezapisuje/);
  for (const name of ["create_issued_invoice", "update_issued_invoice", "create_received_invoice", "update_received_invoice"]) {
    assert.equal(ignoredKeysForWriteTool(name).has("discount"), false, name);
    assert.equal(ignoredKeysForWriteTool(name, ["items", 0]).has("discount"), false, name);
  }
  assert.equal(fake.mutations.length, 0);
});

test("tools/list still declares additionalProperties: false for write tools and their items", () => {
  const invoice = tools.find((t) => t.name === "create_issued_invoice");
  assert.equal(invoice.inputSchema.additionalProperties, false);
  assert.equal(invoice.inputSchema.properties.items.items.additionalProperties, false);
});

test("the count of further allowed fields uses Czech plural (a 1 další / a 2–4 další / a N dalších)", () => {
  const known = (n) => Array.from({ length: n }, (_, i) => `field${i}`);
  const tail = (n) => unknownKeysMessage(["bogus"], [], known(15 + n)).match(/a (\d+) (\S+) \(úplný seznam/)?.slice(1);
  assert.deepEqual(tail(1), ["1", "další"]);
  assert.deepEqual(tail(2), ["2", "další"]);
  assert.deepEqual(tail(4), ["4", "další"]);
  assert.deepEqual(tail(5), ["5", "dalších"]);
  assert.deepEqual(tail(21), ["21", "dalších"]);
  assert.match(unknownKeysMessage(["bogus"], [], known(15)), /: field0, .*field14\.$/, "15 fields are all listed");
});

test("a schema derived with .extend() / .partial() / .pick() loses the get_* exception (documented)", () => {
  const strict = rejectUnknownKeys({ name: z.string().optional() }, new Map([["id", new Map()]]), "update_centre");
  assert.ok(strict instanceof KnownKeysObject);
  assert.equal(strict.safeParse({ name: "A", id: 7 }).success, true, "id from get_* is ignored");
  assert.equal(strict.safeParse({ name: "A", bogus: 1 }).success, false);
  for (const derived of [strict.extend({ note: z.string().optional() }), strict.partial(), strict.pick({ name: true })]) {
    assert.equal(derived instanceof KnownKeysObject, false);
    assert.equal(derived.safeParse({ name: "A", id: 7 }).success, false, "still strict, but id is refused now");
  }
  const rebuilt = rejectUnknownKeys({ ...strict.shape, note: z.string().optional() }, new Map([["id", new Map()]]), "update_centre");
  assert.equal(rebuilt.safeParse({ name: "A", note: "x", id: 7 }).success, true, "rebuild from the shape instead");
});
