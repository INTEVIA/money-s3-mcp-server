// Live recordings (#78): every tool call recorded against the real Money S3 API
// (TEST agenda, scripts/live/record.mjs), anonymized with the structure kept
// (scripts/live/anonymize.mjs), is replayed here: the real handlers from dist/
// run against the fake Money S3, which answers each request with the response
// Money really gave. The tool must send the same operations in the same order
// with the same variables and give the same output — so a change of a tool's
// requests or of how it reads Money's answers shows up as a diff against what
// the real API did. Every recorded request is also validated against
// docs/schema.graphql.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parse } from "graphql";
import { startFake, AGENDA } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const { setLegislation } = await import(new URL("../dist/helpers/legislation.js", import.meta.url));

const DIR = new URL("./recordings/", import.meta.url);
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort() : [];

const opName = (query) => {
  const op = parse(query).definitions.find((d) => d.kind === "OperationDefinition");
  return `${op.operation} ${op.name?.value ?? "(anonymous)"}`;
};

let fake;
before(async () => {
  fake = await startFake({ legislation: "SK", config: { importPollTimeoutMs: 600_000, importPollIntervalMs: 0 } });
});
after(() => fake?.close());

test("recordings exist", () => assert.ok(files.length > 0));

for (const file of files) {
  const rec = JSON.parse(fs.readFileSync(new URL(file, DIR), "utf8"));
  // One file is one session: steps run in order (legislation detection and
  // other per-process state carry over from one call to the next, as live).
  test(`${file}: ${rec.steps.length} calls replay as recorded`, async (t) => {
    // Each recording was a fresh process: the agenda's legislation was not detected yet.
    setLegislation(AGENDA, undefined);
    for (const [i, step] of rec.steps.entries()) {
      const where = `${file} #${i} ${step.label ?? ""} ${step.tool}`;
      let n = 0;
      const problems = [];
      fake.requests.length = 0;
      fake.respond = (req) => {
        const want = step.exchanges[n++];
        if (!want) {
          problems.push(`extra request ${opName(req.query)}`);
          return Response.json({ errors: [{ message: "not recorded" }], data: null });
        }
        if (opName(req.query) !== opName(want.query)) problems.push(`request ${n}: ${opName(req.query)} instead of ${opName(want.query)}`);
        else if (req.query !== want.query) problems.push(`request ${n} (${opName(req.query)}): query text differs`);
        if (/^mutation/.test(opName(req.query))) {
          try {
            assert.deepEqual(req.variables, want.variables);
          } catch {
            problems.push(`request ${n} (${opName(req.query)}): variables ${JSON.stringify(req.variables)} instead of ${JSON.stringify(want.variables)}`);
          }
        }
        return Response.json(want.response, { status: want.status });
      };
      const r = await fake.call(step.tool, step.args);
      const text = r.content.map((c) => c.text ?? "").join("\n");
      if (n < step.exchanges.length) problems.push(`${step.exchanges.length - n} recorded requests not sent`);
      if (Boolean(r.isError) !== step.isError) problems.push(`isError ${Boolean(r.isError)} instead of ${step.isError}`);
      if (text !== step.text) problems.push(`output differs:\n  got  ${text.slice(0, 600)}\n  want ${step.text.slice(0, 600)}`);
      for (const e of step.exchanges) {
        const { errors } = validateRequest(e.query, e.variables);
        if (errors.length) problems.push(`recorded request invalid against the schema: ${errors.join("; ")}`);
      }
      if (problems.length) t.diagnostic(`${where}\n${problems.join("\n")}`);
      assert.deepEqual(problems, [], where);
    }
  });
}
