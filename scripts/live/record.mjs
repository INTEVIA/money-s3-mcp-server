// Live recorder (#78): runs the real tool handlers from dist/ against the real
// Money S3 API of the TEST agenda and records every GraphQL request with
// Money's answer. Raw recordings contain agenda data and stay out of git
// (scripts/.probe/rec/); scripts/live/anonymize.mjs turns them into the
// committed test/recordings/*.json.
//
//   node --env-file=.env scripts/live/record.mjs scripts/live/scenarios/<name>.mjs
//
// Safety: the configured agenda must be the TEST agenda, switch_agenda is
// refused, and every HTTP request is checked before it leaves — a request with
// an AgendaId other than the TEST agenda, or a mutation without one, throws.
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

export const TEST_AGENDA = "e1c8f836-c45e-49b9-a9fa-21a6574aa0d2";
const ROOT = new URL("../../", import.meta.url);

const scenarioPath = process.argv[2];
if (!scenarioPath) throw new Error("usage: record.mjs <scenario.mjs>");
const name = path.basename(scenarioPath, ".mjs");

const { loadConfig } = await import(new URL("dist/config.js", ROOT));
const { OAuthManager } = await import(new URL("dist/auth/oauth.js", ROOT));
const { MoneyS3Client } = await import(new URL("dist/graphql/client.js", ROOT));
const { createMcpServer } = await import(new URL("dist/server.js", ROOT));

const config = loadConfig();
if (config.agendaGuid?.toLowerCase() !== TEST_AGENDA) throw new Error("MONEY_S3_AGENDA_GUID is not the TEST agenda");

let exchanges = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  if (href.includes("/connect/token")) return realFetch(url, init); // never recorded
  const headers = new Headers(init.headers);
  const agenda = headers.get("AgendaId");
  const body = JSON.parse(String(init.body));
  const isMutation = /^\s*mutation\b/.test(String(body.query).replace(/#[^\n]*\n/g, ""));
  if (agenda !== null && agenda.toLowerCase() !== TEST_AGENDA) throw new Error(`BLOCKED: request for agenda ${agenda}`);
  if (agenda === null && isMutation) throw new Error("BLOCKED: mutation without AgendaId");
  const started = Date.now();
  const response = await realFetch(url, init);
  const text = await response.clone().text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { nonJsonBody: text.slice(0, 2000) };
  }
  exchanges?.push({ agenda: agenda === null ? null : "TEST", query: body.query, variables: body.variables ?? {}, status: response.status, ms: Date.now() - started, response: json });
  return response;
};

const m3 = new MoneyS3Client(config, new OAuthManager(config));
const server = createMcpServer(m3);
const [a, b] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "live-recorder", version: "0" });
await Promise.all([server.connect(b), client.connect(a)]);

const steps = [];
async function call(tool, args = {}, { label } = {}) {
  if (tool === "switch_agenda") throw new Error("switch_agenda is refused by the live recorder");
  exchanges = [];
  const started = Date.now();
  const r = await client.callTool({ name: tool, arguments: args });
  const text = r.content.map((c) => c.text ?? "").join("\n");
  const step = { label, tool, args, isError: Boolean(r.isError), text, ms: Date.now() - started, exchanges };
  exchanges = null;
  steps.push(step);
  const flag = step.isError ? "ERROR" : "ok";
  console.log(`== ${label ?? ""} ${tool} ${JSON.stringify(args).slice(0, 160)} → ${flag} (${step.exchanges.length} req, ${step.ms} ms)`);
  if (step.isError || process.env.REC_VERBOSE) console.log(text.slice(0, Number(process.env.REC_SLICE ?? 1500)));
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { ...step, json };
}

const scenario = (await import(path.resolve(scenarioPath))).default;
const outDir = new URL("scripts/.probe/rec/", ROOT);
fs.mkdirSync(outDir, { recursive: true });
try {
  // `setup` sends a raw request outside any recorded step (preparing a state no
  // tool can produce, e.g. a broken record); it is not part of the recording.
  const setup = async (query, variables = {}) => {
    if (/^\s*mutation\b/.test(query)) {
      const r = await m3.mutate(query, variables, { agendaGuid: TEST_AGENDA });
      const guid = Object.values(r)[0]?.guid;
      return guid ? m3.waitForImport(guid, { agendaGuid: TEST_AGENDA }) : r;
    }
    return m3.query(query, variables, { agendaGuid: TEST_AGENDA });
  };
  await scenario({ call, setup, TEST_AGENDA });
} finally {
  fs.writeFileSync(new URL(`${name}.json`, outDir), JSON.stringify({ scenario: name, recordedAt: new Date().toISOString().slice(0, 10), steps }, null, 1));
  console.log(`recorded ${steps.length} calls → scripts/.probe/rec/${name}.json`);
  await client.close();
  await server.close();
}
