// Output size limit of tool responses (#27): over MCP_MAX_OUTPUT_CHARS a list
// keeps only the leading items that fit (with truncated/returnedCount/nextPage/
// message), a detail record has its arrays cut (outputTruncated), small outputs
// are unchanged and every output is valid compact JSON. All data is synthetic.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";

const response = await import(new URL("../dist/helpers/response.js", import.meta.url));
const pagination = await import(new URL("../dist/helpers/pagination.js", import.meta.url));
const { toolListResponse, toolSuccess, setMaxOutputChars, getMaxOutputChars, DEFAULT_MAX_OUTPUT_CHARS, SMALL_NEXT_PAGE_SIZE } =
  response;
const { attachWarningsWithinLimit, defineTool } = await import(new URL("../dist/helpers/tool.js", import.meta.url));
const { addToolWarning } = await import(new URL("../dist/helpers/warnings.js", import.meta.url));

const text = (r) => r.content[0].text;
const json = (r) => JSON.parse(text(r));

/** Synthetic record of roughly `size` characters. */
const record = (i, size = 1000) => ({ id: i, name: `Záznam ${i}`, note: "x".repeat(size) });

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
afterEach(() => {
  setMaxOutputChars(DEFAULT_MAX_OUTPUT_CHARS);
  pagination.setMaxPageSize(50);
});

test("default limit is 100 000 characters", () => {
  assert.equal(DEFAULT_MAX_OUTPUT_CHARS, 100_000);
  assert.equal(getMaxOutputChars(), 100_000);
});

test("small list is unchanged, compact and without truncation fields", () => {
  const items = [record(1, 10), record(2, 10)];
  const r = toolListResponse(items, 2, 1, 20);
  assert.ok(!text(r).includes("\n"), "compact JSON without indentation");
  const data = json(r);
  assert.deepEqual(data.items, items);
  assert.equal(data.totalCount, 2);
  assert.equal(data.hasNextPage, false);
  assert.equal(data.truncated, undefined);
  assert.equal(data.returnedCount, undefined);
});

test("over-limit list keeps the leading items that fit and says how to continue", () => {
  setMaxOutputChars(10_000);
  const items = Array.from({ length: 20 }, (_, i) => record(i + 1));
  const r = toolListResponse(items, 100, 1, 20);
  assert.ok(text(r).length <= 10_000, `output ${text(r).length} over limit`);
  const data = json(r);
  assert.equal(data.truncated, true);
  assert.ok(data.returnedCount >= 1 && data.returnedCount < 20);
  assert.equal(data.items.length, data.returnedCount);
  assert.deepEqual(data.items, items.slice(0, data.returnedCount));
  assert.equal(data.totalCount, 100);
  assert.equal(data.page, 1);
  assert.equal(data.pageSize, 20);
  assert.equal(data.hasNextPage, true);
  // Page 1: continue with pageSize = returnedCount on page 2.
  assert.deepEqual(data.nextPage, { page: 2, pageSize: data.returnedCount });
  assert.match(data.message, new RegExp(`zkrácen na ${data.returnedCount} z 20`));
  assert.match(data.message, /pageSize/);
  assert.doesNotMatch(data.message, /začít znovu/, "no restart advice when nextPage pageSize is comfortable");
});

test("nextPage continues exactly after the last returned item on later pages", () => {
  setMaxOutputChars(10_000);
  const items = Array.from({ length: 20 }, (_, i) => record(41 + i));
  const data = json(toolListResponse(items, 100, 3, 20));
  assert.equal(data.truncated, true);
  const offset = 2 * 20 + data.returnedCount; // records already delivered
  const { page, pageSize } = data.nextPage;
  assert.ok(pageSize >= 1 && pageSize <= data.returnedCount);
  assert.equal((page - 1) * pageSize, offset, "next page starts right after the last returned record");
});

test("truncated last page still reports a next page (the omitted items)", () => {
  setMaxOutputChars(5_000);
  const items = Array.from({ length: 10 }, (_, i) => record(i + 1));
  const data = json(toolListResponse(items, 10, 1, 20));
  assert.equal(data.truncated, true);
  assert.equal(data.totalPages, 1);
  assert.equal(data.hasNextPage, true);
});

