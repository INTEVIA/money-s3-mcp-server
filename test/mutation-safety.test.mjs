// Write safety (issue #26): a mutation is never resent because of a legislation
// error, a TIMEOUT / UNKNOWN write keeps the GUID, the last Money stateInfo and
// the tool's extra fields, polling never starts a query past its deadline and
// stops at once on a permanent error, check_import_status always names the GUID.
// fetch is stubbed / clients are fakes; nothing talks to a real Money S3.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MoneyS3Client } from "../dist/graphql/client.js";
import { getLegislation } from "../dist/helpers/legislation.js";
import { waitForImport, isPermanentRequestError, errorMessage } from "../dist/helpers/import-poller.js";
import { executeMutationWithCheck } from "../dist/helpers/mutation.js";
import { toolMutationResponse } from "../dist/helpers/response.js";
import { registerImportStatusTools } from "../dist/tools/import-status.js";
import { virtualClock } from "./support/timing.mjs";

const GUID = "a36a85c4-deb9-4ea5-be04-9411a283fcce";
const MUTATION = "mutation ($c: UpdateCentre!) { updateCentre(centre: $c) { guid isSuccess } }";
const QUERY = "query { centres(skip: 0, take: 1) { totalCount items { shortCut } } }";
const auth = { getToken: async () => "token" };

let agendaCounter = 0;
/** Fresh agenda per test: the legislation cache is module-global. */
function freshConfig() {
  agendaCounter++;
  const agendaGuid = `26262626-0000-0000-0000-${String(agendaCounter).padStart(12, "0")}`;
  return {
    domain: "test", clientId: "x", clientSecret: "x", appId: "x", isLocal: false,
    agendaGuid, importPollTimeoutMs: 100, importPollIntervalMs: 10,
  };
}

