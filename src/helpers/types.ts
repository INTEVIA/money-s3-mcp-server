/**
 * Shared types, interfaces, and Zod schemas used across all tool modules.
 * Eliminates duplication of common patterns.
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// GraphQL response types
// ---------------------------------------------------------------------------

/** Response from any paginated collection query (skip/take pattern). */
export interface CollectionResponse {
  [key: string]: {
    totalCount: number;
    items: Record<string, unknown>[];
  };
}

/** Response from any mutation — all Money S3 mutations return ImportPromise. */
export interface ImportPromiseResponse {
  [key: string]: {
    guid: string;
    isSuccess: boolean;
  };
}

/** Response from the importStatus query. */
export interface ImportStatusResponse {
  /** Nullable in the schema: null for an unknown / expired (or not yet registered) GUID. */
  importStatus: {
    guid: string;
    state: string;
    stateInfo: string | null;
  } | null;
}

/** Response from the `years` query (plain array, no pagination). */
export interface YearsResponse {
  years: Array<{
    id: string;
    year: number;
    dateFrom: string;
    dateTo: string;
  }>;
}

// ---------------------------------------------------------------------------
// Shared Zod field schemas
// ---------------------------------------------------------------------------

/**
 * Reusable pagination fields — use with spread in tool schemas.
 * Max page size is configurable via MAX_PAGE_SIZE env var.
 * Note: Zod .max() uses a getter so it reflects the runtime config value.
 */
export const paginationFields = {
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("Číslo stránky (výchozí 1)"),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(20)
    .describe(`Počet záznamů na stránku (výchozí 20). Server stránku omezí na MAX_PAGE_SIZE (výchozí 50) a upozorní na to; další záznamy přes page.`),
};

/** Range of an accounting year, for parameters (yearSchema) and years read from Money (#29, #68). */
export const MIN_ACCOUNTING_YEAR = 1990;
export const MAX_ACCOUNTING_YEAR = 2100;

/**
 * Accounting year (GraphQL `Int`). Rejects fractions and implausible values
 * locally so the agent gets a clear Zod error instead of a GraphQL failure.
 * Use as `yearSchema.optional().describe(...)`.
 */
export const yearSchema = z.number().int().min(MIN_ACCOUNTING_YEAR).max(MAX_ACCOUNTING_YEAR);

/**
 * Description suffix of list_* tools of codebooks kept per accounting year (#29).
 * `sameKey` names the record key in Czech incl. the agreeing adjective
 * ("stejná zkratka", "stejné číslo účtu", #37).
 */
export function yearlyListHint(sameKey = "stejná zkratka"): string {
  return (
    ` Číselník se vede zvlášť pro každý účetní rok (${sameKey} může být v několika letech s různým ID): ` +
    "bez year vrací záznamy všech účetních let, s year jen záznamy daného roku (roky vypíše list_years)."
  );
}

/**
 * `sortBy` + `sortDirection` of a list_* tool. `fields` must exist in the
 * query's `…SortInput`; the handler passes them to `buildOrder()` together with
 * tie-breakers that make the order total (#37).
 */
export function sortFields<const T extends readonly [string, ...string[]]>(
  fields: T,
  defaultSortBy: T[number],
  defaultDirection: "ASC" | "DESC" = "ASC",
) {
  return {
    sortBy: z.enum(fields).default(defaultSortBy).describe("Pole pro řazení"),
    sortDirection: z
      .enum(["ASC", "DESC"])
      .default(defaultDirection)
      .describe(`Směr řazení (výchozí ${defaultDirection})`),
  };
}

/** `year` filter of list_* tools of yearly codebooks (#29). */
export const yearListFilterField = yearSchema
  .optional()
  .describe("Účetní rok – vrátí jen záznamy tohoto roku (bez year záznamy všech let)");

/** Record ID (GraphQL `Int`): positive whole number. */
export const idSchema = z.number().int().positive();

/**
 * Target accounting year of an update of a codebook kept once per accounting
 * year (centres, operations, job orders, accounts, ...). See #11 and
 * executeGuardedUpdate's `yearScope`. Same range as `yearSchema` (#14).
 */
export const updateYearField = yearSchema
  .optional()
  .describe(
    "Účetní rok, ve kterém se záznam upravuje (výchozí: aktuální účetní rok agendy = poslední rok z list_years). " +
      "Když záznam v tomto roce neexistuje, update se odmítne — jinak by Money založil nový záznam.",
  );

/**
 * Target accounting year of a create of a codebook kept per accounting year
 * whose input type has no `year` (centres, operations, VAT accounting, bank
 * accounts / cash boxes, job orders, #50; stock-taking documents, #69): sent as
 * `definitionXMLTransfer.year` (withCreateYear). Without it the agenda's
 * current accounting year is checked for the key and sent (#69). Same range as
 * `yearSchema`.
 */
export const createYearField = yearSchema
  .optional()
  .describe(
    "Účetní rok, do kterého se záznam založí (pošle se v definici XML přenosu; výchozí: aktuální účetní rok agendy = " +
      "poslední rok z list_years). V tomto roce se před zápisem ověří, že záznam se stejným klíčem ještě neexistuje. " +
      "get_*/list_* vrací rok záznamu v poli year.",
  );

/**
 * Target accounting year of a create of a yearly codebook whose input type has
 * a `year` of its own (account charts, account assignments, account movements):
 * sent in the record; without it the agenda's current accounting year is
 * checked for the key and sent (#69). Same range as `yearSchema`.
 */
export const createRecordYearField = yearSchema
  .optional()
  .describe(
    "Rok účetního období, do kterého se záznam založí (výchozí: aktuální účetní rok agendy = poslední rok z list_years). " +
      "V tomto roce se před zápisem ověří, že záznam se stejným klíčem ještě neexistuje.",
  );

/**
 * Target accounting year of a delete of a record kept per accounting year
 * (yearly codebooks and documents). See #16 and helpers/delete-guard.ts.
 * Same range as `yearSchema` (#14).
 */
export const deleteYearField = yearSchema
  .optional()
  .describe(
    "Účetní rok, ze kterého se záznam maže (výchozí: aktuální účetní rok agendy = poslední rok z list_years). " +
      "Záznam se před smazáním ověří; když v tomto roce neexistuje, nic se nesmaže. Rok se vždy pošle do Money. " +
      "Bez year se mazání odmítne, pokud stejný klíč existuje i v jiném účetním roce.",
  );

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------

/**
 * Strip undefined values from an object.
 * Used to build clean mutation inputs without sending undefined fields.
 */
export function cleanInput(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

