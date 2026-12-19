// Update of documents with items (#17):
//  - `items: []` on any update is rejected, nothing is sent,
//  - items sent by an update require amount, unitPriceHc, vatRate and priceType
//    (invoices, orders) or vatRate and priceType (stock documents),
//  - update of orders / offers / inquiries does not require or send `dateOfIssue`,
//  - every update tool with items says that items are replaced and what is lost,
//  - stock document updates still require the complete item list — NOT "always
//    items: []" (how Money S3 treats items there is unverified until #24).
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { registerInvoiceTools } from "../dist/tools/invoices.js";
import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { registerOrderTools } from "../dist/tools/orders.js";

const GUID = "00000000-0000-4000-8000-000000000001";
const AGENDA = "aaaaaaaa-0000-0000-0000-000000000001";

/** Fake MoneyS3Client: every lookup finds exactly one record, records mutations. */
const fake = {
  mutations: [],
  getAgendaGuid() {
    return AGENDA;
  },
  async query(query, variables) {
    if (/importStatus/.test(query)) return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
    if (/\byears\s*\{/.test(query)) return { years: [{ id: "001", year: 2026 }] };
    // Articles referenced by GUID (#24): each has a catalogue number Money pairs by.
    if (/query ArticlePairingKeys/.test(query)) {
      const guids = variables?.where?.guid?.in ?? [];
      return { articles: { totalCount: guids.length, items: guids.map((guid) => ({ guid, catalogue: "KAT-1" })) } };
    }
    const root = query.match(/\{\s*(\w+)\(skip/)[1];
    return {
      [root]: {
        totalCount: 1,
        items: [{ __typename: "X", id: 1, year: 2026, isDeleted: false, guid: GUID, code: "HL" }],
      },
    };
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

let client;
let server;
let tools; // name → tool definition from tools/list

before(async () => {
  server = new McpServer({ name: "test", version: "0.0.0" });
  for (const register of [registerInvoiceTools, registerWarehouseTools, registerOrderTools]) {
    register(server, fake);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const listed = await client.listTools();
  tools = new Map(listed.tools.map((t) => [t.name, t]));
});

after(async () => {
  await client?.close();
  await server?.close();
});

beforeEach(() => {
  fake.mutations.length = 0;
});

/** Call a tool; returns { ok, text } whether the SDK throws or returns isError on invalid input. */
async function call(name, args) {
  try {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
    return { ok: !res.isError, text };
  } catch (err) {
    return { ok: false, text: String(err?.message ?? err) };
  }
}

/** Input object of the single recorded mutation. */
function sentInput() {
  assert.equal(fake.mutations.length, 1);
  return Object.values(fake.mutations[0].variables)[0];
}

const INVOICE_UPDATES = ["update_issued_invoice", "update_received_invoice"];
const IN_STORE_UPDATES = [
  "update_received_slip",
  "update_issued_slip",
  "update_sale_slip",
  "update_transfer_note",
  "update_received_delivery_note",
  "update_issued_delivery_note",
];
const ORDER_UPDATES = [
  "update_received_order",
  "update_issued_order",
  "update_received_offer",
  "update_issued_offer",
  "update_received_inquiry",
  "update_issued_inquiry",
];
const REPLACING_UPDATES = [...INVOICE_UPDATES, ...ORDER_UPDATES];

/** Minimal identifying args per update tool family. */
function baseArgs(name) {
  if (INVOICE_UPDATES.includes(name)) return { guid: GUID };
  return { documentNumber: "D0001" };
}

function validItem() {
  return { description: "Zboží", amount: 2, unitPriceHc: 50, vatRate: 12, priceType: "WITH_VAT" };
}

test("all expected update tools are registered", () => {
  for (const name of [...REPLACING_UPDATES, ...IN_STORE_UPDATES]) assert.ok(tools.has(name), `${name} is registered`);
});

for (const name of REPLACING_UPDATES) {
  test(`${name}: items: [] is rejected and nothing is sent`, async () => {
    const res = await call(name, { ...baseArgs(name), description: "x", items: [] });
    assert.equal(res.ok, false, res.text);
    assert.equal(fake.mutations.length, 0);
  });

  test(`${name}: complete items are sent with the given VAT rate and price type`, async () => {
    const res = await call(name, { ...baseArgs(name), items: [validItem(name)] });
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.equal(input.items.length, 1);
    assert.equal(input.items[0].vatRate, 12);
    assert.equal(input.items[0].priceType, "WITH_VAT");
  });

  test(`${name}: item centre / job order / operation / discount are mapped`, async () => {
    const item = {
      ...validItem(name),
      discountPercentage: 5,
      centreShortCut: "C1",
      jobOrderShortCut: "Z1",
      operationShortCut: "O1",
    };
    const res = await call(name, { ...baseArgs(name), items: [item] });
    assert.equal(res.ok, true, res.text);
    const sent = sentInput().items[0];
    assert.equal(sent.discountPercentage, 5);
    assert.deepEqual(sent.centre, { shortCut: "C1" });
    assert.deepEqual(sent.jobOrder, { shortCut: "Z1" });
    assert.deepEqual(sent.operation, { shortCut: "O1" });
  });

  const required = ["amount", "unitPriceHc", "vatRate", "priceType"];
  for (const missing of required) {
    test(`${name}: item without ${missing} is rejected`, async () => {
      const item = { ...validItem(name) };
      delete item[missing];
      const res = await call(name, { ...baseArgs(name), items: [item] });
      assert.equal(res.ok, false, res.text);
      assert.match(res.text, new RegExp(missing));
      assert.equal(fake.mutations.length, 0);
    });
  }
}

for (const name of REPLACING_UPDATES) {
  test(`${name}: items: [] gets a Czech explanation`, async () => {
    const res = await call(name, { ...baseArgs(name), description: "x", items: [] });
    assert.match(res.text, /alespoň 1 položku/);
  });

  test(`${name}: header-only update is accepted and sends no items`, async () => {
    const res = await call(name, { ...baseArgs(name), description: "Nový popis" });
    assert.equal(res.ok, true, res.text);
    assert.equal("items" in sentInput(), false);
  });

  test(`${name}: description says items are replaced and what gets lost`, () => {
    const tool = tools.get(name);
    const itemsDesc = tool.inputSchema.properties.items?.description ?? "";
    assert.match(itemsDesc, /NAHRADÍ všechny existující položky/);
    assert.match(itemsDesc, /ztratí/);
    assert.match(itemsDesc, /středis/);
    assert.match(itemsDesc, /zakázk/);
    assert.match(itemsDesc, /činnost/);
    assert.match(itemsDesc, /nenabízí/);
    assert.match(tool.description, /NAHRAZUJÍ/);
    const itemSchema = tool.inputSchema.properties.items.items;
    for (const field of ["amount", "unitPriceHc", "vatRate", "priceType"]) {
      assert.ok(itemSchema.required.includes(field), `${field} required`);
    }
  });
}

for (const name of ORDER_UPDATES) {
  test(`${name}: update without dateOfIssue does not send it`, async () => {
    const schema = tools.get(name).inputSchema;
    assert.deepEqual(schema.required, ["documentNumber"]);
    const res = await call(name, { documentNumber: "D0001", description: "Jen popis" });
    assert.equal(res.ok, true, res.text);
    assert.deepEqual(sentInput(), { documentNumber: "D0001", description: "Jen popis" });
  });

  test(`${name}: dateOfIssue is sent when given`, async () => {
    const res = await call(name, { documentNumber: "D0001", dateOfIssue: "2026-12-01" });
    assert.equal(res.ok, true, res.text);
    assert.equal(sentInput().dateOfIssue, "2026-12-01");
  });

  test(`${name}: priceType accepts ONLY_BASE (OrderPriceType)`, async () => {
    const res = await call(name, { documentNumber: "D0001", items: [{ ...validItem(name), priceType: "ONLY_BASE" }] });
    assert.equal(res.ok, true, res.text);
    assert.equal(sentInput().items[0].priceType, "ONLY_BASE");
  });
}

// Money changes only description / documentTitle of a stock document and never its items
// (verified in the TEST agenda, #24): update_* take no items and always send items: [].
for (const name of IN_STORE_UPDATES) {
  test(`${name}: header-only update sends items: [] and description / documentTitle`, async () => {
    const res = await call(name, { documentNumber: "D0001", description: "Jen popis", documentTitle: "Nadpis" });
    assert.equal(res.ok, true, res.text);
    const input = sentInput();
    assert.deepEqual(input.items, []);
    assert.equal(input.description, "Jen popis");
    assert.equal(input.documentTitle, "Nadpis");
  });

  for (const field of ["textBeforePrices", "textBehindPrices", "note", "dateOfIssue"]) {
    test(`${name}: ${field} is no parameter (Money ignores it on a stock document)`, () => {
      assert.equal(tools.get(name).inputSchema.properties[field], undefined);
    });
  }

  test(`${name}: the description says Money changes only the description and the title`, () => {
    assert.match(tools.get(name).description, /mění jen popis \(description\) a nadpis \(documentTitle\)/);
  });
}

test("create of orders still requires dateOfIssue; create items keep optional VAT", async () => {
  const schema = tools.get("create_issued_order").inputSchema;
  assert.ok(schema.required.includes("dateOfIssue"));
  const res = await call("create_issued_order", {
    dateOfIssue: "2026-12-01",
    items: [{ description: "Zboží", amount: 1 }],
  });
  assert.equal(res.ok, true, res.text);
  const input = sentInput();
  assert.equal("vatRate" in input.items[0], false);
  assert.equal(input.dateOfIssue, "2026-12-01");
});

test("create of orders still maps the numerical series", async () => {
  const res = await call("create_issued_order", { dateOfIssue: "2026-12-01", numericalSeriePrefix: "OV" });
  assert.equal(res.ok, true, res.text);
  assert.deepEqual(sentInput().numericalSerie, { prefix: "OV" });
});

test("create of in-store documents keeps optional VAT and maps item discount / centre", async () => {
  const res = await call("create_received_slip", {
    dateOfIssue: "2026-12-01",
    items: [{ description: "Zboží", amount: 2, discountPercentage: 5, centreShortCut: "C1" }],
  });
  assert.equal(res.ok, true, res.text);
  const sent = sentInput().items[0];
  assert.equal("vatRate" in sent, false);
  assert.equal(sent.discountPercentage, 5);
  assert.deepEqual(sent.centre, { shortCut: "C1" });
});