test("a single over-limit item is still returned, with its arrays cut", () => {
  setMaxOutputChars(5_000);
  const big = { id: 1, items: Array.from({ length: 100 }, (_, i) => record(i, 200)) };
  const data = json(toolListResponse([big, record(2)], 2, 1, 20));
  assert.equal(data.returnedCount, 1);
  assert.equal(data.items[0].id, 1);
  assert.ok(data.items[0].items.length < 100);
  assert.equal(data.items[0].outputTruncated.fields.items.totalCount, 100);
  assert.deepEqual(data.nextPage, { page: 2, pageSize: 1 });
});

test("list message from the tool (extra) is kept next to the truncation notice", () => {
  setMaxOutputChars(5_000);
  const items = Array.from({ length: 10 }, (_, i) => record(i + 1));
  const data = json(toolListResponse(items, 10, 1, 20, { message: "Poznámka nástroje." }));
  assert.match(data.message, /zkrácen/);
  assert.match(data.message, /Poznámka nástroje\./);
});

test("pageSize in the response is clamped to MAX_PAGE_SIZE like the request", () => {
  pagination.setMaxPageSize(50);
  const data = json(toolListResponse([], 120, 1, 200));
  assert.equal(data.pageSize, 50);
  assert.equal(data.totalPages, 3);
  assert.equal(data.hasNextPage, true);
});

test("over-limit detail record has its items cut with an outputTruncated notice", () => {
  setMaxOutputChars(10_000);
  const invoice = {
    id: 7,
    number: "FV2026001",
    message: "vlastní pole záznamu",
    items: Array.from({ length: 200 }, (_, i) => record(i, 100)),
    payOn: [{ id: 1 }],
  };
  const r = toolSuccess(invoice);
  assert.ok(text(r).length <= 10_000);
  const data = json(r);
  assert.equal(data.id, 7);
  assert.equal(data.message, "vlastní pole záznamu", "record's own message field is untouched");
  assert.deepEqual(data.payOn, [{ id: 1 }]);
  assert.ok(data.items.length > 0 && data.items.length < 200);
  assert.deepEqual(data.items, invoice.items.slice(0, data.items.length));
  const f = data.outputTruncated.fields.items;
  assert.equal(f.totalCount, 200);
  assert.equal(f.returnedCount, data.items.length);
  assert.match(data.outputTruncated.message, new RegExp(`vynecháno ${200 - data.items.length}`));
});

test("small detail record is unchanged", () => {
  const invoice = { id: 7, items: [record(1, 10)] };
  assert.deepEqual(json(toolSuccess(invoice)), invoice);
});

test("end to end: large list_* answer from Money is truncated with a notice", async () => {
  setMaxOutputChars(20_000);
  const companies = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `Firma ${i + 1}`, note: "y".repeat(2000) }));
  fake.respond = (req) =>
    /companies\s*\(/.test(req.query)
      ? Response.json({ data: { companies: { items: companies, totalCount: 500 } } })
      : undefined;
  const r = await fake.call("list_companies", { pageSize: 50 });
  assert.ok(!r.isError, text(r));
  assert.ok(text(r).length <= 20_000);
  const data = json(r);
  assert.equal(data.truncated, true);
  assert.ok(data.returnedCount < 50);
  assert.equal(data.totalCount, 500);
  assert.deepEqual(data.items.map((c) => c.id), companies.slice(0, data.returnedCount).map((c) => c.id));
  assert.deepEqual(data.nextPage, { page: 2, pageSize: data.returnedCount });
});

// --- #39: the whole response (envelope, notices, warnings) holds the limit ---

/** Synthetic ~300-character warning like INCOMPLETE_DATA_WARNING. */
const WARNING = "Upozornění na neúplná data: ".padEnd(300, "w");

/** Total characters of all text blocks of a response. */
const total = (r) => r.content.reduce((sum, b) => sum + b.text.length, 0);

test("#39: a single over-limit list item with arrays is cut so the whole envelope fits", () => {
  setMaxOutputChars(5_000);
  const big = { id: 1, items: Array.from({ length: 100 }, (_, i) => record(i, 200)) };
  const r = toolListResponse([big, record(2)], 2, 1, 20, { message: "Poznámka nástroje ".repeat(10) });
  assert.ok(text(r).length <= 5_000, `output ${text(r).length} over limit`);
  const data = json(r);
  assert.equal(data.returnedCount, 1);
  assert.ok(data.items[0].items.length > 0 && data.items[0].items.length < 100);
  assert.equal(data.items[0].outputTruncated.fields.items.returnedCount, data.items[0].items.length);
  assert.match(data.message, /Poznámka nástroje/);
});

