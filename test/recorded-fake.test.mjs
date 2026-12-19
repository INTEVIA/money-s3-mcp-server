// The fake Money S3 with recorded data (#78): every read tool runs against the
// data the real API returned (test/recordings/, anonymized) instead of
// synthetic placeholders — empty strings, nulls, 0001-01-01 dates, nested
// addresses, deleted records, braced GUIDs as Money sends them. Every request
// stays valid against docs/schema.graphql.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startFake, recordedData } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

let fake;
let tools;
before(async () => {
  fake = await startFake({ recorded: true });
  tools = (await fake.client.listTools()).tools;
});
after(() => fake?.close());

test("recorded data covers the main collections", () => {
  const roots = recordedData();
  for (const root of ["issuedInvoices", "receivedInvoices", "companies", "cashVouchers", "bankStatements", "articles", "employees", "accountCharts"]) {
    assert.ok(roots.has(root), `no recorded ${root}`);
  }
});

test("every list_* runs on recorded data", async () => {
  const roots = recordedData();
  let withData = 0;
  for (const tool of tools.filter((t) => t.name.startsWith("list_"))) {
    fake.requests.length = 0;
    const r = await fake.call(tool.name, { pageSize: 3 });
    const text = r.content.map((c) => c.text ?? "").join("\n");
    if (tool.name === "list_vat_purposes") continue; // SK only
    assert.ok(!r.isError, `${tool.name}: ${text}`);
    for (const req of fake.requests) assert.deepEqual(validateRequest(req.query, req.variables).errors, [], `${tool.name}: ${req.query}`);
    const root = /\{\s*(\w+)\s*\(/.exec(fake.requests[0]?.query ?? "")?.[1];
    if (root && roots.has(root)) {
      withData += 1;
      const out = JSON.parse(text);
      assert.ok(out.items.length + (out.deletedOnPage ?? 0) > 0, `${tool.name}: recorded ${root} not returned`);
    }
  }
  assert.ok(withData >= 30, `only ${withData} list_* tools had recorded data`);
});
