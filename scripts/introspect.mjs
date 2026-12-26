// Regenerates docs/schema.graphql from a live Money S3 S3Api. The API (Hot
// Chocolate) serves its full SDL at GET /graphql/?sdl without a token, so only
// MONEY_S3_DOMAIN is needed (or MONEY_S3_LOCAL=true for http://localhost:85).
// Run by hand when Money S3 is upgraded, then `npm run check:contract`.
//
// Usage: MONEY_S3_DOMAIN=yourcompany npm run introspect
// Adapted from hlebtkachenko/moneys3-mcp, MIT (scripts/introspect.mjs).
import fs from "node:fs";
import { buildSchema } from "graphql";

const local = process.env.MONEY_S3_LOCAL === "true";
const domain = process.env.MONEY_S3_DOMAIN;
if (!local && !domain) {
  console.error("Chybí proměnná MONEY_S3_DOMAIN (nebo MONEY_S3_LOCAL=true).");
  process.exit(1);
}
const endpoint = local ? "http://localhost:85/graphql/?sdl" : `https://${domain}.api.moneys3.eu/graphql/?sdl`;
const res = await fetch(endpoint, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) {
  console.error(`GET ${endpoint} selhal: HTTP ${res.status}`);
  process.exit(1);
}
// Money S3 serves the SDL with mixed CRLF/LF line endings; keep the file LF-only so
// a re-run diffs cleanly.
const sdl = (await res.text()).replace(/\r\n/g, "\n");
const schema = buildSchema(sdl); // fail before writing anything that does not parse

const out = new URL("../docs/schema.graphql", import.meta.url);
fs.writeFileSync(
  out,
  `# Money S3 GraphQL schema from a live S3Api (GET /graphql/?sdl), ${new Date().toISOString().slice(0, 10)}.\n` +
    `# Regenerate with: npm run introspect\n\n${sdl.trimEnd()}\n`,
);
console.log(
  `Zapsáno ${out.pathname}: ${Object.keys(schema.getTypeMap()).length} typů, ` +
    `${Object.keys(schema.getQueryType().getFields()).length} dotazů, ` +
    `${Object.keys(schema.getMutationType().getFields()).length} mutací.`,
);
