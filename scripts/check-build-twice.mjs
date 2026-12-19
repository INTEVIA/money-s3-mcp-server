// Issue #13 / #31: after `npm run build && npm run build` the assets must not
// be nested (dist/assets/assets), the favicon must be in dist/assets/ and
// dist/assets/ must mirror src/assets/ exactly (same check as
// test/build-assets.test.mjs). Run via `npm run check:build-twice` (CI job `test`).
import { existsSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const problems = [];
if (existsSync(new URL("dist/assets/assets", root))) problems.push("dist/assets/assets exists (assets nested by a repeated build)");
if (!existsSync(new URL("dist/assets/favicon.png", root))) problems.push("dist/assets/favicon.png missing");
if (existsSync(new URL("dist/assets", root))) {
  const dist = readdirSync(new URL("dist/assets", root)).sort();
  const src = readdirSync(new URL("src/assets", root)).sort();
  const extra = dist.filter((n) => !src.includes(n));
  const missing = src.filter((n) => !dist.includes(n));
  if (extra.length) problems.push(`dist/assets has entries not in src/assets: ${extra.join(", ")}`);
  if (missing.length) problems.push(`dist/assets is missing: ${missing.join(", ")}`);
}

if (problems.length) {
  for (const p of problems) console.error(`check:build-twice: ${p}`);
  process.exit(1);
}
console.error("check:build-twice: OK (dist/assets mirrors src/assets, favicon present, no dist/assets/assets)");
