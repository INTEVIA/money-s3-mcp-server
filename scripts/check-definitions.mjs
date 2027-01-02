// Read-only check: do the agenda(s) contain the XML transfer definitions that
// the write tools use by default (schema defaults of every create/update
// mutation)? Reads definitionXMLTransfers only, writes nothing.
//
//   npm run check:definitions                      # agenda from MONEY_S3_AGENDA_GUID
//   npm run check:definitions -- --agenda <GUID>   # one or more agendas (repeatable)
//   npm run check:definitions -- --all             # every agenda the API key can see
//   npm run -s check:definitions -- --json         # machine-readable output
//
// For --json use `npm run -s` (or `node scripts/check-definitions.mjs --json`
// after a build): without -s npm prints its script banners to stdout ahead of
// the JSON.
//
// Uses the same MONEY_S3_* environment as the server. Exit code 0 = all
// defaults present, 1 = something is missing, 2 = usage / connection error.
import { loadConfig } from "../dist/config.js";
import { OAuthManager } from "../dist/auth/oauth.js";
import { MoneyS3Client } from "../dist/graphql/client.js";
import { LIST_AGENDAS } from "../dist/graphql/queries/agenda.js";
import {
  compareDefinitionDefaults,
  fetchAllDefinitions,
} from "../dist/helpers/definition-xml-transfer.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseArgs(argv) {
  const opts = { agendas: [], all: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") opts.all = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--agenda") {
      const guid = argv[i + 1];
      if (guid === undefined || guid.startsWith("--")) throw new Error("Chybí GUID agendy za --agenda.");
      if (!UUID_RE.test(guid)) throw new Error(`Neplatný GUID agendy: ${guid}`);
      opts.agendas.push(guid);
      i++;
    } else if (a === "--help" || a === "-h") opts.help = true;
    else throw new Error(`Neznámý argument: ${a}`);
  }
  if (opts.all && opts.agendas.length > 0) throw new Error("--all a --agenda nelze kombinovat.");
  return opts;
}

async function listAllAgendas(client) {
  const agendas = [];
  for (let skip = 0; skip < 1000; skip += 50) {
    const res = await client.queryWithoutAgenda(LIST_AGENDAS, { skip, take: 50 });
    agendas.push(...(res.agendas.items ?? []));
    if (agendas.length >= res.agendas.totalCount) break;
  }
  return agendas.map((a) => ({ guid: a.guid, name: a.name }));
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  if (opts.help) {
    console.error("Použití: npm run -s check:definitions -- [--agenda GUID]... | [--all] [--json]");
    return 0;
  }

  const config = loadConfig();
  const client = new MoneyS3Client(config, new OAuthManager(config));

  let targets;
  if (opts.all) targets = await listAllAgendas(client);
  else if (opts.agendas.length > 0) targets = opts.agendas.map((guid) => ({ guid }));
  else if (config.agendaGuid) targets = [{ guid: config.agendaGuid }];
  else {
    console.error("Není zadána agenda: nastavte MONEY_S3_AGENDA_GUID nebo použijte --agenda / --all.");
    return 2;
  }

  const results = [];
  for (const t of targets) {
    client.setAgendaGuid(t.guid);
    try {
      const definitions = await fetchAllDefinitions(client);
      results.push({ agenda: t, report: compareDefinitionDefaults(definitions) });
    } catch (e) {
      results.push({ agenda: t, error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      const label = r.agenda.name ? `${r.agenda.name} (${r.agenda.guid})` : r.agenda.guid;
      if (r.error) {
        console.log(`✗ ${label}: chyba — ${r.error}`);
        continue;
      }
      const { report } = r;
      console.log(
        `${report.ok ? "✓" : "✗"} ${label}: ${report.checkedDefaults - report.missing.length}/${report.checkedDefaults} ` +
          `výchozích definic nalezeno (definic v agendě: ${report.definitionsInAgenda})`,
      );
      for (const row of report.rows.filter((x) => x.status !== "OK")) {
        console.log(`    ${row.status.padEnd(11)} ${row.shortCut.padEnd(12)} ${row.mutations.join(", ")}`);
      }
    }
  }

  if (results.some((r) => r.error)) return 2;
  return results.every((r) => r.report.ok) ? 0 : 1;
}

// Set exitCode instead of calling process.exit(): stdout to a pipe is
// asynchronous, and process.exit() would truncate a large --json report.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 2;
  },
);
