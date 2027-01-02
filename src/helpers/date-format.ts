/**
 * Date parameters (#77): every string parameter whose description names the
 * format `YYYY-MM-DD` accepts only that format (optionally with a time part,
 * as get_* returns dates, e.g. `2026-01-01T00:00:00.000+01:00`). Before, a
 * "15.12.2026" reached the API and came back as the GraphQL error "Date cannot
 * parse the given literal of type StringValueNode."; now it is refused with a
 * Czech message naming the expected format, nothing is sent. Applied by
 * defineTool() to every tool, nested objects and lists included.
 */

import { checksOf, descriptionOf, kindOf, mapChildren, mapShape, type RawShape, type Schema } from "./zod-tree.js";

/** YYYY-MM-DD with a plausible month / day (the GraphQL `Date` of the write inputs takes no time). */
export const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The same, optionally followed by a time and zone — for the dateFrom / dateTo filters (cut to the day). */
export const ISO_DATE_OR_TIME_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

export const ISO_DATE_MESSAGE = "Datum musí být ve formátu YYYY-MM-DD (např. 2026-12-15), ne např. 15.12.2026.";

/** Parameters filtering a date range: a date-time is accepted there (filters.ts sends its day). */
const FILTER_KEYS = /^date(From|To)$/;

/** True for an existing calendar day (2026-02-31 is not). */
function isCalendarDay(value: string): boolean {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const DATE_DESCRIPTION_RE = /YYYY-MM-DD/;

/** The shape with every date string parameter checked for the ISO format. */
export function isoDateStrings<Shape extends RawShape>(shape: Shape): Shape {
  return mapShape(shape, (schema, key) => withDateFormat(schema, false, FILTER_KEYS.test(key)));
}

function describedAsDate(schema: Schema): boolean {
  const description = descriptionOf(schema);
  return typeof description === "string" && DATE_DESCRIPTION_RE.test(description);
}

function withDateFormat(schema: Schema, inheritedDate: boolean, allowTime = false): Schema {
  const isDate = inheritedDate || describedAsDate(schema);
  if (kindOf(schema) === "string") {
    // A string with its own format check (e.g. DATE_OR_DATE_TIME_RE in documents.ts) keeps it.
    if (!isDate || checksOf(schema).some((c) => c.check === "string_format" && c.format === "regex")) return schema;
    return (schema as unknown as import("zod").ZodString)
      .regex(allowTime ? ISO_DATE_OR_TIME_RE : ISO_DATE_RE, ISO_DATE_MESSAGE)
      .refine((value) => !ISO_DATE_OR_TIME_RE.test(value) || isCalendarDay(value), {
        message: "Takové datum neexistuje (zkontroluj den a měsíc).",
      });
  }
  // The date flag passes wrappers / pipes / unions, not into list elements or object properties.
  return mapChildren(schema, (child, role, key) =>
    role === "element"
      ? withDateFormat(child, false)
      : role === "property"
        ? withDateFormat(child, false, FILTER_KEYS.test(key ?? ""))
        : withDateFormat(child, isDate, allowTime),
  );
}
