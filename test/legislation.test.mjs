// CZ/SK legislation handling: SK-only fields are stripped for Czech agendas.
// Runs against the fake Money S3 in "CZ" mode, which rejects any SK-only field
// the same way Money S3 does. All data is synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { TypeInfo, isInterfaceType, isObjectType, parse, visit, visitWithTypeInfo } from "graphql";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { schema, skOnlyFields } from "../scripts/contract-lib.mjs";

const dist = new URL("../dist/", import.meta.url);
const {
  stripSkFields,
  stripCzFields,
  setLegislation,
  getLegislation,
  SK_ONLY_TYPE_FIELDS,
  CZ_ONLY_TYPE_FIELDS,
} = await import(new URL("helpers/legislation.js", dist));

/** Legislation directive of a schema field definition: "SK", "CZ" or undefined. */
function legislationOf(field) {
  for (const d of field?.astNode?.directives ?? []) {
    if (d.name.value !== "legislationDirective") continue;
    const value = d.arguments?.find((a) => a.name.value === "legislationType")?.value;
    if (value?.kind === "EnumValue") return value.value;
  }
  return undefined;
}

/**
 * Leaf selections of a document as "path" → legislation restrictions on the way
 * ("Type.field" coordinates of every restricted field from the root to the leaf).
 */
function leafPaths(query) {
  const typeInfo = new TypeInfo(schema);
  const path = [];
  const restricted = [];
  const out = new Map();
  visit(
    parse(query),
    visitWithTypeInfo(typeInfo, {
      Field: {
        enter(node) {
          const def = typeInfo.getFieldDef();
          path.push(node.alias?.value ?? node.name.value);
          const leg = legislationOf(def);
          restricted.push(leg ? `${leg}:${typeInfo.getParentType()}.${node.name.value}` : null);
          if (!node.selectionSet) out.set(path.join("."), restricted.filter(Boolean));
        },
        leave() {
          path.pop();
          restricted.pop();
        },
      },
    }),
  );
  return out;
}

/** Every query and mutation document of the server (built to dist/). */
async function repoDocuments() {
  const docs = [];
  for (const dir of ["queries", "mutations"]) {
    const base = new URL(`graphql/${dir}/`, dist);
    for (const file of fs.readdirSync(base).filter((f) => f.endsWith(".js")).sort()) {
      const mod = await import(new URL(file, base));
      for (const [name, doc] of Object.entries(mod)) {
        if (typeof doc === "string") docs.push({ label: `${dir}/${file} ${name}`, doc });
      }
    }
  }
  return docs;
}

/**
 * Strip for one legislation and return what disappeared that should not have:
 * every removed leaf must lie under a field restricted to the *other*
 * legislation (removed leaf itself or an ancestor).
 */
function wronglyRemoved(doc, strip, otherLeg) {
  const before = leafPaths(doc);
  let stripped;
  try {
    stripped = strip(doc);
  } catch {
    // Whole operation is restricted (e.g. vatPurposes on CZ) — every leaf must be.
    return [...before].filter(([, r]) => !r.some((x) => x.startsWith(`${otherLeg}:`))).map(([p]) => p);
  }
  const after = leafPaths(stripped);
  return [...before]
    .filter(([p, r]) => !after.has(p) && !r.some((x) => x.startsWith(`${otherLeg}:`)))
    .map(([p]) => p);
}

let fake;
before(async () => {
  fake = await startFake({ legislation: "CZ" });
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.m3.setAgendaGuid(AGENDA);
  setLegislation(AGENDA, undefined);
});

test("generated (type, field) maps match every @legislationDirective field in the schema", () => {
  const expected = { SK: [], CZ: [] };
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith("__") || !(isObjectType(type) || isInterfaceType(type))) continue;
    for (const field of Object.values(type.getFields())) {
      const leg = legislationOf(field);
      if (leg === "SK" || leg === "CZ") expected[leg].push(`${type.name}.${field.name}`);
    }
  }
  const pairs = (sets) => Object.entries(sets).flatMap(([t, fields]) => [...fields].map((f) => `${t}.${f}`));
  assert.deepEqual(pairs(SK_ONLY_TYPE_FIELDS).sort(), expected.SK.sort());
  assert.deepEqual(pairs(CZ_ONLY_TYPE_FIELDS).sort(), expected.CZ.sort());
});

