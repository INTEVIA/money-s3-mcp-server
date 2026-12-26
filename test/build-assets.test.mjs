// Issue #13 acceptance (#31): running the build twice must not nest the assets
// (`dist/assets/assets`), and the favicon must land in dist/assets/. The asset
// step of the real build (`build:assets` from package.json) is run twice in a scratch
// directory, so the test neither rebuilds dist/ under the other test files nor
// depends on tsc. CI additionally runs the full `npm run check:build-twice`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

/** The asset copy step of the build (`build:assets`, called by `build`). */
function assetStep() {
  const step = pkg.scripts["build:assets"];
  assert.ok(step, "package.json has no build:assets script");
  assert.match(pkg.scripts.build, /npm run build:assets/, "build does not run build:assets");
  return step;
}

test("the build's asset copy is idempotent: no dist/assets/assets after two runs", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "money-s3-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "src"), { recursive: true });
  cpSync(new URL("src/assets", root), join(dir, "src", "assets"), { recursive: true });

  const step = assetStep();
  for (let run = 0; run < 2; run++) execFileSync("sh", ["-c", step], { cwd: dir, stdio: "pipe" });

  assert.equal(existsSync(join(dir, "dist", "assets", "assets")), false, "second build nested dist/assets/assets");
  assert.ok(existsSync(join(dir, "dist", "assets", "favicon.png")), "dist/assets/favicon.png missing");
  assert.deepEqual(
    readdirSync(join(dir, "dist", "assets")).sort(),
    readdirSync(new URL("src/assets", root)).sort(),
    "dist/assets must mirror src/assets exactly",
  );
});

test("the real dist/ (built by npm test) has the favicon and no nested assets", () => {
  assert.ok(existsSync(new URL("dist/assets/favicon.png", root)), "dist/assets/favicon.png missing");
  assert.equal(existsSync(new URL("dist/assets/assets", root)), false, "dist/assets/assets exists");
});
