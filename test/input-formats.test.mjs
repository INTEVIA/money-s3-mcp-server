// Issue #77: date parameters refuse other formats than YYYY-MM-DD with a Czech
// message (before: GraphQL "Date cannot parse the given literal …"), and a
// pageSize above MAX_PAGE_SIZE is never cut silently. Real handlers from dist/
// against the fake Money S3 (scripts/fake-money.mjs) — all data synthetic.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { ISO_DATE_RE, ISO_DATE_OR_TIME_RE } from "../dist/helpers/date-format.js";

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

const text = (r) => r.content.map((c) => c.text).join("\n");

test("ISO_DATE_RE: write dates are YYYY-MM-DD only; the filters also take a date-time", () => {
  for (const ok of ["2026-12-15", "0001-01-01"]) assert.match(ok, ISO_DATE_RE, ok);
  for (const ok of ["2026-12-15", "2025-12-15T00:00:00", "2026-01-01T00:00:00.000+01:00", "2026-01-01T10:00Z"]) {
    assert.match(ok, ISO_DATE_OR_TIME_RE, ok);
  }
  assert.doesNotMatch("2025-12-15T00:00:00", ISO_DATE_RE);
  for (const bad of ["15.12.2026", "2026-13-01", "2026-12-32", "2026/12/15", "20261215", "2026-12-15 10:00", ""]) {
    assert.doesNotMatch(bad, ISO_DATE_OR_TIME_RE, bad);
  }
});

test("#77 a write date with a time or an impossible day → refused, nothing sent", async () => {
  for (const dateOfIssue of ["2026-12-15T00:00:00", "2026-02-31"]) {
    fake.requests.length = 0;
    const r = await fake.call("create_cash_voucher", { isExpense: false, dateOfIssue });
    assert.ok(r.isError, dateOfIssue);
    assert.match(text(r), /YYYY-MM-DD|datum neexistuje/);
    assert.equal(fake.requests.length, 0);
  }
});

test("#77 list_issued_invoices dateFrom 15.12.2026 → Czech format message, nothing sent", async () => {
  const r = await fake.call("list_issued_invoices", { dateFrom: "15.12.2026" });
  assert.ok(r.isError);
  assert.match(text(r), /Datum musí být ve formátu YYYY-MM-DD/);
  assert.equal(fake.requests.length, 0);
});

test("#77 ISO date and date-time are accepted", async () => {
  for (const dateFrom of ["2025-12-15", "2025-12-15T00:00:00"]) {
    const r = await fake.call("list_issued_invoices", { dateFrom });
    assert.ok(!r.isError, `${dateFrom}: ${text(r)}`);
  }
});

test("#77 every tool parameter described as YYYY-MM-DD carries the date pattern in its JSON schema", async () => {
  const { tools } = await fake.client.listTools();
  const missing = [];
  const walk = (schema, path) => {
    if (!schema || typeof schema !== "object") return;
    if (schema.type === "string" && /YYYY-MM-DD/.test(schema.description ?? "") && !schema.pattern) missing.push(path);
    for (const [k, v] of Object.entries(schema.properties ?? {})) walk(v, `${path}.${k}`);
    if (schema.items) walk(schema.items, `${path}[]`);
    for (const v of schema.anyOf ?? []) walk(v, path);
  };
  for (const t of tools) walk(t.inputSchema, t.name);
  assert.deepEqual(missing, []);
});

test("#77 pageSize above MAX_PAGE_SIZE → the page is capped with a warning", async () => {
  const r = await fake.call("list_agendas", { pageSize: 100 });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /pageSize 100 je víc než maximum serveru \(MAX_PAGE_SIZE = 50\)/);
  const r2 = await fake.call("list_agendas", { pageSize: 50 });
  assert.doesNotMatch(text(r2), /MAX_PAGE_SIZE/);
});
