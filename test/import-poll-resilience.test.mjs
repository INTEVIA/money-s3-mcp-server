// Import polling resilience (issue #9): once Money S3 accepted a write into the
// import queue, a failing status query or a null importStatus must never lose
// the GUID or the "do not resend" warning. Uses fake Money S3 clients only;
// nothing talks to a real Money S3. Run with `npm test` (builds dist/ first).
import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForImport } from "../dist/helpers/import-poller.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { virtualClock } from "./support/timing.mjs";

const GUID = "a36a85c4-deb9-4ea5-be04-9411a283fcce";
// Polling runs on a virtual clock (#31): sleeps advance the time instantly, so
// the poll count up to the deadline is exact and independent of the runner
// (real 40–300 ms windows flaked in CI: MR !21 pipeline 22876, MR !24 pipeline
// 22939). Every call gets a fresh clock.
const TIMING = { timeoutMs: 30_000, intervalMs: 1_000 };
const MAX_POLLS = TIMING.timeoutMs / TIMING.intervalMs;
const opts = (extra = {}) => ({ ...TIMING, clock: virtualClock(), ...extra });

/**
 * Fake client. `answers` is consumed one per status query (the last repeats);
 * each entry is a state string, `null` (importStatus: null) or an Error to throw.
 */
function fakeClient(answers, { mutationOk = true, waitImpl } = {}) {
  const calls = [];
  const client = {
    calls,
    async query(queryStr, variables) {
      calls.push({ queryStr, variables });
      assert.match(queryStr, /importStatus/);
      assert.equal(variables.importGuid, GUID);
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      if (a instanceof Error) throw a;
      if (a === null) return { importStatus: null };
      return { importStatus: { guid: GUID, state: a, stateInfo: null } };
    },
    getAgendaGuid() {
      return undefined;
    },
    async mutate() {
      return { createThing: { guid: GUID, isSuccess: mutationOk } };
    },
    waitForImport(guid, requestOptions = {}) {
      if (waitImpl) return waitImpl(guid);
      return waitForImport(client, guid, opts({ agendaGuid: requestOptions.agendaGuid }));
    },
  };
  return client;
}

const text = (r) => r.content[0].text;

test("mutation accepted + every status poll throws a network error → GUID and NEPOSÍLEJ", async () => {
  const client = fakeClient([new TypeError("fetch failed")]);
  const r = await executeMutationWithCheck(client, "mutation { createThing }", {}, "createThing");
  assert.equal(r.isError, true);
  assert.match(text(r), new RegExp(GUID));
  assert.match(text(r), /NEPOSÍLEJ/);
  assert.match(text(r), /fetch failed/);
  assert.match(text(r), /check_import_status/);
  assert.doesNotMatch(text(r), /^Chyba: fetch failed$/);
  assert.equal(client.calls.length, MAX_POLLS, "status query is retried until the deadline, not abandoned");
});

test("waitForImport itself throwing is still reported with GUID and NEPOSÍLEJ", async () => {
  const client = fakeClient(["OK"], {
    waitImpl: async () => {
      throw new Error("Požadavek vypršel");
    },
  });
  const r = await executeMutationWithCheck(client, "mutation { createThing }", {}, "createThing");
  assert.equal(r.isError, true);
  assert.match(text(r), new RegExp(GUID));
  assert.match(text(r), /NEPOSÍLEJ/);
  assert.match(text(r), /Požadavek vypršel/);
});

test("a single failed poll is tolerated and the next poll's result is used", async () => {
  const client = fakeClient([new Error("fetch failed"), "IN_PROCESS", "OK"]);
  const r = await waitForImport(client, GUID, opts());
  assert.equal(r.success, true);
  assert.equal(r.state, "OK");
  assert.equal(client.calls.length, 3);
});

test("importStatus: null keeps polling (no TypeError) and resolves once registered", async () => {
  const client = fakeClient([null, null, "WARNING"]);
  const r = await waitForImport(client, GUID, opts());
  assert.equal(r.success, true);
  assert.equal(r.state, "WARNING");
});

