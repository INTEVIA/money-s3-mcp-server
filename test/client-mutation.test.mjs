// MoneyS3Client never resends a mutation whose outcome is unknown (timeout,
// network error, 5xx) — issue #5. fetch is stubbed; nothing leaves the process.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MoneyS3Client, MutationOutcomeUnknownError } from "../dist/graphql/client.js";

const AGENDA = "11111111-2222-3333-4444-555555555555";
const MUTATION = "mutation ($c: UpdateCentre!) { updateCentre(centre: $c) { guid isSuccess } }";
const QUERY = "query { centres(skip: 0, take: 1) { totalCount items { shortCut } } }";

const config = {
  domain: "test", clientId: "x", clientSecret: "x", appId: "x", isLocal: false,
  agendaGuid: AGENDA, importPollTimeoutMs: 100, importPollIntervalMs: 10,
};
const auth = { getToken: async () => "token" };

const originalFetch = globalThis.fetch;
let calls;
/** Queue of per-call behaviours: a Response, or a function that throws. */
let script;

beforeEach(() => {
  calls = 0;
  script = [];
  globalThis.fetch = async () => {
    calls++;
    const next = script.shift();
    if (typeof next === "function") return next();
    return next;
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const ok = () => Response.json({ data: { updateCentre: { guid: AGENDA, isSuccess: true } } });
const status = (code) => new Response(JSON.stringify({ errors: [{ message: `HTTP ${code}` }] }), {
  status: code, headers: { "content-type": "application/json" },
});
const timeout = () => { throw new globalThis.DOMException("The operation was aborted due to timeout", "TimeoutError"); };
const network = () => { throw new TypeError("fetch failed"); };

test("mutation after timeout is not retried and reports an unknown outcome", async () => {
  script = [timeout, ok()];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, { c: { shortCut: "S" } }), (err) => {
    assert.ok(err instanceof MutationOutcomeUnknownError);
    assert.match(err.message, /Výsledek zápisu je neznámý/);
    assert.match(err.message, /NEOPAKUJ/);
    return true;
  });
  assert.equal(calls, 1);
});

test("mutation after a network error is not retried", async () => {
  script = [network, ok()];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), MutationOutcomeUnknownError);
  assert.equal(calls, 1);
});

test("mutation answered with 5xx is not retried", async () => {
  script = [status(502), ok()];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), MutationOutcomeUnknownError);
  assert.equal(calls, 1);
});

test("mutation rejected with 401 is retried once (request was not processed)", async () => {
  script = [status(401), ok()];
  const client = new MoneyS3Client(config, auth);
  const result = await client.mutate(MUTATION, {});
  assert.equal(result.updateCentre.isSuccess, true);
  assert.equal(calls, 2);
});

test("mutation retried after 401 that then times out is not retried again", async () => {
  script = [status(401), timeout, ok()];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), MutationOutcomeUnknownError);
  assert.equal(calls, 2);
});

test("mutation rejected with a GraphQL error is a plain error, not unknown", async () => {
  script = [Response.json({ errors: [{ message: "Neplatný vstup" }] })];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), (err) => {
    assert.ok(!(err instanceof MutationOutcomeUnknownError));
    assert.match(err.message, /Neplatný vstup/);
    return true;
  });
  assert.equal(calls, 1);
});

test("query network error is a plain error (reads are not mutations)", async () => {
  script = [network];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.query(QUERY), (err) => {
    assert.ok(!(err instanceof MutationOutcomeUnknownError));
    return true;
  });
  assert.equal(calls, 1);
});

// #23 point 3 (verified 2026-12-15): Hot Chocolate answers a request error of a
// mutation (validation of the document / variables) with HTTP 500, `errors` and
// no `data` — the request never ran. That is a plain rejection, not "unknown".
test("mutation answered 500 with a request error (errors, no data) is a plain error, not unknown", async () => {
  script = [Response.json(
    { errors: [{ message: "The field `accountAssignmentAcc` does not exist on the type `AccountAssignmentInput`.", path: ["i", "accountAssignment"], extensions: { type: "AccountAssignmentInput" } }] },
    { status: 500 },
  )];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), (err) => {
    assert.ok(!(err instanceof MutationOutcomeUnknownError), err.message);
    assert.match(err.message, /does not exist on the type/);
    return true;
  });
  assert.equal(calls, 1);
});

test("mutation answered 500 with data: null (execution error) stays unknown", async () => {
  script = [Response.json({ data: null, errors: [{ message: "Unexpected Execution Error" }] }, { status: 500 })];
  const client = new MoneyS3Client(config, auth);
  await assert.rejects(client.mutate(MUTATION, {}), MutationOutcomeUnknownError);
  assert.equal(calls, 1);
});