test("CZ stripping never drops a CZ-valid field from any query or mutation of the server", async () => {
  const docs = await repoDocuments();
  assert.ok(docs.length > 100, `only ${docs.length} documents found`);
  for (const { label, doc } of docs) {
    assert.deepEqual(wronglyRemoved(doc, stripSkFields, "SK"), [], `${label}: CZ-valid fields removed`);
    // ...and nothing SK-only is left (the stripped document is valid on CZ).
    let stripped;
    try {
      stripped = stripSkFields(doc);
    } catch {
      continue;
    }
    assert.deepEqual(skOnlyFields(parse(stripped)), [], `${label}: SK-only fields left`);
  }
});

test("SK stripping never drops an SK-valid field from any query or mutation of the server", async () => {
  for (const { label, doc } of await repoDocuments()) {
    assert.deepEqual(wronglyRemoved(doc, stripCzFields, "CZ"), [], `${label}: SK-valid fields removed`);
  }
});

test("CZ-valid fields with SK-like names stay on CZ agendas (#18)", async () => {
  const kept = new Map();
  for (const { doc } of await repoDocuments()) {
    let stripped;
    try {
      stripped = stripSkFields(doc);
    } catch {
      continue;
    }
    for (const p of leafPaths(stripped).keys()) kept.set(p, true);
  }
  for (const p of [
    "cashVouchers.items.isSimplifiedTaxReceipt",
    "issuedInvoices.items.isSimplifiedTaxReceipt",
    "internalDocuments.items.partnerAddress.vatIdentificationNumberSk",
    "receivables.items.partnerAddress.vatIdentificationNumberSk",
    "liabilities.items.partnerAddress.vatIdentificationNumberSk",
  ]) {
    assert.ok(kept.has(p), `${p} was stripped on a CZ agenda`);
  }
  // The same names under types with the SK directive are still stripped.
  const received = stripSkFields("query { receivedInvoices { items { id isSimplifiedTaxReceipt } } }");
  assert.doesNotMatch(received, /isSimplifiedTaxReceipt/);
});

test("stripSkFields removes scalar and nested SK fields and keeps the document valid", () => {
  const q = `query { companies { items {
    id
    vatIdentificationNumberSk
    insured
    vatPurpose { shortCut name }
    partnerAddress { vatIdentificationNumberSk }
    name
  } } }`;
  const out = stripSkFields(q);
  assert.doesNotThrow(() => parse(out));
  assert.doesNotMatch(out, /vatIdentificationNumberSk|insured|vatPurpose|partnerAddress/);
  assert.match(out, /\bid\b/);
  assert.match(out, /\bname\b/);
});

test("stripSkFields refuses an operation that only asks for SK-only data", () => {
  assert.throws(() => stripSkFields("query { vatPurposes { items { shortCut } } }"), /slovenskou legislativou/);
});

test("a CZ agenda is detected on the first legislation error and the request is retried", async () => {
  const r = await fake.call("get_company", { id: 1 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(fake.requests.length, 2);
  assert.ok(fake.requests[0].rejectedAsSk);
  assert.deepEqual(skOnlyFields(parse(fake.requests[1].query)), []);
  assert.equal(getLegislation(AGENDA), "CZ");

  // Next call goes out stripped right away — no wasted round trip.
  fake.requests.length = 0;
  const again = await fake.call("get_company", { id: 1 });
  assert.ok(!again.isError);
  assert.equal(fake.requests.length, 1);
});

test("an SK-only tool fails readably on a CZ agenda", async () => {
  setLegislation(AGENDA, "CZ");
  const r = await fake.call("list_vat_purposes", {});
  assert.ok(r.isError);
  assert.match(r.content[0].text, /slovenskou legislativou/);
  assert.equal(fake.requests.length, 0);
});

test("SK agendas keep SK-only fields", async () => {
  setLegislation(AGENDA, "SK");
  fake.legislation = "SK";
  try {
    await fake.call("get_company", { id: 1 });
    assert.equal(fake.requests.length, 1);
    assert.ok(skOnlyFields(parse(fake.requests[0].query)).length > 0);
  } finally {
    fake.legislation = "CZ";
  }
});