test("#39: a single list item without arrays over the limit is returned whole (documented exception)", () => {
  setMaxOutputChars(5_000);
  const huge = { id: 1, note: "z".repeat(6_000) };
  const data = json(toolListResponse([huge, record(2)], 2, 1, 20));
  assert.deepEqual(data.items, [huge], "record returned whole, its text is not shortened");
  assert.equal(data.truncated, true);
  assert.equal(data.returnedCount, 1);
  assert.deepEqual(data.nextPage, { page: 2, pageSize: 1 });
});

test("#39: a detail record without arrays over the limit is returned whole (documented exception)", () => {
  setMaxOutputChars(5_000);
  const huge = { id: 1, note: "z".repeat(6_000) };
  assert.deepEqual(json(toolSuccess(huge)), huge);
});

test("#39: attached warning never pushes a truncated detail over the limit", () => {
  setMaxOutputChars(10_000);
  const invoice = { id: 7, items: Array.from({ length: 200 }, (_, i) => record(i, 100)) };
  const plain = toolSuccess(invoice);
  assert.ok(total(attachWarningsWithinLimit({ ...plain }, [WARNING])) > 10_000, "naive attach would overflow");
  const r = attachWarningsWithinLimit(plain, [WARNING]);
  assert.ok(total(r) <= 10_000, `output ${total(r)} over limit`);
  const data = json(r);
  assert.equal(Object.keys(data)[0], "warning");
  assert.equal(data.warning, WARNING);
  assert.ok(data.items.length > 0 && data.items.length < 200);
  assert.equal(data.outputTruncated.fields.items.returnedCount, data.items.length);
});

test("#39: attached warning never pushes a truncated list over the limit", () => {
  setMaxOutputChars(10_000);
  const items = Array.from({ length: 20 }, (_, i) => record(i + 1));
  const plain = toolListResponse(items, 100, 1, 20);
  const before = json(plain).returnedCount;
  const r = attachWarningsWithinLimit(plain, [WARNING]);
  assert.ok(total(r) <= 10_000, `output ${total(r)} over limit`);
  const data = json(r);
  assert.equal(data.warning, WARNING);
  assert.ok(data.returnedCount <= before);
  assert.deepEqual(data.items, items.slice(0, data.returnedCount));
  assert.deepEqual(data.nextPage, { page: 2, pageSize: data.returnedCount });
});

test("#39: a small response with a warning is unchanged apart from the warning", () => {
  const r = attachWarningsWithinLimit(toolSuccess({ id: 1 }), [WARNING]);
  assert.deepEqual(json(r), { warning: WARNING, id: 1 });
});

test("#39: defineTool keeps warning + truncated output within the limit", async () => {
  setMaxOutputChars(10_000);
  const tools = new Map();
  const server = { registerTool: (name, _config, cb) => (tools.set(name, cb), { name }) };
  const items = Array.from({ length: 20 }, (_, i) => record(i + 1));
  defineTool(server, "list_test_records", "Testovací seznam záznamů.", {}, async () => {
    addToolWarning(WARNING);
    return toolListResponse(items, 100, 1, 20);
  });
  const r = await tools.get("list_test_records")({}, {});
  assert.ok(total(r) <= 10_000, `output ${total(r)} over limit`);
  const data = json(r);
  assert.equal(data.warning, WARNING);
  assert.equal(data.truncated, true);
});

test("#39: nextPage with a small pageSize adds advice to restart from page 1", () => {
  // page=3, pageSize=20 and 7 returned items → offset 47 (prime) → nextPage pageSize 1.
  const items = Array.from({ length: 20 }, (_, i) => record(41 + i));
  let data;
  for (let limit = 5_000; limit <= 12_000; limit += 50) {
    setMaxOutputChars(limit);
    data = json(toolListResponse(items, 100, 3, 20));
    if (data.returnedCount === 7) break;
  }
  assert.equal(data.returnedCount, 7, "setup: 7 items returned");
  assert.deepEqual(data.nextPage, { page: 48, pageSize: 1 });
  assert.ok(data.nextPage.pageSize < SMALL_NEXT_PAGE_SIZE);
  assert.match(data.message, /page=48 a pageSize=1/);
  assert.match(data.message, /začít znovu od page=1 s pageSize=7/);
  assert.match(data.message, /zpřesnit filtr/);
});
