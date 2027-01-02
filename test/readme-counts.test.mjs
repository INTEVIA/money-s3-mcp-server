// Issue #35: the tool counts written in README.md must not go stale. The
// catalogue snapshot (test/tool-titles.snapshot.json, checked against the real
// registry by test/tools.test.mjs) is the single source of the tool set; this
// test only compares README.md with it — no source text of src/ is read (the
// file counts of the architecture tree are compared with directory listings).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const TOOLS = Object.keys(JSON.parse(readFileSync(new URL("./tool-titles.snapshot.json", import.meta.url), "utf8")));

/** Sections "### Name (N nastroju)" of the catalogue with the tools of their table rows. */
export function catalogueSections(text) {
  const sections = [];
  let current;
  for (const line of text.split("\n")) {
    const heading = line.match(/^### (.+) \((\d+) nastroj\w*\)\s*$/);
    if (heading) {
      current = { name: heading[1], count: Number(heading[2]), tools: [] };
      sections.push(current);
      continue;
    }
    if (/^#{1,3} /.test(line)) {
      current = undefined;
      continue;
    }
    const row = line.match(/^\| `([a-z_]+)` \|/);
    if (current && row) current.tools.push(row[1]);
  }
  return sections;
}

test("README: total tool count matches the catalogue", () => {
  const totals = [...README.matchAll(/## Dostupne nastroje \((\d+)\)/g)].map((m) => Number(m[1]));
  assert.deepEqual(totals, [TOOLS.length], "heading „## Dostupne nastroje (N)“");
  const desktop = [...README.matchAll(/zpristupni (\d+) nastroj/g)].map((m) => Number(m[1]));
  assert.deepEqual(desktop, [TOOLS.length], "„zpristupni N nastroju“");
  const tree = [...README.matchAll(/# (\d+) MCP nastroj/g)].map((m) => Number(m[1]));
  assert.deepEqual(tree, [TOOLS.length], "architecture tree „# N MCP nastroju“");
});

/** Directories "name/ (N souboru)" of the "src/" tree in README.md, with their paths. */
export function treeFileCounts(text) {
  const counts = [];
  const stack = [];
  let inTree = false;
  for (const line of text.split("\n")) {
    if (line === "src/") {
      inTree = true;
      stack.length = 0;
      stack.push("src");
      continue;
    }
    if (!inTree) continue;
    const entry = line.match(/^((?:│ {3}| {4})*)[├└]── ([^\s#]+)(?: \((\d+) soubor\w*\))?/);
    if (!entry) {
      inTree = false;
      continue;
    }
    const depth = entry[1].length / 4 + 1;
    stack.length = depth;
    const name = entry[2].replace(/\/$/, "");
    stack.push(name);
    if (entry[3]) counts.push({ path: stack.join("/"), count: Number(entry[3]) });
  }
  return counts;
}

test("README: file counts in the architecture tree match the directories", () => {
  const counts = treeFileCounts(README);
  assert.ok(counts.some((c) => c.path === "src/tools"), "„tools/ (N souboru)“ not found in README.md");
  for (const { path, count } of counts) {
    const files = readdirSync(new URL(`../${path}/`, import.meta.url)).filter((f) => f.endsWith(".ts"));
    assert.equal(files.length, count, `„${path}/ (${count} souboru)“ but the directory has ${files.length} .ts files`);
  }
});

test("treeFileCounts follows the nesting of the tree", () => {
  const sample = [
    "```", "src/", "├── index.ts                 # x", "├── graphql/",
    "│   ├── client.ts", "│   └── queries/ (3 souboru)  # y", "├── tools/ (2 souboru)  # z", "```",
  ].join("\n");
  assert.deepEqual(treeFileCounts(sample), [
    { path: "src/graphql/queries", count: 3 },
    { path: "src/tools", count: 2 },
  ]);
});

test("README: every section count matches its table and every tool is listed exactly once", () => {
  const sections = catalogueSections(README);
  assert.ok(sections.length > 5, "catalogue sections not found in README.md");
  for (const s of sections) {
    assert.equal(s.tools.length, s.count, `„### ${s.name} (${s.count} …)“ lists ${s.tools.length} tools`);
  }
  const listed = sections.flatMap((s) => s.tools);
  const unknown = listed.filter((n) => !TOOLS.includes(n));
  const missing = TOOLS.filter((n) => !listed.includes(n));
  const duplicate = listed.filter((n, i) => listed.indexOf(n) !== i);
  assert.deepEqual({ unknown, missing, duplicate }, { unknown: [], missing: [], duplicate: [] });
});

test("catalogueSections parses headings and table rows", () => {
  const sample = [
    "### A (2 nastroju)", "| Nastroj | Popis |", "| `list_a` | x |", "| `get_a` | y |",
    "### B (1 nastroj)", "| `check_b` | z |", "## Dalsi", "| `ignored_tool` | w |",
  ].join("\n");
  assert.deepEqual(catalogueSections(sample), [
    { name: "A", count: 2, tools: ["list_a", "get_a"] },
    { name: "B", count: 1, tools: ["check_b"] },
  ]);
});
