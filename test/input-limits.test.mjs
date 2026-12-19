// Length caps on tool inputs (#65, decision 20; kept after the zod 4 migration,
// #66, as a defence in depth against GHSA-mrhx-c7xc-m3w5). Every list and string
// of every tool's inputSchema declares maxItems / maxLength, and an oversized
// list is refused with a single issue before any of its elements is validated.
// Real tool handlers from dist/ run against the fake Money S3
// (scripts/fake-money.mjs); nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { callToolOrInvalid } from "./support/validation.mjs";
import {
  MAX_INPUT_LIST_ITEMS,
  MAX_INPUT_STRING_LENGTH,
  boundedInputLengths,
  isBounded,
} from "../dist/helpers/input-limits.js";
import { maxLengthOf, unwrap } from "./zod-schema.mjs";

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

const text = (r) => r.content.map((c) => c.text).join("\n");
const types = (node) => (Array.isArray(node.type) ? node.type : node.type === undefined ? [] : [node.type]);

/** Every array / string node of a JSON schema, with its path. */
function* walk(node, path) {
  if (!node || typeof node !== "object") return;
  if (types(node).includes("array")) yield { kind: "array", node, path };
  if (types(node).includes("string") && node.enum === undefined && node.const === undefined) {
    yield { kind: "string", node, path };
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) yield* walk(child, `${path}.${key}`);
  if (node.items) yield* walk(node.items, `${path}[]`);
  for (const k of ["anyOf", "oneOf", "allOf"]) for (const [i, child] of (node[k] ?? []).entries()) yield* walk(child, `${path}|${k}${i}`);
  if (node.additionalProperties && typeof node.additionalProperties === "object") yield* walk(node.additionalProperties, `${path}{}`);
}

test("every list and string in every tool's inputSchema declares maxItems / maxLength", () => {
  assert.ok(tools.length > 150, `expected all tools, got ${tools.length}`);
  const missing = [];
  let arrays = 0;
  let strings = 0;
  for (const tool of tools) {
    for (const { kind, node, path } of walk(tool.inputSchema, tool.name)) {
      if (kind === "array") {
        arrays++;
        if (typeof node.maxItems !== "number" || node.maxItems > MAX_INPUT_LIST_ITEMS) missing.push(`${path} (maxItems ${node.maxItems})`);
      } else {
        strings++;
        if (typeof node.maxLength !== "number") missing.push(`${path} (maxLength chybí)`);
      }
    }
  }
  assert.ok(arrays > 10, `expected document item lists, found ${arrays}`);
  assert.ok(strings > 500, `expected many string parameters, found ${strings}`);
  assert.deepEqual(missing, [], `inputs without a length cap:\n${missing.join("\n")}`);
});

test("strings are capped at MAX_INPUT_STRING_LENGTH unless they have their own lower maximum", () => {
  const issued = tools.find((t) => t.name === "create_issued_invoice");
  assert.equal(issued.inputSchema.properties.description.maxLength, MAX_INPUT_STRING_LENGTH);
  assert.equal(issued.inputSchema.properties.items.maxItems, MAX_INPUT_LIST_ITEMS);
  // definitionShortcut keeps its own .max(50)
  assert.equal(issued.inputSchema.properties.definitionShortcut.maxLength, 50);
  // read tools are capped too
  const list = tools.find((t) => t.name === "list_companies");
  for (const [key, prop] of Object.entries(list.inputSchema.properties)) {
    if (types(prop).includes("string") && prop.enum === undefined) assert.equal(typeof prop.maxLength, "number", key);
  }
});

const INVOICE = { dateOfIssue: "2026-01-15", dateOfTaxing: "2026-01-15", dateOfMaturity: "2026-01-29" };
const ITEM = { description: "x", amount: 2, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" };

test("create_issued_invoice: a list over the cap is refused with one issue, its elements are not validated, nothing is sent", async () => {
  // invalid elements: without the cap each of them would be reported
  const items = Array.from({ length: MAX_INPUT_LIST_ITEMS + 1 }, () => ({ bogus: 1 }));
  const r = await callToolOrInvalid(fake.client, "create_issued_invoice", { ...INVOICE, items });
  assert.ok(r.isError, text(r));
  assert.match(text(r), new RegExp(`nejvýš ${MAX_INPUT_LIST_ITEMS} položek`));
  assert.doesNotMatch(text(r), /bogus|Neznámé pole/);
  assert.equal(fake.requests.length, 0);
});

test("create_issued_invoice: a list at the cap passes the length check", async () => {
  const items = Array.from({ length: MAX_INPUT_LIST_ITEMS }, () => ITEM);
  const r = await callToolOrInvalid(fake.client, "create_issued_invoice", { ...INVOICE, items });
  assert.doesNotMatch(text(r), /nejvýš \d+ položek/);
});

test("a string over the cap is refused on read and write tools, nothing is sent", async () => {
  const long = "x".repeat(MAX_INPUT_STRING_LENGTH + 1);
  for (const [name, args] of [
    ["list_companies", { name: long }],
    ["create_issued_invoice", { ...INVOICE, items: [ITEM], description: long }],
    ["update_centre", { shortCut: "S1", name: long }],
  ]) {
    fake.requests.length = 0;
    const r = await callToolOrInvalid(fake.client, name, args);
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.match(text(r), new RegExp(`nejvýš ${MAX_INPUT_STRING_LENGTH} znaků`), name);
    assert.equal(fake.requests.length, 0, name);
  }
});

test("a string at the cap is accepted", async () => {
  const r = await callToolOrInvalid(fake.client, "list_companies", { name: "x".repeat(MAX_INPUT_STRING_LENGTH) });
  assert.doesNotMatch(text(r), /nejvýš \d+ znaků/);
});

test("boundedInputLengths: an oversized list never validates its elements (plain zod would)", () => {
  let parsed = 0;
  const element = z.string().refine(() => {
    parsed++;
    return true;
  });
  const schema = z.object(boundedInputLengths({ list: z.array(element).max(3) }));
  assert.ok(isBounded(schema.shape.list));
  const r = schema.safeParse({ list: ["a", "b", "c", "d"] });
  assert.equal(r.success, false);
  assert.equal(r.error.issues.length, 1);
  assert.equal(parsed, 0, "no element may be validated");
  // zod 4.6.7 fixed GHSA-mrhx-c7xc-m3w5 itself: plain `.max()` no longer
  // validates the elements of an oversized list either (zod 3 validated all 4)
  parsed = 0;
  z.object({ list: z.array(element).max(3) }).safeParse({ list: ["a", "b", "c", "d"] });
  assert.equal(parsed, 0);
});

test("boundedInputLengths: own maxima are kept, wrappers are walked", () => {
  const shape = boundedInputLengths({
    a: z.string().max(20).optional(),
    b: z.array(z.object({ c: z.string().nullable() })).max(5).optional(),
    d: z.string().default("x"),
  });
  assert.equal(maxLengthOf(unwrap(shape.a)), 20);
  assert.equal(maxLengthOf(unwrap(shape.b)), 5);
  assert.equal(maxLengthOf(unwrap(unwrap(shape.b)._zod.def.element.shape.c)), MAX_INPUT_STRING_LENGTH);
  assert.equal(maxLengthOf(unwrap(shape.d)), MAX_INPUT_STRING_LENGTH);
});
