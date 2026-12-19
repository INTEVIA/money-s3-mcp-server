// Issue #34: CHANGELOG.md `[Unreleased]` must stay consistent after merges of
// several MRs — one section per kind, in Keep a Changelog order, and no blank
// lines splitting a section's bullet list into visual blocks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SECTION_ORDER = ["Přidáno", "Změněno", "Nekompatibilní změny", "Odebráno", "Opraveno", "Bezpečnost"];

/** Lines of the `[Unreleased]` block (without its `## [Unreleased]` heading). */
export function unreleasedLines(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^## \[Unreleased\]/.test(l));
  assert.ok(start >= 0, "CHANGELOG.md has no ## [Unreleased] section");
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).map((line, i) => ({ line, no: start + 2 + i }));
}

/** Problems of an `[Unreleased]` block; empty when it is consistent. */
export function changelogProblems(text) {
  const problems = [];
  const lines = unreleasedLines(text);
  const sections = lines.filter(({ line }) => /^### /.test(line));
  const names = sections.map(({ line }) => line.slice(4).trim());

  const seen = new Set();
  for (const [i, name] of names.entries()) {
    if (seen.has(name)) problems.push(`ř. ${sections[i].no}: duplicitní sekce „${name}“`);
    seen.add(name);
    if (!SECTION_ORDER.includes(name)) problems.push(`ř. ${sections[i].no}: neznámá sekce „${name}“`);
  }
  const known = names.filter((n) => SECTION_ORDER.includes(n));
  for (let i = 1; i < known.length; i++) {
    if (SECTION_ORDER.indexOf(known[i]) < SECTION_ORDER.indexOf(known[i - 1])) {
      problems.push(`sekce „${known[i]}“ má být před „${known[i - 1]}“ (pořadí ${SECTION_ORDER.join(", ")})`);
    }
  }

  // Inside a section: after its heading's blank line, every line is part of the
  // bullet list; a blank line is allowed only right before the next heading.
  for (let i = 0; i < lines.length; i++) {
    const { line, no } = lines[i];
    if (line.trim() !== "") continue;
    const prev = lines[i - 1]?.line ?? "";
    const next = lines[i + 1]?.line;
    if (next === undefined || next.trim() === "" || /^#{2,4} /.test(next) || /^#{2,4} /.test(prev)) continue;
    if (i === 0) continue;
    problems.push(`ř. ${no}: prázdný řádek uvnitř sekce (před „${next.trim().slice(0, 40)}…“)`);
  }

  for (const { line, no } of lines) {
    if (line.trim() === "" || /^#{3,4} /.test(line) || /^\s*- /.test(line) || /^\s{2,}\S/.test(line)) continue;
    problems.push(`ř. ${no}: text mimo seznam / nadpis („${line.slice(0, 40)}…“)`);
  }
  return problems;
}

test("CHANGELOG [Unreleased]: one section per kind, Keep a Changelog order, no blank lines inside lists (#34)", () => {
  const text = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  assert.deepEqual(changelogProblems(text), []);
});

test("the CHANGELOG check catches duplicate sections, wrong order, blank lines and loose text", () => {
  const bad = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "### Bezpečnost dat",
    "",
    "- a",
    "",
    "### Opraveno",
    "",
    "- b",
    "",
    "- c",
    "",
    "Mezititulek bez formátování:",
    "",
    "### Přidáno",
    "",
    "- d",
    "",
    "### Opraveno",
    "",
    "- e",
    "",
    "## [1.0.0]",
    "",
    "### Opraveno",
    "",
    "- old",
    "",
  ].join("\n");
  const problems = changelogProblems(bad).join("\n");
  assert.match(problems, /neznámá sekce „Bezpečnost dat“/);
  assert.match(problems, /duplicitní sekce „Opraveno“/);
  assert.match(problems, /„Přidáno“ má být před „Opraveno“/);
  assert.match(problems, /prázdný řádek uvnitř sekce \(před „- c/);
  assert.match(problems, /text mimo seznam/);
  // Released versions are not checked.
  assert.doesNotMatch(problems, /old/);

  const good = ["## [Unreleased]", "", "### Přidáno", "", "- a", "  pokračování", "  - pod", "", "### Bezpečnost", "", "- b", ""].join("\n");
  assert.deepEqual(changelogProblems(good), []);
});
