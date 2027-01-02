// Issue #63: `npm run check:audit` (CI job `audit`) fails on every advisory in
// production dependencies outside ALLOWED. These tests cover the evaluation of
// an `npm audit --json` report only — no network, no npm call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED, advisories, auditProblems } from "../scripts/check-audit.mjs";

// A real advisory of the past (zod 3, fixed by the zod 4 migration #66) as test data.
const ZOD = "https://github.com/advisories/GHSA-mrhx-c7xc-m3w5";
const advisory = (name, url, severity = "high") => ({ name, url, severity, title: `${name} issue`, range: "<9" });

function report(vulns) {
  return { auditReportVersion: 2, vulnerabilities: vulns, metadata: {} };
}

test("check:audit: clean report → no problems", () => {
  assert.deepEqual(auditProblems(report({}), {}), { problems: [], stale: [] });
});

test("check:audit: advisory outside ALLOWED is a problem, transitive names are not double-counted", () => {
  const url = "https://github.com/advisories/GHSA-test-0000-0000";
  const r = report({
    qs: { name: "qs", via: [advisory("qs", url, "moderate")] },
    "body-parser": { name: "body-parser", via: ["qs"] },
  });
  assert.equal(advisories(r).length, 1);
  const { problems } = auditProblems(r, {});
  assert.equal(problems.length, 1);
  assert.match(problems[0], /moderate qs/);
  assert.match(problems[0], /GHSA-test-0000-0000/);
});

test("check:audit: allowed advisory passes; an allowed one no longer reported is stale", () => {
  const r = report({ zod: { name: "zod", via: [advisory("zod", ZOD)] } });
  assert.deepEqual(auditProblems(r, { [ZOD]: "why" }), { problems: [], stale: [] });
  assert.deepEqual(auditProblems(report({}), { [ZOD]: "why" }).stale, [ZOD]);
});

test("check:audit: npm error output (no vulnerabilities key) is a problem, never OK", () => {
  const { problems } = auditProblems({ error: { code: "ENOLOCK", summary: "no lockfile" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no lockfile/);
});

test("check:audit: every ALLOWED entry names a ticket", () => {
  for (const [url, why] of Object.entries(ALLOWED)) {
    assert.match(url, /^https:\/\/github\.com\/advisories\/GHSA-/);
    assert.match(why, /#\d+/, `${url}: reason must reference a ticket`);
  }
});
