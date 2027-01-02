// Issue #22 (GDPR): MCP_PERSONAL_DATA decides whether list_employees /
// get_employee return the birth number, date and place of birth.
//  - omit (default): the fields are not in the query at all (Money never sends
//    them) and are dropped from the result as a safety net;
//  - mask: 85****/1234, year of birth only, place of birth ***;
//  - show: as Money has them.
// The real handlers from dist/ run against the fake Money S3; every request is
// validated against docs/schema.graphql. All data is synthetic.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const pd = await import(new URL("../dist/helpers/personal-data.js", import.meta.url));
const { loadConfig } = await import(new URL("../dist/config.js", import.meta.url));

let fake;
before(async () => {
  fake = await startFake();
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.m3.setAgendaGuid(AGENDA);
  fake.respond = (req) =>
    defaultResponse(req.query, req.variables, { employees: { totalCount: 1, items: [employee()] } });
});
afterEach(() => pd.setPersonalDataMode("omit"));

const text = (r) => r.content[0].text;

function employee() {
  return {
    id: 7,
    personalNumber: "00007",
    lastName: "Testová",
    firstName: "Jana",
    birthNumber: "855101/1234",
    employeeTimePeriods: [
      { id: 1, birthNumber: "8551011234", dateOfBirth: "1985-01-01", placeOfBirth: "Jihlava", maidenName: "Nová" },
      { id: 2, birthNumber: "", dateOfBirth: "0001-01-01", placeOfBirth: "" },
    ],
  };
}

function assertSchemaValid() {
  assert.ok(fake.requests.length > 0, "no request sent");
  for (const req of fake.requests) assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
}

for (const tool of [
  { name: "list_employees", args: {}, pick: (out) => out.items[0], periods: false },
  { name: "get_employee", args: { id: 7 }, pick: (out) => out, periods: true },
]) {
  test(`${tool.name}: omit (default) does not read the fields and returns none`, async () => {
    const r = await fake.call(tool.name, tool.args);
    assert.ok(!r.isError, text(r));
    assert.doesNotMatch(fake.requests[0].query, /birthNumber|dateOfBirth|placeOfBirth/);
    assert.doesNotMatch(text(r), /birthNumber|dateOfBirth|placeOfBirth|855101|Jihlava/);
    assert.equal(tool.pick(JSON.parse(text(r))).lastName, "Testová");
    assertSchemaValid();
  });

  test(`${tool.name}: mask returns shortened values`, async () => {
    pd.setPersonalDataMode("mask");
    const r = await fake.call(tool.name, tool.args);
    assert.ok(!r.isError, text(r));
    assert.match(fake.requests[0].query, /birthNumber/);
    const rec = tool.pick(JSON.parse(text(r)));
    assert.equal(rec.birthNumber, "85****/1234");
    if (tool.periods) {
      const [p1, p2] = rec.employeeTimePeriods;
      assert.deepEqual(
        { birthNumber: p1.birthNumber, dateOfBirth: p1.dateOfBirth, placeOfBirth: p1.placeOfBirth, maidenName: p1.maidenName },
        { birthNumber: "85****1234", dateOfBirth: "1985", placeOfBirth: "***", maidenName: "Nová" },
      );
      // Empty values stay empty (nothing to hide)
      assert.deepEqual(
        { birthNumber: p2.birthNumber, dateOfBirth: p2.dateOfBirth, placeOfBirth: p2.placeOfBirth },
        { birthNumber: "", dateOfBirth: "0001-01-01", placeOfBirth: "" },
      );
    }
    assertSchemaValid();
  });

  test(`${tool.name}: show returns the values unchanged`, async () => {
    pd.setPersonalDataMode("show");
    const r = await fake.call(tool.name, tool.args);
    const rec = tool.pick(JSON.parse(text(r)));
    assert.equal(rec.birthNumber, "855101/1234");
    if (tool.periods) assert.equal(rec.employeeTimePeriods[0].placeOfBirth, "Jihlava");
  });
}

test("GET_EMPLOYEE in omit mode stays a valid query and keeps the other fields", async () => {
  const { GET_EMPLOYEE } = await import(new URL("../dist/graphql/queries/employees.js", import.meta.url));
  const q = pd.personalDataQuery(GET_EMPLOYEE, "omit");
  assert.doesNotMatch(q, /birthNumber|dateOfBirth|placeOfBirth/);
  assert.match(q, /maidenName/);
  assert.equal(pd.personalDataQuery(GET_EMPLOYEE, "mask"), GET_EMPLOYEE);
  assert.deepEqual(validateRequest(q, { take: 2, where: { id: { eq: 1 } } }).errors, []);
});

test("maskBirthNumber keeps only the first two and the last four digits", () => {
  assert.equal(pd.maskBirthNumber("855101/1234"), "85****/1234");
  assert.equal(pd.maskBirthNumber("855101/123"), "85***1/123"); // 9-digit (before 1954)
  assert.equal(pd.maskBirthNumber("12345"), "***");
});

test("MCP_PERSONAL_DATA: default omit, values case-insensitive, invalid value refused", () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { MONEY_S3_DOMAIN: "t", MONEY_S3_CLIENT_ID: "i", MONEY_S3_CLIENT_SECRET: "s", MONEY_S3_APP_ID: "a" });
    delete process.env.MCP_PERSONAL_DATA;
    assert.equal(loadConfig().personalData, "omit");
    process.env.MCP_PERSONAL_DATA = " Mask ";
    assert.equal(loadConfig().personalData, "mask");
    process.env.MCP_PERSONAL_DATA = "yes";
    assert.throws(() => loadConfig(), /MCP_PERSONAL_DATA musí být omit, mask nebo show/);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("tool descriptions name the mode", async () => {
  const { tools } = await fake.client.listTools();
  assert.match(tools.find((t) => t.name === "get_employee").description, /MCP_PERSONAL_DATA=omit/);
});
