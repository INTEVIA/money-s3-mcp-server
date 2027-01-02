// Import queue behaviour (issue #2): timeout messages distinguish UNPROCESSED
// (nobody processes the queue — S3 Automatic task missing) from IN_PROCESS and
// warn against re-sending the write. Uses a fake Money S3 client only; nothing
// talks to a real Money S3. Run with `npm test` (builds dist/ first).
import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForImport, pendingStateHint } from "../dist/helpers/import-poller.js";
import { toolMutationResponse } from "../dist/helpers/response.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { virtualClock } from "./support/timing.mjs";

const GUID = "a36a85c4-deb9-4ea5-be04-9411a283fcce";
const AGENDA = "11111111-2222-3333-4444-555555555555";

// Polling runs on a virtual clock (#31): sleeps advance the time instantly, so
// the production defaults (45 s / 1 s) cost nothing and the poll count is exact
// on any runner (real 10–30 ms windows flaked in CI: pipelines 22870, 22939).
const TIMING = { timeoutMs: 45_000, intervalMs: 1_000 };
const MAX_POLLS = Math.ceil(TIMING.timeoutMs / TIMING.intervalMs);
/** Fresh poll options with their own virtual clock. */
const opts = (extra = {}) => ({ ...TIMING, clock: virtualClock(), ...extra });

/** Fake client: importStatus answers come from `states` (last one repeats). */
function fakeClient(states, { stateInfo = null, mutationOk = true } = {}) {
  const calls = [];
  return {
    calls,
    async query(queryStr, variables, requestOptions) {
      calls.push({ queryStr, variables, requestOptions });
      assert.match(queryStr, /importStatus/);
      assert.equal(variables.importGuid, GUID);
      const state = states[Math.min(calls.length - 1, states.length - 1)];
      return { importStatus: { guid: GUID, state, stateInfo } };
    },
    mutateCalls: [],
    getAgendaGuid() {
      return AGENDA;
    },
    async mutate(mutation, variables, requestOptions) {
      this.mutateCalls.push({ mutation, variables, requestOptions });
      return { updateThing: { guid: GUID, isSuccess: mutationOk } };
    },
    waitForImport(guid, requestOptions = {}) {
      return waitForImport(this, guid, opts({ agendaGuid: requestOptions.agendaGuid }));
    },
  };
}


test("OK and WARNING resolve as success", async () => {
  for (const final of ["OK", "WARNING"]) {
    const client = fakeClient(["UNPROCESSED", "IN_PROCESS", final]);
    const r = await waitForImport(client, GUID, opts());
    assert.equal(r.success, true);
    assert.equal(client.calls.length, 3);
    assert.equal(r.state, final);
  }
});

test("ERROR resolves as failure with stateInfo", async () => {
  const r = await waitForImport(fakeClient(["ERROR"], { stateInfo: "Chybí firma" }), GUID, opts());
  assert.equal(r.success, false);
  assert.equal(r.state, "ERROR");
  assert.equal(r.stateInfo, "Chybí firma");
  assert.match(toolMutationResponse(r).content[0].text, /Import selhal \(ERROR\): Chybí firma/);
});

test("timeout in UNPROCESSED explains the S3 Automatic task and forbids re-sending", async () => {
  const client = fakeClient(["UNPROCESSED"]);
  const r = await waitForImport(client, GUID, opts());
  assert.equal(r.success, false);
  assert.equal(r.state, "TIMEOUT");
  assert.equal(r.lastState, "UNPROCESSED");
  assert.equal(r.guid, GUID);
  // Exactly timeout / interval polls: the virtual clock makes this deterministic.
  assert.equal(client.calls.length, MAX_POLLS);

  const resp = toolMutationResponse(r);
  assert.equal(resp.isError, true);
  const text = resp.content[0].text;
  assert.match(text, /UNPROCESSED/);
  assert.match(text, /S3 Automatic/);
  assert.match(text, /S3Api – fronta XML importu/);
  assert.match(text, /NEPOSÍLEJ zápis znovu/);
  assert.ok(text.includes(GUID), "message carries the import GUID");
  assert.doesNotMatch(text, /selhal/, "a queued write is not reported as failed");
  assert.doesNotMatch(text, /IN_PROCESS/);
});

test("timeout in IN_PROCESS says it is being processed, check later, do not re-send", async () => {
  const r = await waitForImport(fakeClient(["UNPROCESSED", "IN_PROCESS"]), GUID, opts());
  assert.equal(r.state, "TIMEOUT");
  assert.equal(r.lastState, "IN_PROCESS");
  const text = toolMutationResponse(r).content[0].text;
  assert.match(text, /zpracovává \(stav IN_PROCESS\)/);
  assert.match(text, /check_import_status/);
  assert.match(text, /NEPOSÍLEJ zápis znovu/);
  assert.ok(text.includes(GUID));
  assert.doesNotMatch(text, /S3 Automatic/);
  assert.doesNotMatch(text, /selhal/);
});

test("mutation tools surface the UNPROCESSED hint end-to-end", async () => {
  const client = fakeClient(["UNPROCESSED"]);
  const resp = await executeMutationWithCheck(client, "mutation { updateThing }", {}, "updateThing");
  assert.equal(resp.isError, true);
  assert.match(resp.content[0].text, /S3 Automatic/);
  assert.match(resp.content[0].text, /NEPOSÍLEJ zápis znovu/);
  // Agenda pinning from MR !6 (#1) stays intact: mutation and every poll use the same agenda.
  assert.equal(client.mutateCalls[0].requestOptions.agendaGuid, AGENDA);
  assert.ok(client.calls.length > 0);
  for (const c of client.calls) assert.equal(c.requestOptions.agendaGuid, AGENDA);
});

test("pendingStateHint only for non-final states", () => {
  assert.match(pendingStateHint("UNPROCESSED", GUID), /S3 Automatic/);
  assert.match(pendingStateHint("IN_PROCESS", GUID), /IN_PROCESS/);
  for (const s of ["OK", "WARNING", "ERROR"]) assert.equal(pendingStateHint(s, GUID), undefined);
});

/** Capture the check_import_status handler with a minimal fake McpServer. */
function checkImportStatusHandler(client) {
  const handlers = {};
  const server = {
    tool: (name, _desc, _schema, handler) => { handlers[name] = handler; },
    registerTool: (name, _config, handler) => { handlers[name] = handler; },
  };
  registerImportStatusTools(server, client);
  return handlers.check_import_status;
}

test("check_import_status adds the S3 Automatic hint for UNPROCESSED", async () => {
  const handler = checkImportStatusHandler(fakeClient(["UNPROCESSED"]));
  const data = JSON.parse((await handler({ guid: GUID })).content[0].text);
  assert.equal(data.state, "UNPROCESSED");
  assert.match(data.hint, /S3 Automatic/);
  assert.match(data.hint, /NEPOSÍLEJ zápis znovu/);
});

test("check_import_status adds a hint for IN_PROCESS and none for final states", async () => {
  const inProcess = JSON.parse(
    (await checkImportStatusHandler(fakeClient(["IN_PROCESS"]))({ guid: GUID })).content[0].text,
  );
  assert.match(inProcess.hint, /IN_PROCESS/);
  const ok = JSON.parse(
    (await checkImportStatusHandler(fakeClient(["OK"]))({ guid: GUID })).content[0].text,
  );
  assert.equal(ok.state, "OK");
  assert.equal(ok.hint, undefined);
});
