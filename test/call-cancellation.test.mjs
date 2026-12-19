// Issue #47: a write is never sent after the client cancelled the call
// (notifications/cancelled) or the session closed. The real tool handlers from
// dist/ run against the fake Money S3 (scripts/fake-money.mjs) through the real
// MCP SDK (in-memory transport); all data is synthetic, nothing talks to a real
// Money S3. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, IMPORT_GUID } from "../scripts/fake-money.mjs";
import { registerCodebookTools } from "../dist/tools/codebooks.js";
import { CALL_CANCELLED_MESSAGE } from "../dist/helpers/cancellation.js";
import { pinAgendaPerToolCall } from "../dist/helpers/tool.js";
import { waitFor } from "./support/timing.mjs";

let fake;

before(async () => {
  fake = await startFake();
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
});

const text = (r) => r.content[0].text;
const CANCELLED = `Chyba: ${CALL_CANCELLED_MESSAGE}`;
const isMutation = (req) => /^\s*mutation/.test(req.query);
const isStatus = (req) => /importStatus/.test(req.query);

/** Gate the first request matching `match` until release() (no fixed sleeps, #31). */
function gate(match, target = fake) {
  let release;
  const opened = new Promise((r) => { release = r; });
  const state = { reached: false, release: () => release() };
  target.respond = async (req) => {
    if (!state.reached && match(req)) {
      state.reached = true;
      await opened;
    }
    return undefined;
  };
  return state;
}

/**
 * Capture the server-side promise of the next tool call: defineTool() runs
 * every handler through the client's runWithPinnedAgenda() (#25), looked up per call.
 */
function captureHandler(m3) {
  const original = m3.runWithPinnedAgenda;
  const captured = {};
  m3.runWithPinnedAgenda = function (fn) {
    m3.runWithPinnedAgenda = original;
    captured.promise = original.call(this, fn);
    return captured.promise;
  };
  return captured;
}

/** Register the codebook tools on a stub server with the fake client (direct handler calls). */
function stubTools() {
  const tools = new Map();
  const server = { registerTool: (name, _config, cb) => (tools.set(name, cb), { name }) };
  pinAgendaPerToolCall(server, fake.m3);
  registerCodebookTools(server, fake.m3);
  return (name, args, signal) => tools.get(name)(args, { signal, requestId: 1, sendNotification: async () => {}, sendRequest: async () => {} });
}

test("update cancelled by the client during its lookup sends no mutation (issue repro)", async () => {
  const lookup = gate((req) => /Lookup_centres/.test(req.query));
  const handler = captureHandler(fake.m3);
  const controller = new AbortController();
  const call = fake.client.callTool(
    { name: "update_centre", arguments: { shortCut: "X", name: "Nový název", year: 2026 } },
    undefined,
    { signal: controller.signal },
  );
  await waitFor(() => lookup.reached, { message: "lookup sent" });
  controller.abort("agent zrušil volání");
  await assert.rejects(call);
  lookup.release();
  const result = await handler.promise;
  assert.ok(result.isError);
  assert.equal(text(result), CANCELLED);
  assert.deepEqual(fake.requests.filter((r) => isMutation(r) || isStatus(r)), []);
});

test("a closed session cancels the pending write too", async (t) => {
  // startFake() installs its own global fetch; give the shared fake its own back
  const sharedFetch = globalThis.fetch;
  const own = await startFake();
  t.after(() => {
    globalThis.fetch = sharedFetch;
    return own.close();
  });
  const lookup = gate((req) => /Lookup_centres/.test(req.query), own);
  const handler = captureHandler(own.m3);
  const call = own.call("update_centre", { shortCut: "X", name: "Nový název", year: 2026 });
  await waitFor(() => lookup.reached, { message: "lookup sent" });
  await own.close();
  await assert.rejects(call);
  lookup.release();
  const result = await handler.promise;
  assert.equal(text(result), CANCELLED);
  assert.deepEqual(own.requests.filter((r) => isMutation(r) || isStatus(r)), []);
});

test("create, update and delete of a cancelled call send nothing to Money", async () => {
  const call = stubTools();
  const aborted = AbortSignal.abort();
  for (const [name, args] of [
    ["create_centre", { shortCut: "S1" }],
    ["update_centre", { shortCut: "S1", name: "Nové", year: 2026 }],
    ["delete_centre", { id: 7 }],
    ["delete_centre", { id: 7, year: 2026 }],
  ]) {
    fake.requests.length = 0;
    const result = await call(name, args, aborted);
    assert.ok(result.isError, name);
    assert.equal(text(result), CANCELLED, name);
    assert.deepEqual(fake.requests.filter(isMutation), [], `${name}: mutation sent`);
  }
});

