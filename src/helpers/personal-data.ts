/**
 * Employee personal data (#22): birth number (rodné číslo), date and place of
 * birth. Every tool output goes into the conversation with the AI model and
 * stays in its history, and no other tool needs these values (wage tools find
 * the employee by ID / personal number). `MCP_PERSONAL_DATA` decides what
 * list_employees / get_employee return:
 *
 * - `omit` (default): the fields are not read from Money at all;
 * - `mask`: read, but returned shortened — birth number 85xxxx/1234 (digits starred), only
 *   the year of birth, place of birth `***`;
 * - `show`: returned as Money has them.
 */

export const PERSONAL_DATA_MODES = ["omit", "mask", "show"] as const;
export type PersonalDataMode = (typeof PERSONAL_DATA_MODES)[number];

/** Employee fields covered by the switch (IEmployee / IEmployeeTimePeriod). */
export const PERSONAL_DATA_FIELDS = ["birthNumber", "dateOfBirth", "placeOfBirth"] as const;

let mode: PersonalDataMode = "omit";

export function setPersonalDataMode(value: PersonalDataMode): void {
  mode = value;
}

export function getPersonalDataMode(): PersonalDataMode {
  return mode;
}

const FIELD_LINE_RE = new RegExp(`^[ \\t]*(?:${PERSONAL_DATA_FIELDS.join("|")})[ \\t]*\\r?\\n`, "gm");

/** The query without the personal data fields in `omit` mode (they are never read). */
export function personalDataQuery(query: string, current: PersonalDataMode = mode): string {
  return current === "omit" ? query.replace(FIELD_LINE_RE, "") : query;
}

/** Birth number with only the first two and the last four digits: 855101/1234 → 85, four stars, /1234. */
export function maskBirthNumber(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 7) return "***";
  let seen = 0;
  return value.replace(/\d/g, (d) => {
    seen += 1;
    return seen <= 2 || seen > digits.length - 4 ? d : "*";
  });
}

/** Only the year of a date ("1985-03-12" → "1985"); Money's empty date stays as it is. */
function maskDate(value: string): string {
  const year = /^(\d{4})-/.exec(value)?.[1];
  return year && year !== "0001" ? year : value;
}

function maskField(key: string, value: unknown): unknown {
  if (typeof value !== "string" || value.trim() === "") return value;
  if (key === "birthNumber") return maskBirthNumber(value);
  if (key === "dateOfBirth") return maskDate(value);
  return "***";
}

const FIELDS = new Set<string>(PERSONAL_DATA_FIELDS);

/**
 * Apply the mode to a read result (records, lists, nested time periods). In
 * `omit` mode the query already left the fields out; they are dropped here too,
 * so nothing slips through a query that was not filtered.
 */
export function applyPersonalData<T>(value: T, current: PersonalDataMode = mode): T {
  if (current === "show") return value;
  return walk(value, current) as T;
}

function walk(value: unknown, current: PersonalDataMode): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, current));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (FIELDS.has(key)) {
      if (current === "mask") out[key] = maskField(key, v);
      continue;
    }
    out[key] = walk(v, current);
  }
  return out;
}

/** Sentence for the employee tool descriptions. */
export function personalDataNote(current: PersonalDataMode = mode): string {
  switch (current) {
    case "omit":
      return " Rodné číslo, datum a místo narození server nevrací (MCP_PERSONAL_DATA=omit, GDPR).";
    case "mask":
      return " Rodné číslo, datum a místo narození jsou zkrácené (MCP_PERSONAL_DATA=mask, GDPR): rodné číslo 85****/1234, jen rok narození, místo ***.";
    default:
      return "";
  }
}
