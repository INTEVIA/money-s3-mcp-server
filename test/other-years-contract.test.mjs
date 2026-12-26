// The derived "which years" query of every get_* with `year` (#59, #60).
//
// A key given with `year` that misses is read once more by OtherYears_<root>,
// derived from the detail query by otherYearsQuery(). That query is not a
// static document of src/graphql, and a failure of it is silently turned into
// OTHER_YEARS_UNCHECKED_HINT — a broken derivation would switch the hint off
// for good without failing anything. So every get_* with `year` is called here
// with a missing key, and the derived query must be sent once and validate
// against docs/schema.graphql (npm run check:contract does the same on an SK
// and a CZ agenda).
// Also: a cancelled read says nothing about a write, and the "not found"
// sentence of every get_* ends with a full stop before an appended hint (#60).
// All data is synthetic; nothing talks to a real Money S3.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse, callWithOtherYearsMiss, toolsWithOtherYearsHint } from "../scripts/fake-money.mjs";
import { callsFor, validateRequest } from "../scripts/contract-lib.mjs";
import { waitFor } from "./support/timing.mjs";

const { otherYearsQuery, OTHER_YEARS_UNCHECKED_HINT } = await import(
  new URL("../dist/helpers/document-detail.js", import.meta.url)
);
const { CALL_CANCELLED_MESSAGE, CALL_CANCELLED_READ_MESSAGE } = await import(
  new URL("../dist/helpers/cancellation.js", import.meta.url)
);

let fake;
let tools;

before(async () => {
  fake = await startFake();
  ({ tools } = await fake.client.listTools());
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content[0].text;
const fullArgs = (tool) => ({ ...callsFor(tool)[0].args, year: 2026 });

test("the get_* tools with year are found (the loop below is not empty)", () => {
  const names = toolsWithOtherYearsHint(tools).map((t) => t.name);
  // invoices, accounting documents, order / in-store / stock-taking documents, job orders
  assert.ok(names.length >= 20, names.join(", "));
  for (const name of ["get_issued_invoice", "get_cash_voucher", "get_received_order", "get_received_slip", "get_job_order"]) {
    assert.ok(names.includes(name), `${name} missing in ${names.join(", ")}`);
  }
});

test("every get_* with year: the derived OtherYears query is sent and valid against the schema", async () => {
  const hinted = toolsWithOtherYearsHint(tools);
  assert.ok(hinted.length > 0);
  for (const tool of hinted) {
    const { problems, requests } = await callWithOtherYearsMiss(fake, tool, fullArgs(tool));
    assert.deepEqual(problems, [], tool.name);
    const hint = requests.find((req) => /OtherYears_/.test(req.query));
    assert.equal(hint.variables.where.year, undefined, `${tool.name}: the other years are read without year`);
    const query = hint.query.replace(/\s+/g, " ");
    assert.match(query, /\{ totalCount items \{ id year \} \}/, `${tool.name}: ${query}`);
    assert.ok(!/\.\.\.|fragment/.test(query), `${tool.name}: fragments in ${query}`);
  }
});

test("every get_* with year: the derived query validates directly from the detail query", async () => {
  // Same check without the MCP round trip: the detail query the tool sent
  // reduced by otherYearsQuery() must validate with the tool's variables.
  for (const tool of toolsWithOtherYearsHint(tools)) {
    const { requests } = await callWithOtherYearsMiss(fake, tool, fullArgs(tool));
    const detail = requests.find((req) => !/OtherYears_/.test(req.query) && /\bwhere\b/.test(req.query));
    assert.ok(detail, `${tool.name}: no detail query`);
    const op = /query\s+\w*\s*\([^)]*\)\s*\{\s*(\w+)/.exec(detail.query);
    assert.ok(op, `${tool.name}: root of ${detail.query}`);
    const root = op[1];
    const where = { ...detail.variables.where };
    delete where.year;
    const { errors, deprecated } = validateRequest(otherYearsQuery(detail.query, root), { take: 10, where });
    assert.deepEqual([...errors, ...deprecated], [], tool.name);
  }
});

test("every get_* with year: a failed read of the other years ends „not found.“ + the unchecked hint", async () => {
  for (const tool of toolsWithOtherYearsHint(tools)) {
    fake.respond = (req) => {
      if (/OtherYears_/.test(req.query)) throw new Error("fetch failed");
      const root = /query\s+\w*\s*\([^)]*\)\s*\{\s*(\w+)/.exec(req.query)?.[1];
      return defaultResponse(req.query, req.variables, { [root]: { totalCount: 0, items: [] } });
    };
    const r = await fake.call(tool.name, fullArgs(tool));
    assert.ok(r.isError, `${tool.name}: ${text(r)}`);
    assert.ok(text(r).endsWith(`nalezen.${OTHER_YEARS_UNCHECKED_HINT}`) || text(r).endsWith(`nalezena.${OTHER_YEARS_UNCHECKED_HINT}`), `${tool.name}: ${text(r)}`);
  }
});

test("every get_* by a key: the „not found“ refusal ends with a full stop", async () => {
  const getters = tools.filter((t) => t.name.startsWith("get_") && t.name !== "get_current_agenda");
  const checked = [];
  for (const tool of getters) {
    fake.respond = (req) => {
      const root = /query\s+\w*\s*\([^)]*\)\s*\{\s*(\w+)/.exec(req.query)?.[1];
      if (!root) return undefined;
      return defaultResponse(req.query, req.variables, { [root]: { totalCount: 0, items: [] } });
    };
    // Without year: no other-years hint is appended, the sentence stands alone
    const args = { ...callsFor(tool)[0].args };
    delete args.year;
    if ("id" in args && "documentNumber" in args) delete args.documentNumber;
    const r = await fake.call(tool.name, args);
    assert.ok(r.isError, `${tool.name}: ${text(r)}`);
    assert.match(text(r), /nalezena?\.$/, `${tool.name}: ${text(r)}`);
    checked.push(tool.name);
  }
  assert.ok(checked.length >= 25, checked.join(", "));
});

test("a get_* cancelled before the other years are read returns the neutral read message (#60)", async () => {
  let release;
  const opened = new Promise((r) => {
    release = r;
  });
  let reached = false;
  fake.respond = async (req) => {
    if (/GetIssuedInvoice|issuedInvoices/.test(req.query) && !/OtherYears_/.test(req.query)) {
      reached = true;
      await opened;
      return defaultResponse(req.query, req.variables, { issuedInvoices: { totalCount: 0, items: [] } });
    }
    return undefined;
  };
  const original = fake.m3.runWithPinnedAgenda;
  let handler;
  fake.m3.runWithPinnedAgenda = function (fn) {
    fake.m3.runWithPinnedAgenda = original;
    handler = original.call(this, fn);
    return handler;
  };
  const controller = new AbortController();
  const call = fake.client.callTool({ name: "get_issued_invoice", arguments: { id: 42, year: 2026 } }, undefined, {
    signal: controller.signal,
  });
  await waitFor(() => reached, { message: "detail query sent" });
  controller.abort("agent zrušil volání");
  await assert.rejects(call);
  release();
  const result = await handler;
  assert.ok(result.isError);
  assert.equal(text(result), `Chyba: ${CALL_CANCELLED_READ_MESSAGE}`);
  assert.ok(!text(result).includes(CALL_CANCELLED_MESSAGE));
  assert.doesNotMatch(text(result), /[Zz]ápis/);
  assert.equal(fake.requests.filter((req) => /OtherYears_/.test(req.query)).length, 0, "no read after the cancel");
});