test("a delete guard stops reading the other years once the call is cancelled", async () => {
  const call = stubTools();
  const controller = new AbortController();
  let release;
  const opened = new Promise((r) => { release = r; });
  let targetYearRead = false;
  fake.respond = async (req) => {
    if (/ListYears/.test(req.query)) {
      return Response.json({ data: { years: [2024, 2025, 2026].map((year) => ({ id: year, year, dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` })) } });
    }
    if (/LookupDelete_centres/.test(req.query)) {
      const year = req.variables.where.year.eq;
      if (year === 2026) {
        targetYearRead = true;
        await opened;
      }
      const items = year === 2026 ? [{ id: 7, year, shortCut: "STR1", name: "Výroba" }] : [];
      return Response.json({ data: { centres: { totalCount: items.length, items } } });
    }
    return undefined;
  };
  // Without year: the current year (2026) is read first, then every other year.
  const pending = call("delete_centre", { id: 7 }, controller.signal);
  await waitFor(() => targetYearRead, { message: "target year read" });
  controller.abort();
  release();
  const result = await pending;
  assert.equal(text(result), CANCELLED);
  const years = fake.requests.filter((r) => /LookupDelete_centres/.test(r.query)).map((r) => r.variables.where.year.eq);
  assert.deepEqual(years, [2026], "no other year is read after the cancel");
  assert.deepEqual(fake.requests.filter(isMutation), []);
});

test("a call not cancelled writes normally", async () => {
  const call = stubTools();
  const result = await call("create_centre", { shortCut: "S1" }, new AbortController().signal);
  assert.ok(!result.isError, text(result));
  assert.equal(fake.requests.filter(isMutation).length, 1);
});

test("a write already sent is finished and its GUID logged with the agenda", async (t) => {
  const call = stubTools();
  const controller = new AbortController();
  // The cancel arrives while the mutation is in flight.
  fake.respond = (req) => {
    if (isMutation(req)) controller.abort();
    return undefined;
  };
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const result = await call("create_centre", { shortCut: "S1" }, controller.signal);
  assert.ok(!result.isError, text(result));
  assert.equal(JSON.parse(text(result)).guid, IMPORT_GUID);
  assert.equal(fake.requests.filter(isMutation).length, 1);
  assert.ok(fake.requests.some(isStatus), "import is still polled");
  const lines = logged.filter((l) => l.includes("volání bylo mezitím zrušeno"));
  assert.equal(lines.length, 1, `the write is logged once:\n${logged.join("\n")}`);
  assert.match(lines[0], new RegExp(`guid ${IMPORT_GUID}`));
  assert.match(lines[0], new RegExp(`agenda ${AGENDA}`));
  assert.match(lines[0], /createCentre/);
  assert.match(lines[0], /zařazen do fronty importu/);
  const supplements = logged.filter((l) => l.startsWith("Doplnění k zrušenému zápisu"));
  assert.equal(supplements.length, 1, logged.join("\n"));
  assert.match(supplements[0], new RegExp(`createCentre \\(guid ${IMPORT_GUID}\\): stav importu OK`));
});

test("a cancel during import polling logs the write once, with its state", async (t) => {
  const call = stubTools();
  const controller = new AbortController();
  fake.respond = (req) => {
    if (isStatus(req)) controller.abort();
    return undefined;
  };
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const result = await call("create_centre", { shortCut: "S1" }, controller.signal);
  assert.ok(!result.isError, text(result));
  const lines = logged.filter((l) => l.includes("volání bylo mezitím zrušeno"));
  assert.equal(lines.length, 1, logged.join("\n"));
  assert.match(lines[0], /stav importu OK/);
  assert.match(lines[0], new RegExp(`agenda ${AGENDA}`));
  assert.deepEqual(logged.filter((l) => l.startsWith("Doplnění")), []);
});

test("a cancel while another year is being paged stays a cancel, never \"unchecked\"", async () => {
  const call = stubTools();
  const controller = new AbortController();
  fake.respond = async (req) => {
    if (/ListYears/.test(req.query)) {
      return Response.json({ data: { years: [2024, 2025, 2026].map((year) => ({ id: year, year, dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` })) } });
    }
    if (/LookupDelete_centres/.test(req.query)) {
      const year = req.variables.where.year.eq;
      if (year === 2026) return Response.json({ data: { centres: { totalCount: 1, items: [{ id: 7, year, shortCut: "STR1", name: "Výroba" }] } } });
      // 2025 (the last year read) has a second page; the cancel comes during the first one.
      if (year === 2025) controller.abort();
      const items = year === 2025 ? [{ id: 99, year, shortCut: "JINE", name: "Jiné" }] : [];
      return Response.json({ data: { centres: { totalCount: year === 2025 ? 2 : 0, items } } });
    }
    return undefined;
  };
  const result = await call("delete_centre", { id: 7 }, controller.signal);
  assert.equal(text(result), CANCELLED);
  const pages = fake.requests.filter((r) => /LookupDelete_centres/.test(r.query) && r.variables.where.year.eq === 2025);
  assert.equal(pages.length, 1, "the second page of 2025 is never requested");
  assert.deepEqual(fake.requests.filter(isMutation), []);
});
