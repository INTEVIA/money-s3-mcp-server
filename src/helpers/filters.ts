/**
 * Filter builder utilities.
 * Convert simple tool parameters into GraphQL where objects.
 */

/** Build a date range filter: { gte: dateFrom, lte: dateTo } */
export function dateRangeFilter(
  dateFrom?: string,
  dateTo?: string,
): Record<string, string> | undefined {
  if (!dateFrom && !dateTo) return undefined;
  const filter: Record<string, string> = {};
  // The filtered fields are GraphQL `Date`: a date-time (accepted by the date
  // parameters since #77, e.g. copied from get_*) is sent as its day.
  if (dateFrom) filter.gte = dayPart(dateFrom);
  if (dateTo) filter.lte = dayPart(dateTo);
  return filter;
}

function dayPart(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T/.exec(value);
  return match ? match[1] : value;
}

/** Build an exact-match filter: { eq: value } */
export function eqFilter<T extends string | number | boolean>(
  value: T | undefined,
): { eq: T } | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return { eq: value };
}

/**
 * Build a contains filter: { contains: value }.
 * Use for fields with StringOperationFilterInput (supports contains).
 * Falls back to { eq: value } for fields with EqualNonEqualStringOperationFilterInput.
 * Check docs/schema.graphql to know which filter type a field uses.
 */
export function containsFilter(
  value: string | undefined,
): { contains: string } | undefined {
  if (value === undefined || value === "") return undefined;
  return { contains: value };
}

/** Build a nested sub-filter for partner address by ICO */
export function partnerIcoFilter(
  ico?: string,
): Record<string, unknown> | undefined {
  if (!ico) return undefined;
  return {
    identificationNumber: { eq: ico },
  };
}

/**
 * Assemble a where object from field filters, dropping undefined entries.
 * Returns undefined if no filters are active (= no filtering).
 */
export function buildWhere(
  fields: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const where: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      where[key] = value;
    }
  }
  return Object.keys(where).length > 0 ? where : undefined;
}

/**
 * Tie-breakers of document lists (…SortInput with both `id` and `year`).
 * `id` alone is not unique: document IDs repeat across accounting years (#62),
 * so a list without a year filter needs `year` to page deterministically.
 */
export const DOCUMENT_TIE_BREAKERS: readonly string[] = ["id", "year"];

/**
 * Build an order array from sortBy/sortDirection params.
 *
 * `tieBreakers` are appended (ascending, skipping the primary field) so that
 * skip/take paging over a field with duplicates is deterministic (#37, #44):
 * documents pass DOCUMENT_TIE_BREAKERS (`id` and `year` — document IDs repeat
 * across accounting years, #62), yearly codebooks their key and `year` — the
 * same shortcut exists once per accounting year, and without a total order
 * records could repeat or vanish between pages. A dotted tie-breaker (`warehouse.id`)
 * sorts by a field of a sub-sort input: `{ warehouse: { id: "ASC" } }`.
 */
export function buildOrder(
  sortBy: string,
  sortDirection: string,
  tieBreakers: readonly string[] = [],
): Array<Record<string, unknown>> {
  const order: Array<Record<string, unknown>> = [{ [sortBy]: sortDirection }];
  const used = new Set<string>([sortBy]);
  for (const field of tieBreakers) {
    if (used.has(field)) continue;
    used.add(field);
    const path = field.split(".");
    let entry: unknown = "ASC";
    for (let i = path.length - 1; i >= 0; i--) entry = { [path[i]]: entry };
    order.push(entry as Record<string, unknown>);
  }
  return order;
}

/** Time zone of Money S3 agendas (Czech/Slovak) — day boundaries of DateTime filters. */
export const MONEY_TIME_ZONE = "Europe/Prague";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Date (YYYY-MM-DD) or ISO 8601 date-time with an offset, seconds optional
 * (#43). Groups: year, month, day, hour, minute, second, fraction, zone.
 */
export const DATE_OR_DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

/**
 * True when the value matches DATE_OR_DATE_TIME_RE and names a real calendar
 * day and time (#43): the date is checked by a round trip through Date.UTC,
 * so 2026-02-30 is refused instead of silently rolling over to 2026-03-02;
 * hours 00–23, minutes and seconds 00–59, offset at most ±14:00.
 */
export function isValidDateOrDateTime(value: string): boolean {
  const m = DATE_OR_DATE_TIME_RE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return false;
  }
  if (m[4] === undefined) return true;
  if (Number(m[4]) > 23 || Number(m[5]) > 59) return false;
  if (m[6] !== undefined && Number(m[6]) > 59) return false;
  const zone = m[8];
  if (zone !== "Z") {
    const [oh, om] = zone.slice(1).split(":").map(Number);
    if (om > 59 || oh * 60 + om > 14 * 60) return false;
  }
  return true;
}

/**
 * Completes an ISO 8601 date-time without seconds (2026-03-01T08:00+01:00)
 * to the RFC 3339 form the API's DateTime scalar requires
 * (2026-03-01T08:00:00+01:00). Anything else is returned unchanged.
 */
export function withSeconds(value: string): string {
  return value.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/, "$1:00$2");
}

/** UTC offset ("+01:00" / "+02:00") of Europe/Prague at the given calendar day and wall-clock time. */
export function pragueOffset(date: string, time = "12:00:00"): string {
  const probe = new Date(`${date}T${time}Z`);
  if (!DATE_ONLY_RE.test(date) || !isValidDateOrDateTime(date) || Number.isNaN(probe.getTime())) throw new Error(`Neplatné datum ${date} (očekává se YYYY-MM-DD)`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone: MONEY_TIME_ZONE, timeZoneName: "longOffset" })
    .formatToParts(probe)
    .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = name.match(/^GMT([+-]\d{2}):?(\d{2})?$/);
  return m ? `${m[1]}:${m[2] ?? "00"}` : "+00:00";
}

/**
 * Range filter on a DateTime field from date parameters (#43). A bare date
 * (YYYY-MM-DD) is widened to the whole day in Czech local time — `dateFrom`
 * from 00:00:00, `dateTo` up to 23:59:59.999, with the Europe/Prague offset
 * of that day (summer/winter time) — because the API's DateTime scalar needs
 * a time and an offset. A full ISO 8601 date-time is passed through, only
 * missing seconds are completed (withSeconds(), RFC 3339 requires them).
 */
export function dateTimeRangeFilter(
  dateFrom?: string,
  dateTo?: string,
): Record<string, string> | undefined {
  if (!dateFrom && !dateTo) return undefined;
  const filter: Record<string, string> = {};
  if (dateFrom) {
    filter.gte = DATE_ONLY_RE.test(dateFrom)
      ? `${dateFrom}T00:00:00${pragueOffset(dateFrom, "00:00:00")}`
      : withSeconds(dateFrom);
  }
  if (dateTo) {
    filter.lte = DATE_ONLY_RE.test(dateTo)
      ? `${dateTo}T23:59:59.999${pragueOffset(dateTo, "23:59:59")}`
      : withSeconds(dateTo);
  }
  return filter;
}