test("importStatus: null until timeout → UNKNOWN with GUID and NEPOSÍLEJ, no TypeError", async () => {
  const client = fakeClient([null]);
  const r = await waitForImport(client, GUID, opts());
  assert.equal(r.success, false);
  assert.equal(r.state, "UNKNOWN");
  assert.equal(r.guid, GUID);
  assert.match(r.stateInfo, new RegExp(GUID));
  assert.match(r.stateInfo, /NEPOSÍLEJ/);
  assert.doesNotMatch(r.stateInfo, /TypeError|destructure/);

  const m = await executeMutationWithCheck(fakeClient([null]), "mutation { createThing }", {}, "createThing");
  assert.equal(m.isError, true);
  assert.match(text(m), new RegExp(GUID));
  assert.match(text(m), /NEPOSÍLEJ/);
  assert.doesNotMatch(text(m), /Import selhal/);
});

test("timeout while pending (last poll failed) → TIMEOUT keeps last known state, GUID, NEPOSÍLEJ", async () => {
  const client = fakeClient(["UNPROCESSED", new Error("HTTP 503")]);
  const r = await waitForImport(client, GUID, opts());
  assert.equal(r.state, "TIMEOUT");
  assert.match(r.stateInfo, /UNPROCESSED/);
  assert.match(r.stateInfo, /HTTP 503/);
  assert.match(r.stateInfo, new RegExp(GUID));
  assert.match(r.stateInfo, /NEPOSÍLEJ/);
});

test("ERROR still resolves as a failed import", async () => {
  const r = await executeMutationWithCheck(fakeClient(["ERROR"]), "mutation { createThing }", {}, "createThing");
  assert.equal(r.isError, true);
  assert.match(text(r), /Import selhal \(ERROR\)/);
});

test("polling respects the overall timeout even if one status request is slow", async () => {
  let n = 0;
  const clock = virtualClock();
  const client = {
    async query() {
      n++;
      clock.advance(60); // the request alone outlasts the 50 ms deadline
      return { importStatus: { guid: GUID, state: "IN_PROCESS", stateInfo: null } };
    },
  };
  const r = await waitForImport(client, GUID, { timeoutMs: 50, intervalMs: 10, clock });
  assert.equal(r.state, "TIMEOUT");
  assert.equal(n, 1);
  assert.equal(clock.elapsed(), 60, "no sleep after the deadline passed");
});

/** Registers check_import_status on a fake server and returns its handler. */
function checkImportStatusHandler(client) {
  let handler;
  const server = {
    tool(name, _desc, _schema, h) {
      if (name === "check_import_status") handler = h;
    },
    registerTool(name, _config, h) {
      if (name === "check_import_status") handler = h;
    },
  };
  registerImportStatusTools(server, client);
  assert.ok(handler, "check_import_status registered");
  return handler;
}

test("check_import_status with an unknown GUID → Czech message, not a TypeError", async () => {
  const handler = checkImportStatusHandler(fakeClient([null]));
  const r = await handler({ guid: GUID });
  assert.equal(r.isError, true);
  assert.match(text(r), /neexistuje nebo už vypršel/);
  assert.match(text(r), new RegExp(GUID));
  assert.doesNotMatch(text(r), /TypeError|destructure|Cannot read/);
});

test("check_import_status with a known GUID returns its state", async () => {
  const handler = checkImportStatusHandler(fakeClient(["OK"]));
  const r = await handler({ guid: GUID });
  assert.equal(r.isError, undefined);
  assert.deepEqual(JSON.parse(text(r)), { guid: GUID, state: "OK", stateInfo: null });
});

test("tolerant polling keeps the pinned agenda on every status query (#1 + #9)", async () => {
  const AGENDA = "11111111-2222-3333-4444-555555555555";
  const calls = [];
  const answers = [new Error("fetch failed"), null, "OK"];
  const client = {
    async query(_q, _v, requestOptions) {
      calls.push(requestOptions);
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      if (a instanceof Error) throw a;
      if (a === null) return { importStatus: null };
      return { importStatus: { guid: GUID, state: a, stateInfo: null } };
    },
  };
  const r = await waitForImport(client, GUID, opts({ agendaGuid: AGENDA }));
  assert.equal(r.state, "OK");
  assert.equal(calls.length, 3);
  for (const c of calls) assert.equal(c.agendaGuid, AGENDA);
});

test("UNPROCESSED timeout after a failed last poll keeps the S3 Automatic hint (#2 + #9)", async () => {
  const client = fakeClient(["UNPROCESSED", new Error("HTTP 503")]);
  const t = await waitForImport(client, GUID, opts());
  assert.equal(t.state, "TIMEOUT");
  assert.equal(t.lastState, "UNPROCESSED");
  assert.match(t.stateInfo, /S3 Automatic/);
  assert.match(t.stateInfo, /HTTP 503/);
  assert.doesNotMatch(t.stateInfo, /Import selhal/);
});
