// Issue #63: production dependencies must have no known vulnerabilities.
// Runs `npm audit --omit=dev --json` against package-lock.json (no install
// needed) and fails on every advisory that is not on ALLOWED below. Run via
// `npm run check:audit` (CI job `audit`).
//
// An allowed advisory needs a ticket and a reason; when it disappears from the
// report (fixed upstream or by an upgrade) the script says so, and the entry
// should be removed.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Advisory URL → why it is tolerated for now (with the ticket that resolves it). */
export const ALLOWED = {};

/** All advisories (objects in `via`) of an `npm audit --json` report (auditReportVersion 2). */
export function advisories(report) {
  const out = new Map();
  for (const vuln of Object.values(report?.vulnerabilities ?? {})) {
    for (const via of vuln.via ?? []) {
      if (via && typeof via === "object" && via.url) {
        out.set(via.url, { url: via.url, name: via.name, severity: via.severity, title: via.title, range: via.range });
      }
    }
  }
  return [...out.values()];
}

/** `{ problems, stale }`: advisories not allowed, and allowed ones no longer reported. */
export function auditProblems(report, allowed = ALLOWED) {
  if (!report || typeof report !== "object" || !("vulnerabilities" in report)) {
    return { problems: [`unexpected npm audit output${report?.error ? `: ${report.error.summary ?? report.error.code}` : ""}`], stale: [] };
  }
  const found = advisories(report);
  const problems = found
    .filter((a) => !(a.url in allowed))
    .map((a) => `${a.severity} ${a.name} ${a.range ?? ""} — ${a.title} (${a.url})`);
  const urls = new Set(found.map((a) => a.url));
  const stale = Object.keys(allowed).filter((url) => !urls.has(url));
  return { problems, stale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const run = spawnSync(npm, ["audit", "--omit=dev", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    console.error(`check:audit: npm audit did not return JSON (exit ${run.status}): ${(run.stderr || run.stdout || "").trim().slice(0, 500)}`);
    process.exit(1);
  }
  const { problems, stale } = auditProblems(report);
  for (const url of stale) console.error(`check:audit: allowed advisory no longer reported, remove it from ALLOWED: ${url}`);
  for (const url of Object.keys(ALLOWED)) if (!stale.includes(url)) console.error(`check:audit: allowed: ${url} — ${ALLOWED[url]}`);
  if (problems.length) {
    for (const p of problems) console.error(`check:audit: ${p}`);
    console.error("check:audit: production dependencies have known vulnerabilities — try `npm audit fix --omit=dev` (lockfile only)");
    process.exit(1);
  }
  console.error("check:audit: OK (no known vulnerabilities in production dependencies outside ALLOWED)");
}