const originalFetch = globalThis.fetch;
let bodies;
let script;
beforeEach(() => {
  bodies = [];
  script = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const next = script.shift();
    return typeof next === "function" ? next() : next;
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const gqlError = (message, status = 200) => () =>
  new Response(JSON.stringify({ data: null, errors: [{ message }] }), {
    status, headers: { "content-type": "application/json" },
  });
const ok = () => Response.json({ data: { updateCentre: { guid: GUID, isSuccess: true } } });

// --- 1. legislation errors on mutations ------------------------------------

for (const [kind, message, legislation] of [
  ["SK_ONLY", "Member is available only for 'Sk' legislation", /slovenskou legislativou \(SK\)/],
  ["CZ_ONLY", "Member is available only for 'Cz' legislation", /českou legislativou \(CZ\)/],
]) {
  test(`mutation with a ${kind} legislation error is sent only once, Czech error`, async () => {
    const config = freshConfig();
    script = [gqlError(message), ok];
    const client = new MoneyS3Client(config, auth);
    await assert.rejects(client.mutate(MUTATION, { c: { shortCut: "S" } }), (err) => {
      assert.match(err.message, /^Money odmítlo zápis/);
      assert.match(err.message, legislation);
      assert.match(err.message, /neopakuje/);
      assert.match(err.message, /list_\/get_/);
      assert.match(err.message, new RegExp(message));
      return true;
    });
    assert.equal(bodies.length, 1, "the write is never resent");
    assert.equal(getLegislation(config.agendaGuid), undefined, "cache untouched");
  });
}

test("mutation after 401 + legislation error is sent twice at most (token refresh only)", async () => {
  script = [gqlError("HTTP 401", 401), gqlError("Member is available only for 'Sk' legislation"), ok];
  const client = new MoneyS3Client(freshConfig(), auth);
  await assert.rejects(client.mutate(MUTATION, {}), /Money odmítlo zápis/);
  assert.equal(bodies.length, 2);
});

test("a query with an SK-only error is still retried without SK fields", async () => {
  const config = freshConfig();
  script = [
    gqlError("Member is available only for 'Sk' legislation"),
    () => Response.json({ data: { receivedInvoices: { totalCount: 0, items: [] } } }),
  ];
  const client = new MoneyS3Client(config, auth);
  await client.query("query { receivedInvoices(skip: 0, take: 1) { totalCount items { id isSimplifiedTaxReceipt } } }");
  assert.equal(bodies.length, 2);
  assert.doesNotMatch(bodies[1].query, /isSimplifiedTaxReceipt/);
  assert.equal(getLegislation(config.agendaGuid), "CZ");
});

test("formatError keeps the original error as cause", async () => {
  script = [gqlError("boom", 400)];
  const client = new MoneyS3Client(freshConfig(), auth);
  await assert.rejects(client.query(QUERY), (err) => {
    assert.match(err.message, /^GraphQL chyba: boom/);
    assert.equal(err.cause?.response?.status, 400);
    assert.equal(isPermanentRequestError(err), true);
    return true;
  });
});

// --- 2. TIMEOUT / UNKNOWN keep extra fields and the last stateInfo -----------

test("TIMEOUT response carries GUID, last state + stateInfo and the extra fields", () => {
  const r = toolMutationResponse(
    { success: false, state: "TIMEOUT", lastState: "IN_PROCESS", lastStateInfo: "Zpracovávám", stateInfo: "Import nebyl dokončen. NEPOSÍLEJ zápis znovu.", guid: GUID },
    { agendaGuid: "x", deleted: { shortCut: "STR1" } },
  );
  assert.equal(r.isError, true);
  const text = r.content[0].text;
  assert.match(text, /^Chyba: Import nebyl dokončen\. NEPOSÍLEJ/);
  const body = JSON.parse(text.slice(text.indexOf("{")));
  assert.deepEqual(body, {
    guid: GUID, state: "TIMEOUT", lastState: "IN_PROCESS", lastStateInfo: "Zpracovávám",
    agendaGuid: "x", deleted: { shortCut: "STR1" },
  });
});

test("waitForImport keeps Money's last stateInfo on TIMEOUT", async () => {
  const client = {
    async query() {
      return { importStatus: { guid: GUID, state: "IN_PROCESS", stateInfo: "Zpracováno 3 z 10" } };
    },
  };
  // Every poll answers the same; the virtual clock (#31) makes the run instant.
  const r = await waitForImport(client, GUID, { timeoutMs: 100, intervalMs: 10, clock: virtualClock() });
  assert.equal(r.state, "TIMEOUT");
  assert.equal(r.lastState, "IN_PROCESS");
  assert.equal(r.lastStateInfo, "Zpracováno 3 z 10");
  assert.match(r.stateInfo, /Poslední zpráva Money \(IN_PROCESS\): Zpracováno 3 z 10/);
});

test("executeMutationWithCheck: timeout of a delete keeps the extra identification", async () => {
  const client = {
    getAgendaGuid: () => "agenda-1",
    async mutate() {
      return { deleteThing: { guid: GUID, isSuccess: true } };
    },
    async waitForImport() {
      return { success: false, state: "TIMEOUT", lastState: "UNPROCESSED", stateInfo: `Import ${GUID} nebyl dokončen. NEPOSÍLEJ zápis znovu.`, guid: GUID };
    },
  };
  const r = await executeMutationWithCheck(client, "mutation { deleteThing }", {}, "deleteThing", {
    extra: (state) => ({ deleted: { id: 7 }, message: `stav ${state}` }),
  });
  assert.equal(r.isError, true);
  const text = r.content[0].text;
  const body = JSON.parse(text.slice(text.indexOf("{")));
  assert.equal(body.agendaGuid, "agenda-1");
  assert.deepEqual(body.deleted, { id: 7 });
  assert.equal(body.message, "stav TIMEOUT");
  assert.equal(body.lastState, "UNPROCESSED");
});

// --- 3. polling deadline and permanent errors -------------------------------

test("no status query starts after the deadline (slow query, then sleep)", async () => {
  let n = 0;
  const clock = virtualClock();
  const client = {
    async query() {
      n++;
      clock.advance(40);
      return { importStatus: { guid: GUID, state: "UNPROCESSED", stateInfo: null } };
    },
  };
  // 40 ms query + 20 ms sleep would end past the 50 ms deadline → no second query.
  const r = await waitForImport(client, GUID, { timeoutMs: 50, intervalMs: 20, clock });
  assert.equal(r.state, "TIMEOUT");
  assert.equal(n, 1);
  assert.equal(clock.elapsed(), 60);
});

const clientError = (status, errors = [{ message: `HTTP ${status}` }]) =>
  Object.assign(new Error(`GraphQL chyba: ${errors.map((e) => e.message).join("; ")}`), {
    cause: Object.assign(new Error("ClientError"), { response: { status, errors } }),
  });

for (const [label, error] of [
  ["HTTP 400", clientError(400)],
  ["HTTP 401 after the token refresh", clientError(401)],
  ["HTTP 403", clientError(403)],
  ["GraphQL validation (HC code)", clientError(200, [{ message: "x", extensions: { code: "HC0011" } }])],
  ["GraphQL validation (message)", clientError(200, [{ message: "The field `foo` does not exist on the type `Query`." }])],
]) {
  test(`permanent status error (${label}) ends polling at once with GUID and NEPOSÍLEJ`, async () => {
    let n = 0;
    const client = {
      async query() {
        n++;
        throw error;
      },
    };
    const clock = virtualClock();
    const r = await waitForImport(client, GUID, { timeoutMs: 5_000, intervalMs: 10, agendaGuid: "ag", clock });
    assert.equal(n, 1);
    assert.equal(clock.elapsed(), 0, "does not wait for the deadline");
    assert.equal(r.state, "UNKNOWN");
    assert.equal(r.success, false);
    assert.match(r.stateInfo, new RegExp(GUID));
    assert.match(r.stateInfo, /NEPOSÍLEJ/);
    assert.match(r.stateInfo, /trvale selhal/);
    assert.match(r.stateInfo, /agendaGuid: ag/);
  });
}

for (const [label, error] of [
  ["network error", new TypeError("fetch failed")],
  ["HTTP 503", clientError(503)],
  ["HTTP 429", clientError(429)],
  ["HTTP 408", clientError(408)],
  ["API versioning error", clientError(200, [{ message: "Uzivatel nebyl prihlasen", extensions: { code: "API_VERSIONING_MISSMATCH" } }])],
  ["API versioning error with HTTP 400", clientError(400, [{ message: "Uzivatel nebyl prihlasen", extensions: { code: "API_VERSIONING_MISSMATCH" } }])],
  ["'not logged in' message with HTTP 401", clientError(401, [{ message: "Uzivatel nebyl prihlasen" }])],
  ["ordinary Money message with a validation-like phrase", clientError(200, [{ message: "Import cannot be found yet" }])],
]) {
  test(`transient status error (${label}) is retried`, async () => {
    let n = 0;
    const client = {
      async query() {
        n++;
        if (n === 1) throw error;
        return { importStatus: { guid: GUID, state: "OK", stateInfo: null } };
      },
    };
    const r = await waitForImport(client, GUID, { timeoutMs: 5_000, intervalMs: 10, clock: virtualClock() });
    assert.equal(r.state, "OK");
    assert.equal(n, 2);
  });
}

test("generic validation phrases count only after a backticked identifier", () => {
  const permanent = (message) => isPermanentRequestError(clientError(200, [{ message }]));
  assert.equal(permanent("The argument `importGuid` is required."), true);
  assert.equal(permanent("Variable `importGuid` got invalid value."), true);
  assert.equal(permanent("The type `Foo` cannot be found."), true);
  assert.equal(permanent("Agenda is required to be open in Money S3"), false);
  assert.equal(permanent("Record cannot be found right now"), false);
  assert.equal(permanent("Server returned an invalid value, try again"), false);
});

test("real Money errors of the status query (2026-12-17, #23) end polling", () => {
  // Malformed UUID variable: HTTP 500, an error with `path` and no extensions.
  assert.equal(
    isPermanentRequestError(clientError(500, [{ message: "UUID cannot parse the given literal of type `StringValueNode`.", path: ["g"] }])),
    true,
  );
  // Unknown field of IImportData: HTTP 400.
  assert.equal(
    isPermanentRequestError(clientError(400, [{ message: "The field `nonexistentField` does not exist on the type `IImportData`." }])),
    true,
  );
  // Any other 500 stays transient.
  assert.equal(isPermanentRequestError(clientError(500, [{ message: "Unexpected Execution Error" }])), false);
});

test("permanent error after a pending state names the last state", async () => {
  let n = 0;
  const client = {
    async query() {
      n++;
      if (n === 1) return { importStatus: { guid: GUID, state: "IN_PROCESS", stateInfo: "běží" } };
      throw clientError(400);
    },
  };
  const r = await waitForImport(client, GUID, { timeoutMs: 5_000, intervalMs: 10, clock: virtualClock() });
  assert.equal(r.state, "UNKNOWN");
  assert.equal(r.lastState, "IN_PROCESS");
  assert.equal(r.lastStateInfo, "běží");
  assert.match(r.stateInfo, /poslední zjištěný stav: IN_PROCESS/);
});

// --- 4. check_import_status always names the GUID ----------------------------

function checkImportStatusHandler(client) {
  let handler;
  const server = {
    registerTool(name, _config, h) {
      if (name === "check_import_status") handler = h;
    },
  };
  registerImportStatusTools(server, client);
  return handler;
}

test("check_import_status network error → message with GUID, agenda and NEPOSÍLEJ", async () => {
  const handler = checkImportStatusHandler({
    getAgendaGuid: () => "agenda-1",
    async query() {
      throw new Error("Chyba: fetch failed");
    },
  });
  const r = await handler({ guid: GUID });
  assert.equal(r.isError, true);
  const text = r.content[0].text;
  assert.match(text, new RegExp(`Stav importu ${GUID} v agendě agenda-1 se nepodařilo zjistit`));
  assert.match(text, /fetch failed/);
  assert.match(text, /NEPOSÍLEJ/);
  assert.match(text, new RegExp(`check_import_status s guid: ${GUID} a agendaGuid: agenda-1`));
});

test("errorMessage is exported and used for any thrown value", () => {
  assert.equal(errorMessage(new Error("x")), "x");
  assert.equal(errorMessage("y"), "y");
});
