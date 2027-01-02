// Quantity of stock document items (#21): `StockItemInput.unitOfMeasure` is
// deprecated in favour of `amount` (production schema 2026-12-12), so create and
// update of all six stock documents send `amount` and never `unitOfMeasure`.
// The old parameter name `unitOfMeasure` was removed (#41): a call that still
// uses it is refused with a clear error pointing to `amount` (the Zod object
// would otherwise drop it silently and lose the quantity), nothing is sent.
// Also checks that the contract helpers flag deprecated schema members.
// Real tool handlers from dist/ run through an in-memory MCP client against a
// fake MoneyS3Client. All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { registerWarehouseTools } from "../dist/tools/warehouse.js";
import { buildSchema, getVariableValues, parse } from "graphql";
import { deprecatedInputs, schema, validateRequest } from "../scripts/contract-lib.mjs";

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
let tools;

before(async () => {
  server = new McpServer({ name: "test", version: "0.0.0" });
  registerWarehouseTools(server, fake);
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

async function call(name, args) {
  // A transfer note needs a target warehouse other than the items' (#78).
  if (name === "create_transfer_note") args = { transferWarehouseCode: "S2", ...args };
  try {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
    return { ok: !res.isError, text };
  } catch (err) {
    return { ok: false, text: String(err?.message ?? err) };
  }
}

/** The single recorded mutation: its document and first input variable. */
function sent() {
  assert.equal(fake.mutations.length, 1);
  const { mutation, variables } = fake.mutations[0];
  return { mutation, variables, input: Object.values(variables)[0] };
}

const DOCS = ["received_slip", "issued_slip", "sale_slip", "transfer_note", "received_delivery_note", "issued_delivery_note"];
const ITEM = { description: "Zboží", unitPriceHc: 50, vatRate: 12, priceType: "WITH_VAT" };

function args(kind, item) {
  return kind === "create"
    ? { dateOfIssue: "2026-12-01", items: [item] }
    : { documentNumber: "D0001", items: [item] };
}

test("production schema: StockItemInput.amount exists, unitOfMeasure is deprecated", () => {
  const fields = schema.getType("StockItemInput").getFields();
  assert.ok(fields.amount, "StockItemInput.amount");
  assert.equal(fields.amount.deprecationReason, undefined);
  assert.match(fields.unitOfMeasure.deprecationReason ?? "", /Amount/);
});

for (const doc of DOCS) {
  // update_* of stock documents take no items: Money ignores them (#24).
  for (const kind of ["create"]) {
    const name = `${kind}_${doc}`;

    test(`${name}: amount is sent as amount, never unitOfMeasure; request matches the schema`, async () => {
      const res = await call(name, args(kind, { ...ITEM, amount: 3 }));
      assert.equal(res.ok, true, res.text);
      const { mutation, variables, input } = sent();
      assert.equal(input.items[0].amount, 3);
      assert.equal("unitOfMeasure" in input.items[0], false);
      const { errors, deprecated } = validateRequest(mutation, variables);
      assert.deepEqual(errors, []);
      assert.deepEqual(deprecated, []);
    });

    for (const [label, extra] of [
      ["alone", { unitOfMeasure: 4 }],
      ["together with amount", { amount: 4, unitOfMeasure: 4 }],
    ]) {
      test(`${name}: removed unitOfMeasure ${label} is refused with a hint to use amount, nothing is sent`, async () => {
        const res = await call(name, args(kind, { ...ITEM, ...extra }));
        assert.equal(res.ok, false, res.text);
        assert.match(res.text, /unitOfMeasure byl odebrán/);
        assert.match(res.text, /amount/);
        assert.equal(fake.mutations.length, 0);
      });
    }

    test(`${name}: inputSchema offers amount and no longer unitOfMeasure`, () => {
      const item = tools.get(name).inputSchema.properties.items.items;
      assert.ok(item.properties.amount, "amount parameter");
      assert.equal("unitOfMeasure" in item.properties, false);
    });
  }
}

test("contract helpers flag a deprecated input field in the variables", () => {
  const mutation = "mutation ($receivedSlip: InStoreDocumentInput!) { createReceivedSlip(receivedSlip: $receivedSlip) { guid isSuccess } }";
  const { errors, deprecated } = validateRequest(mutation, {
    receivedSlip: { dateOfIssue: "2026-12-01", items: [{ description: "x", unitOfMeasure: 1 }] },
  });
  assert.deepEqual(errors, []);
  assert.equal(deprecated.length, 1);
  assert.match(deprecated[0], /StockItemInput\.unitOfMeasure/);
});

// #40: CLAUDE.md promises that a deprecated enum *value* reached through the
// variables is flagged too. The production schema has none today, so the check
// runs against a small schema of its own.
test("contract helpers flag a deprecated enum value in the variables (also nested in lists)", () => {
  const mini = buildSchema(`
    enum Kind { NEW OLD @deprecated(reason: "Use NEW") }
    input Item { kind: Kind kinds: [Kind] }
    input Doc { kind: Kind items: [Item] }
    type Query { docs(where: Doc): Int }
  `);
  const op = parse("query ($where: Doc) { docs(where: $where) }").definitions[0];
  const run = (where) => {
    const coerced = getVariableValues(mini, op.variableDefinitions, { where });
    assert.equal(coerced.errors, undefined);
    const out = [];
    deprecatedInputs(mini.getType("Doc"), coerced.coerced.where, "$where", out);
    return out;
  };
  assert.deepEqual(run({ kind: "NEW", items: [{ kind: "NEW", kinds: ["NEW"] }] }), []);
  const found = run({ kind: "OLD", items: [{ kinds: ["NEW", "OLD"] }] });
  assert.equal(found.length, 2, found.join("\n"));
  assert.match(found[0], /Kind\.OLD \(\$where\.kind\) is deprecated: Use NEW/);
  assert.match(found[1], /Kind\.OLD \(\$where\.items\.kinds\)/);
});

for (const doc of DOCS) {
  test(`update_${doc}: no items parameter (Money ignores items of a stock document update, #24)`, () => {
    assert.equal(tools.get(`update_${doc}`).inputSchema.properties.items, undefined);
  });
}
