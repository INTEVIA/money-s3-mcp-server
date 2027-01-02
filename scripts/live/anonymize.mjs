// Anonymizer for live recordings (#78): scripts/.probe/rec/<name>.json (real
// agenda data, never committed) → test/recordings/<name>.json.
//
//   node scripts/live/anonymize.mjs <name> [<name> …]
//
// The structure stays exactly as Money sent it — keys, nesting, types, nulls,
// empty strings, date / time formats, GUID shapes ({…}, case), enum values —
// only the data changes. Every word and number is mapped deterministically
// (HMAC with a local salt that never leaves scripts/.probe/), so one value gets
// the same replacement in every request, response and tool output and the
// recording stays consistent (an id or a document number read by one call and
// sent by the next still matches). Money's own messages keep their wording;
// only the data words inside them are replaced.
import crypto from "node:crypto";
import fs from "node:fs";

const ROOT = new URL("../../", import.meta.url);
const REC = new URL("scripts/.probe/rec/", ROOT);
const OUT = new URL("test/recordings/", ROOT);
const saltFile = new URL(".salt", REC);
if (!fs.existsSync(saltFile)) fs.writeFileSync(saltFile, crypto.randomBytes(32).toString("hex"));
const SALT = fs.readFileSync(saltFile, "utf8").trim();

const hmac = (kind, value) => crypto.createHmac("sha256", SALT).update(`${kind}\u0000${value}`).digest();

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER_CZ = "ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ";
const LOWER_CZ = "áčďéěíňóřšťúůýž";
const DIGITS = "0123456789";

/** Words kept as they are: Money / tool vocabulary that carries no agenda data. */
const KEEP_WORDS = new Set(["MCP", "TEST", "true", "false", "null", "Kč", "CZK", "EUR", "USD", "ks", "CZ", "SK"]);
// Every word of the server's own source (tool messages, field names, …): the
// tool writes them into its output itself, so they must stay as they are.
for (const file of fs.readdirSync(new URL("src/", ROOT), { recursive: true })) {
  if (!String(file).endsWith(".ts")) continue;
  for (const w of fs.readFileSync(new URL(`src/${file}`, ROOT), "utf8").match(/[\p{L}\p{N}]+/gu) ?? []) KEEP_WORDS.add(w);
}

/** Lowercase words of Money's own messages (import states, errors) keep their wording. */
function keepMoneyWords(raws) {
  const texts = [];
  const walk = (v, k) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === "object") for (const [kk, x] of Object.entries(v)) walk(x, kk);
    else if (typeof v === "string" && /^(stateInfo|message)$/.test(k)) texts.push(v);
  };
  for (const rec of raws) for (const s of rec.steps) for (const e of s.exchanges) walk(e.response, "");
  for (const rec of raws) for (const s of rec.steps) for (const e of s.exchanges) {
    const x = e.response?.data?.importStatus?.ReportXmlString;
    if (typeof x === "string") for (const m of x.matchAll(/<ErrorDescription>([^<]*)</g)) texts.push(m[1]);
  }
  for (const t of texts) for (const w of t.match(/[\p{L}]+/gu) ?? []) if (w === w.toLowerCase()) KEEP_WORDS.add(w);
}

const tokenMap = new Map();

function mapToken(token) {
  if (token.length <= 2 || KEEP_WORDS.has(token)) return token;
  if (/^\d+$/.test(token) && /^(19|20)\d\d$/.test(token)) return token; // years
  const cached = tokenMap.get(token);
  if (cached) return cached;
  const h = hmac("token", token);
  let i = 0;
  const pick = (set) => set[h[i++ % h.length] % set.length];
  let out = "";
  for (const ch of token) {
    if (UPPER.includes(ch)) out += pick(UPPER);
    else if (LOWER.includes(ch)) out += pick(LOWER);
    else if (UPPER_CZ.includes(ch)) out += pick(UPPER_CZ);
    else if (LOWER_CZ.includes(ch)) out += pick(LOWER_CZ);
    else if (DIGITS.includes(ch)) out += out === "" && token.length > 1 ? pick("123456789") : pick(DIGITS);
    else out += ch;
  }
  tokenMap.set(token, out);
  return out;
}

const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TEST_AGENDA = "e1c8f836-c45e-49b9-a9fa-21a6574aa0d2";

