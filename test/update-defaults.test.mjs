// Update tools must never change values the agent did not send (#10):
//  - no Zod `.default()` anywhere in an update_* input schema (recursively, incl. items),
//  - invoice items in an update require vatRate + priceType,
//  - updates of invoices, in-store documents and orders never send `numericalSerie`.
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { registerAgendaTools } from "../dist/tools/agenda.js";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerCompanyTools } from "../dist/tools/companies.js";
import { registerDocumentTools } from "../dist/tools/documents.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { registerOrderTools } from "../dist/tools/orders.js";
import { registerAccountingTools } from "../dist/tools/accounting.js";
import { registerEmployeeTools } from "../dist/tools/employees.js";
import { argsFor } from "../scripts/contract-lib.mjs";
import { callToolOrInvalid } from "./support/validation.mjs";
import { kindOf, unwrap } from "./zod-schema.mjs";

const GUID = "00000000-0000-4000-8000-000000000001";

const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

/**
 * Fake MoneyS3Client: the read-before-write lookup of every update_* tool (#5)
 * finds exactly one live record; mutations are recorded, every import finishes OK.
 */
const fakeClient = {
  mutations: [],
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)?.[1];
    if (!root) throw new Error("unexpected query in this test");
    // Key checks of create_* (#69): the key is free.
    if (/query CreateKeyCheck_/.test(query)) return { [root]: { totalCount: 0, items: [] } };
    return {
      [root]: {
        totalCount: 1,
        items: [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID, code: "HL", catalogue: "KAT-1" }],
      },
    };
  },
  async mutate(mutation, variables) {
    this.mutations.push({ mutation, variables });
    const key = mutation.match(/\{\s*(\w+)\(/)?.[1] ?? "unknown";
    return { [key]: { guid: GUID, isSuccess: true } };
  },
  async waitForImport(guid) {
    return { success: true, state: "OK", guid };
  },
  formatError(error) {
    return error instanceof Error ? error : new Error(String(error));
  },
};

const shapes = new Map(); // tool name → raw Zod shape
let client;
let server;

before(async () => {
  server = new McpServer({ name: "test", version: "0.0.0" });
  // Capture every registered input shape (defineTool() → registerTool()), then register normally.
  const originalRegisterTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    // create_/update_ tools register a strict ZodObject (#46), the others a raw shape
    shapes.set(name, config.inputSchema?.shape ?? config.inputSchema ?? {});
    return originalRegisterTool(name, config, handler);
  };
  for (const register of [
    registerImportStatusTools, registerAgendaTools, registerCodebookTools, registerInvoiceTools,
    registerCompanyTools, registerDocumentTools, registerWarehouseTools, registerOrderTools,
    registerAccountingTools, registerEmployeeTools,
  ]) {
    register(server, fakeClient);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

after(async () => {
  await client?.close();
  await server?.close();
});

beforeEach(() => {
  fakeClient.mutations.length = 0;
});

/** Paths (e.g. `items[].vatRate`) of every default / prefault / catch inside a schema (zod 4 `_zod.def`). */
function findDefaults(schema, path, out = []) {
  const def = schema?._zod?.def;
  if (!def) return out;
  switch (def.type) {
    case "default":
    case "prefault":
    case "catch":
      out.push(path || "(root)");
      findDefaults(def.innerType, path, out);
      break;
    case "optional":
    case "nullable":
    case "nonoptional":
    case "readonly":
      findDefaults(def.innerType, path, out);
      break;
    case "array":
      findDefaults(def.element, `${path}[]`, out);
      break;
    case "set":
      findDefaults(def.valueType, `${path}[]`, out);
      break;
    case "object":
      for (const [k, v] of Object.entries(def.shape)) findDefaults(v, path ? `${path}.${k}` : k, out);
      break;
    case "pipe":
      findDefaults(def.in, path, out);
      findDefaults(def.out, path, out);
      break;
    case "lazy":
      findDefaults(def.getter(), path, out);
      break;
    case "union":
      for (const o of def.options) findDefaults(o, path, out);
      break;
    case "intersection":
      findDefaults(def.left, path, out);
      findDefaults(def.right, path, out);
      break;
    case "tuple":
      def.items.forEach((it, i) => findDefaults(it, `${path}[${i}]`, out));
      break;
    case "record":
    case "map":
      findDefaults(def.valueType, `${path}{}`, out);
      break;
    default:
      break;
  }
  return out;
}

function shapeDefaults(shape) {
  return Object.entries(shape).flatMap(([k, v]) => findDefaults(v, k));
}

const text = (r) => r.content.map((c) => c.text ?? "").join("\n");

test("the recursive default finder sees nested defaults (self-check)", async () => {
  const { z } = await import("zod");
  const shape = {
    a: z.string().default("x"),
    items: z.array(z.object({ vatRate: z.number().default(21) })).optional(),
    ok: z.string().optional(),
  };
  assert.deepEqual(shapeDefaults(shape).sort(), ["a", "items[].vatRate"]);
});

test("all tools were captured", () => {
  // The exact count lives in test/tools.test.mjs only (#31); here it just has to
  // be the whole catalogue, so a new tool does not break this unrelated test.
  assert.ok(shapes.size > 150, `only ${shapes.size} tools captured`);
});

test("no update_* tool has a Zod .default() anywhere in its input schema (recursive)", () => {
  const updates = [...shapes.keys()].filter((n) => n.startsWith("update_"));
  assert.ok(updates.length > 30, `only ${updates.length} update tools found`);
  const offenders = updates
    .map((name) => [name, shapeDefaults(shapes.get(name))])
    .filter(([, paths]) => paths.length > 0)
    .map(([name, paths]) => `${name}: ${paths.join(", ")}`);
  assert.deepEqual(offenders, []);
});

test("create_issued_invoice keeps item defaults (21 %, without VAT)", async () => {
  assert.deepEqual(shapeDefaults(shapes.get("create_issued_invoice")).filter((p) => p.startsWith("items")).sort(), [
    "items[].priceType",
    "items[].vatRate",
  ]);
  const r = await client.callTool({
    name: "create_issued_invoice",
    arguments: {
      dateOfIssue: "2026-01-01", dateOfTaxing: "2026-01-01", dateOfMaturity: "2026-01-15",
      numericalSeriePrefix: "FV",
      items: [{ description: "Služba", amount: 1, unitPriceHc: 100 }],
    },
  });
  assert.ok(!r.isError, text(r));
  const input = fakeClient.mutations[0].variables.issuedInvoice;
  assert.deepEqual(input.numericalSerie, { prefix: "FV" }, "create still maps the numerical series");
  assert.equal(input.items[0].vatRate, 21);
  assert.equal(input.items[0].priceType, "WITHOUT_VAT");
});

for (const name of ["update_issued_invoice", "update_received_invoice"]) {
  test(`${name}: item without vatRate is a validation error and nothing is sent`, async () => {
    const r = await callToolOrInvalid(client, name, {
      guid: GUID, items: [{ description: "Služba", amount: 1, unitPriceHc: 100, priceType: "WITH_VAT" }],
    });
    assert.ok(r.isError, "expected a validation error");
    assert.match(text(r), /vatRate/);
    assert.equal(fakeClient.mutations.length, 0, "no mutation may be sent");
  });

  test(`${name}: item without priceType is a validation error and nothing is sent`, async () => {
    const r = await callToolOrInvalid(client, name, {
      guid: GUID, items: [{ description: "Služba", amount: 1, unitPriceHc: 100, vatRate: 12 }],
    });
    assert.ok(r.isError, "expected a validation error");
    assert.match(text(r), /priceType/);
    assert.equal(fakeClient.mutations.length, 0, "no mutation may be sent");
  });

  test(`${name}: items keep the stated VAT rate and price type`, async () => {
    const r = await client.callTool({
      name,
      arguments: {
        guid: GUID,
        items: [{ description: "Kniha", amount: 2, unitPriceHc: 50, vatRate: 0, priceType: "WITH_VAT" }],
      },
    });
    assert.ok(!r.isError, text(r));
    const vars = fakeClient.mutations[0].variables;
    const input = vars.issuedInvoice ?? vars.receivedInvoice;
    assert.equal(input.guid, GUID);
    assert.equal(input.items[0].vatRate, 0);
    assert.equal(input.items[0].priceType, "WITH_VAT");
  });
}

// Every update tool of a numbered document, with minimal valid arguments.
// Stock document updates require the complete item list (decision from #6).

const numberedDocumentUpdates = {
  update_issued_invoice: { guid: GUID, description: "x" },
  update_received_invoice: { guid: GUID, description: "x" },
  update_received_slip: { documentNumber: "P1", description: "x" },
  update_issued_slip: { documentNumber: "V1", description: "x" },
  update_sale_slip: { documentNumber: "PR1", description: "x" },
  update_transfer_note: { documentNumber: "T1", description: "x" },
  update_received_delivery_note: { documentNumber: "DL1", description: "x" },
  update_issued_delivery_note: { documentNumber: "DL2", description: "x" },
  update_received_order: { documentNumber: "D1", description: "x" },
  update_issued_order: { documentNumber: "D2", description: "x" },
  update_received_offer: { documentNumber: "D3", description: "x" },
  update_issued_offer: { documentNumber: "D4", description: "x" },
  update_received_inquiry: { documentNumber: "D5", description: "x" },
  update_issued_inquiry: { documentNumber: "D6", description: "x" },
};

/** True when `numericalSerie` appears anywhere in the value. */
function containsNumericalSerie(value) {
  if (Array.isArray(value)) return value.some(containsNumericalSerie);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([k, v]) => k === "numericalSerie" || containsNumericalSerie(v));
  }
  return false;
}

for (const [name, args] of Object.entries(numberedDocumentUpdates)) {
  test(`${name}: does not accept numericalSeriePrefix and never sends numericalSerie`, async () => {
    assert.ok(shapes.has(name), `${name} is not registered`);
    assert.equal("numericalSeriePrefix" in shapes.get(name), false, "update schema must not offer numericalSeriePrefix");
    // Even if a client sends it anyway, it is refused as an unknown key (#46) and never reaches Money.
    const r = await callToolOrInvalid(client, name, { ...args, numericalSeriePrefix: "XX" });
    assert.ok(r.isError, text(r));
    assert.match(text(r), /Neznámé pole numericalSeriePrefix/);
    assert.equal(fakeClient.mutations.length, 0);
  });
}

/** Paths of every `numericalSeriePrefix` key in a Zod shape (recursively, incl. items). */
function seriesPrefixPaths(schema, path) {
  const s = unwrap(schema);
  const t = kindOf(s);
  if (t === "object") return shapePrefixPaths(s.shape, path);
  if (t === "array") return seriesPrefixPaths(s._zod.def.element, `${path}[]`);
  return [];
}
function shapePrefixPaths(shape, path = "") {
  return Object.entries(shape).flatMap(([k, v]) => [
    ...(k === "numericalSeriePrefix" ? [`${path}${k}`] : []),
    ...seriesPrefixPaths(v, `${path}${k}.`),
  ]);
}

test("no update_* tool offers numericalSeriePrefix anywhere in its input schema (#31)", () => {
  const updates = [...shapes.keys()].filter((n) => n.startsWith("update_"));
  assert.ok(updates.length > 30, `only ${updates.length} update tools found`);
  const offenders = updates.flatMap((name) => shapePrefixPaths(shapes.get(name)).map((p) => `${name}: ${p}`));
  assert.deepEqual(offenders, []);
});

test("no update_* tool sends numericalSerie, even when numericalSeriePrefix is passed (#31)", async () => {
  // Generic over every update tool (not only the numbered documents above):
  // the posting documents share buildPostingInput(), which maps numericalSerie.
  const { tools } = await client.listTools();
  const updates = tools.filter((t) => t.name.startsWith("update_"));
  let sent = 0;
  for (const tool of updates) {
    fakeClient.mutations.length = 0;
    // With the unknown key the call is refused (#46); without it, it must go through.
    const refused = await callToolOrInvalid(client, tool.name, { ...argsFor(tool), numericalSeriePrefix: "XX" });
    assert.ok(refused.isError, `${tool.name}: numericalSeriePrefix was accepted`);
    assert.equal(fakeClient.mutations.length, 0, `${tool.name}: sent a mutation with numericalSeriePrefix`);
    const r = await client.callTool({ name: tool.name, arguments: argsFor(tool) });
    for (const m of fakeClient.mutations) {
      assert.equal(containsNumericalSerie(m.variables), false, `${tool.name} sent numericalSerie`);
    }
    if (fakeClient.mutations.length > 0) sent++;
    else assert.ok(r.isError, `${tool.name}: neither a mutation nor an error`);
  }
  // Most update tools must actually have reached the mutation, otherwise the
  // check above would pass vacuously.
  assert.ok(sent >= updates.length * 0.8, `only ${sent} of ${updates.length} update tools sent a mutation`);
});

test("update_warehouse_stock: sale price requires isWithVat and rounding, sends what was stated", async () => {
  for (const missing of ["isWithVat", "roundingSystem", "roundingMode"]) {
    const sp = { price: 100, isWithVat: true, roundingSystem: "UNITS", roundingMode: "UP" };
    delete sp[missing];
    const bad = await callToolOrInvalid(client, "update_warehouse_stock", {
      articleGuid: GUID, warehouseCode: "HL", salePrices: [sp],
    });
    assert.ok(bad.isError, `expected a validation error without ${missing}`);
    assert.match(text(bad), new RegExp(missing));
    assert.equal(fakeClient.mutations.length, 0);
  }

  const ok = await client.callTool({
    name: "update_warehouse_stock",
    arguments: {
      articleGuid: GUID, warehouseCode: "HL",
      salePrices: [{ price: 121, isWithVat: true, roundingSystem: "UNITS", roundingMode: "UP" }],
    },
  });
  assert.ok(!ok.isError, text(ok));
  const def = fakeClient.mutations[0].variables.warehouseStock.definitionSalePrices[0];
  assert.equal(def.isWithVat, true);
  assert.equal(def.roundingSystem, "UNITS");
  assert.equal(def.roundingMode, "UP");
});

test("create_warehouse_stock keeps sale price defaults", async () => {
  const r = await client.callTool({
    name: "create_warehouse_stock",
    arguments: { articleGuid: GUID, warehouseCode: "HL", salePrices: [{ price: 100 }] },
  });
  assert.ok(!r.isError, text(r));
  const def = fakeClient.mutations[0].variables.warehouseStock.definitionSalePrices[0];
  assert.equal(def.isWithVat, false);
  assert.equal(def.roundingSystem, "HUNDREDTHS");
  assert.equal(def.roundingMode, "MATHEMATICALLY");
});