function mapGuid(guid) {
  const lower = guid.toLowerCase();
  if (/^0{8}-/.test(lower)) return guid;
  const hex = hmac("guid", lower).toString("hex");
  // Keep it a v4-shaped UUID and keep the original's letter case.
  let out = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  if (lower === TEST_AGENDA) out = "00000000-0000-4000-8000-0000000000aa"; // the fake's AGENDA
  return guid === guid.toUpperCase() && /[A-F]/.test(guid) ? out.toUpperCase() : out;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const ENUM_RE = /^[A-Z][A-Z_]*$/;

/** A data string: words and numbers mapped, GUIDs mapped, format kept. */
function dataString(value) {
  if (value === "" || DATE_RE.test(value) || TIME_RE.test(value) || ENUM_RE.test(value)) return value;
  return value.replace(GUID_RE, mapGuid).replace(/[\p{L}\p{N}]+/gu, (t) => (/^[0-9a-f]{4,}$/i.test(t) && t.length >= 4 && value.match(GUID_RE) ? t : mapToken(t)));
}

/** A message (Money's or the tool's own): only GUIDs and words seen in data are replaced. */
function messageString(value) {
  return value.replace(GUID_RE, mapGuid).replace(/[\p{L}\p{N}]+/gu, (t) => tokenMap.get(t) ?? t);
}

/** Numbers that are data (amounts, prices…); ids, years, counts and rates stay. */
const KEEP_NUMBER_KEY = /^(id|.*Id|year|.*Year|month|totalCount|take|skip|page|pageSize|totalPages|sequence|vatRate.*|.*VatRate|ms|status|exchangeRate.*|limit|stockTakingId|stockTakingDocumentId|workingDays|workingHours|workedDays|workedHours|percentageCalculation|warranty|rating|numericalSerieSequence|amount)$/;

function mapNumber(key, n) {
  if (!Number.isFinite(n) || n === 0 || KEEP_NUMBER_KEY.test(key)) return n;
  if (Number.isInteger(n) && Math.abs(n) <= 100) return n;
  const decimals = (String(n).split(".")[1] ?? "").length;
  const f = 0.5 + hmac("num", String(n)).readUInt16BE(0) / 65535;
  const out = Number((n * f).toFixed(decimals));
  return out === 0 ? n : out;
}

const MESSAGE_KEY = /^(message|messages|moneyMessages|stateInfo|lastStateInfo|napoveda|warning|warnings|hint|text|nonJsonBody)$/;

function anon(value, key = "", message = false) {
  if (Array.isArray(value)) return value.map((v) => anon(v, key, message));
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "query" || k === "__typename") out[k] = v; // GraphQL documents carry no data
      else if (k === "ReportXmlString" && typeof v === "string") out[k] = xml(v);
      else if (k === "locations" || k === "path" || k === "extensions") out[k] = v;
      else out[k] = anon(v, k, message || MESSAGE_KEY.test(k));
    }
    return out;
  }
  if (typeof value === "string") return message ? messageString(value) : dataString(value);
  if (typeof value === "number") return mapNumber(key, value);
  return value;
}

/** Money's XML report: text nodes are data, except the error descriptions. */
function xml(text) {
  return text.replace(/(<(\w+)[^>]*>)([^<]+)(?=<)/g, (m, open, tag, body) =>
    /^\s+$/.test(body) ? m : open + (tag === "ErrorDescription" || tag === "Status" || tag === "ErrorTypeCoded" ? messageString(body) : dataString(body)),
  );
}

/** A tool output: JSON is data (its message keys excepted), anything else a message. */
function toolText(text) {
  try {
    return JSON.stringify(anon(JSON.parse(text)));
  } catch {
    return messageString(text);
  }
}

function anonymizeRecording(rec) {
  return {
    scenario: rec.scenario,
    recordedAt: rec.recordedAt,
    note: "Live recording from the Money S3 TEST agenda, anonymized by scripts/live/anonymize.mjs (structure kept, data replaced).",
    steps: rec.steps.map((s) => ({
      ...(s.label ? { label: s.label } : {}),
      tool: s.tool,
      args: anon(s.args),
      isError: s.isError,
      text: toolText(s.text),
      exchanges: s.exchanges.map((e) => ({ query: e.query, variables: anon(e.variables), status: e.status, response: anon(e.response) })),
    })),
  };
}

const names = process.argv.slice(2);
const raws = names.map((n) => JSON.parse(fs.readFileSync(new URL(`${n}.json`, REC), "utf8")));
keepMoneyWords(raws);
// Pass 1 fills the word map from every data value (messages use it in pass 2).
for (const rec of raws) anonymizeRecording(rec);
fs.mkdirSync(OUT, { recursive: true });
for (const [i, rec] of raws.entries()) {
  const out = anonymizeRecording(rec);
  fs.writeFileSync(new URL(`${names[i]}.json`, OUT), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`test/recordings/${names[i]}.json: ${out.steps.length} calls, ${out.steps.reduce((n, s) => n + s.exchanges.length, 0)} requests`);
}

// Leak check: no mapped data word of 4+ characters may survive in the output
// (a word that is also part of Money's own vocabulary in messages is listed).
const outText = names.map((n) => fs.readFileSync(new URL(`${n}.json`, OUT), "utf8")).join("\n");
const outWords = new Set(outText.match(/[\p{L}\p{N}]+/gu));
const leaks = [...tokenMap.keys()].filter((t) => t.length >= 4 && !/^\d+$/.test(t) && outWords.has(t) && tokenMap.get(t) !== t);
if (leaks.length) console.log(`words present in both data and messages/queries (check): ${leaks.slice(0, 80).join(" ")}`);
const realGuids = [...new Set((JSON.stringify(raws).match(GUID_RE) ?? []).map((g) => g.toLowerCase()))].filter((g) => !/^0{8}/.test(g));
const guidLeaks = realGuids.filter((g) => outText.toLowerCase().includes(g));
if (guidLeaks.length) {
  console.error(`REAL GUIDS IN OUTPUT: ${guidLeaks.length}`);
  process.exitCode = 1;
}
