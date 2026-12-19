/**
 * Read-before-create: a create_* whose arguments carry the matching key of
 * Money S3's XML import is refused when a record with that key already exists
 * (#64 decision 19 for document numbers, #68 stock-taking documents, #69
 * decision 21 for every other create_* with such a key).
 *
 * A get_* / list_* copy sent to create_* carries the original's key. The
 * record's own `guid` is dropped by create_* (createIdentifiers), but the
 * document number, a codebook's shortcut / account, a company's IČO or code, an
 * article's bar code / catalogue / PLU / shortcut, … are the keys the same XML
 * import pairs records by (update_* identify the record by them, the create and
 * the update share one XML definition), so Money S3 may pair the create with
 * the original (overwrite it) or found a duplicate — which one depends on the
 * XML transfer definition. A live match → refused, nothing sent; a check that
 * cannot be completed → refused as well. A cancelled call (CallCancelledError)
 * stays a cancellation (#47).
 *
 * Where the key repeats across accounting years, only the target year counts
 * (`CreateKeyYears`):
 * - `document` (create_* with `documentNumber`): the tool's `year` parameter;
 *   otherwise the accounting year of each given date (`dateOfIssue`,
 *   `dateOfAccountingEvent`, `dateOfTaxing`, `dateOfStockMovement` — every
 *   distinct year is checked, the period comes from `years`, else the calendar
 *   year); otherwise the agenda's current accounting year. The target year —
 *   `year`, else the accounting year of the first of `dateOfAccountingEvent`,
 *   `dateOfIssue`, `dateOfTaxing`, `dateOfStockMovement`, else the current
 *   year — is always handed to the send step, which writes it as
 *   `definitionXMLTransfer.year` (withCreateYear, #70, #73): without it Money
 *   writes every new document into the agenda's current year whatever its
 *   dates (verified 2026-12-15, agenda 019: FV dated 2025-12-16 landed in
 *   2026 and overwrote the 2026 document with the same number). The year is
 *   written also for a create without `documentNumber` (nothing to check);
 *   there a failure to find it leaves the create without a year;
 * - `agendaYear` (yearly codebooks, stock-taking documents): the tool's `year`
 *   parameter, otherwise the agenda's current accounting year (the latest from
 *   `years`, currentAccountingYear() shared with the update guard). The year
 *   checked is handed to the send step, which writes into it explicitly, so the
 *   record lands in the year that was checked;
 * - `notYearly` (companies, articles, parameters, VAT classifications, warehouse
 *   stocks): no year filter.
 *
 * Key values are validated before anything is read (#71), see `CreateKey.inputs`:
 * - a key value with white space at the start or the end is refused (nothing
 *   sent): the check filters with `eq` on the exact value, while update_* /
 *   delete_* pair keys trimmed (and ignoring case) — `"S1 "` would pass the
 *   check next to an existing `S1` and the import could overwrite it;
 * - an empty (or white-space) value of a required key (`required`, the default:
 *   a yearly codebook's shortcut / account, a parameter's name, a given
 *   `documentNumber`, the article / warehouse of a stock) is refused too;
 * - an empty (or white-space) value of an optional key (`required: false`)
 *   counts as not given: nothing is read for it (a get_company copy without IČO
 *   carries `identificationNumber: ""`, which must not be refused as a
 *   duplicate).
 * The `agendaYear` scope resolves the target year even when no key is left, so
 * a given `year` is never dropped.
 *
 * A key that matches more records than one page shows, or a reference that is
 * not unique in the agenda (CreateKeyRefusedError from an async `where`), is
 * refused with its own permanent message — never „Zkus to znovu.“ (a retry
 * cannot change it) and never advice to choose another key.
 *
 * create_wage is the documented exception: the API has no wage query (#23), so
 * its key (personal number + year + month) cannot be read before the write.
 */

import type { MoneyS3Client } from "../graphql/client.js";
import { LIST_YEARS } from "../graphql/queries/agenda.js";
import type { CreateNumberLookup } from "../graphql/queries/create-lookups.js";
import { CallCancelledError, throwIfCallCancelled } from "./cancellation.js";
import { errorMessage } from "./import-poller.js";
import { withCreateYear } from "./definition-xml-transfer.js";
import { executeMutationWithCheck } from "./mutation.js";
import { toolError, type ToolResponse } from "./response.js";
import type { CollectionResponse, YearsResponse } from "./types.js";
import { currentAccountingYear, UpdateRefusedError } from "./update-guard.js";

const NOTHING_SENT = "Nic se do Money neodeslalo.";
const RETRY = "Zkus to znovu.";

/** Date parameters whose accounting year is the target year when `year` is not given. */
export const CREATE_NUMBER_DATE_FIELDS = ["dateOfIssue", "dateOfAccountingEvent", "dateOfTaxing", "dateOfStockMovement"] as const;

/**
 * Order in which a date names the year a new document is written into (#73):
 * the accounting event first (it decides the accounting year), then the date
 * of issue, of taxable supply and of the stock movement.
 */
const PRIMARY_DATE_FIELDS = ["dateOfAccountingEvent", "dateOfIssue", "dateOfTaxing", "dateOfStockMovement"] as const;

/** The document a create_* writes, for the number check. */
export interface CreateNumberSpec {
  lookup: CreateNumberLookup;
  /** Czech document name for messages, e.g. "přijatá objednávka". */
  czName: string;
}

/** Arguments of the create_* call the check reads. */
export interface CreateNumberParams {
  documentNumber?: string;
  year?: number;
  dateOfIssue?: string;
  dateOfAccountingEvent?: string;
  dateOfTaxing?: string;
  dateOfStockMovement?: string;
}

/** Which accounting year(s) a create key is checked in (see the module comment). */
export type CreateKeyYears =
  | { kind: "document"; params: CreateNumberParams }
  | { kind: "agendaYear"; year: number | undefined }
  | { kind: "notYearly" };

/**
 * One key a create_* pairs with in Money S3's XML import, read before the write.
 */
export interface CreateKey {
  lookup: CreateNumberLookup;
  /**
   * Filter of the key without the year (the year filter is added per target
   * year). Async keys may resolve references first (warehouse stock: article
   * and warehouse id); `undefined` = no record with this key can exist (e.g.
   * the article is not in the agenda), nothing to check. A thrown error counts
   * as a failed check (refused).
   */
  where: () => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>;
  /**
   * Subject of the messages, capitalised, e.g. `Středisko se zkratkou "S1"`,
   * `Inventurní doklad 12 v inventuře 3`, `Doklad (přijatá objednávka) s číslem "X"`.
   */
  subject: string;
  /** What to do instead when the key exists, e.g. „Pro změnu … použij update_centre, nebo zvol jinou zkratku.“ */
  advice: string;
  /** Client-side condition for parts of the key the API cannot filter on (VAT classification: dateFrom). */
  match?: (item: Record<string, unknown>) => boolean;
  /**
   * Parameters the key is made of (parameter name → value as given), validated
   * before anything is read (#71): a string with white space at the start or
   * the end is refused; an empty / white-space string refuses a `required` key
   * and makes an optional key count as not given (nothing is read).
   */
  inputs?: Record<string, unknown>;
  /** False for an optional key (company IČO / code, article bar code …); default true. */
  required?: boolean;
  /** What to do instead of an empty value of a required key (default: give a non-empty value). */
  blankAdvice?: string;
}

/**
 * A permanent refusal raised by an async `where` (e.g. a reference that is not
 * unique in the agenda): its message is returned as is, without „Zkus to znovu.“.
 */
export class CreateKeyRefusedError extends Error {}

/** True for an empty string or a string of white space only. */
export function isBlankKeyValue(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

/** The value of an optional key when it was given, undefined for undefined / an empty or white-space string. */
export function givenKeyValue<T extends string | number>(value: T | undefined): T | undefined {
  return value === undefined || isBlankKeyValue(value) ? undefined : value;
}

type AgendaYear = YearsResponse["years"][number];

/** `YYYY-MM-DD` of a date or date-time string, undefined when it has none. */
function dayOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  return match ? match[0] : undefined;
}

/**
 * The accounting year a day belongs to: the agenda year whose period
 * (dateFrom–dateTo) contains it, otherwise its calendar year (an agenda whose
 * years carry no usable period, or a day outside every period).
 */
function accountingYearOf(day: string, years: readonly AgendaYear[]): number {
  for (const y of years) {
    const from = dayOf(y?.dateFrom);
    const to = dayOf(y?.dateTo);
    if (typeof y?.year === "number" && from !== undefined && to !== undefined && from <= day && day <= to) return y.year;
  }
  return Number(day.slice(0, 4));
}

async function readYears(client: MoneyS3Client): Promise<AgendaYear[]> {
  const result = await client.query<YearsResponse>(LIST_YEARS);
  return (result?.years ?? []).filter((y): y is AgendaYear => y !== null && y !== undefined);
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** A refusal raised while finding the target years (nothing sent). */
class CreateCheckRefusal extends Error {}

/**
 * Years a document create (`document` kind) is checked in, and the `target`
 * year it is written into (#70, #73; see the module comment).
 */
async function documentYears(
  client: MoneyS3Client,
  params: CreateNumberParams,
  subject: string,
): Promise<{ years: number[]; target: number }> {
  if (params.year !== undefined) return { years: [params.year], target: params.year };
  const days = CREATE_NUMBER_DATE_FIELDS.map((field) => dayOf(params[field])).filter((d): d is string => d !== undefined);
  // The year the document belongs to: that of its accounting event, else of the first other date given (#73).
  const primary = PRIMARY_DATE_FIELDS.map((field) => dayOf(params[field])).find((d): d is string => d !== undefined);
  let years: AgendaYear[];
  try {
    years = await readYears(client);
  } catch (error: unknown) {
    if (error instanceof CallCancelledError) throw error;
    // The calendar year of the dates is a sound fallback; without dates nothing is left.
    if (primary !== undefined) {
      return { years: [...new Set(days.map((d) => Number(d.slice(0, 4))))], target: Number(primary.slice(0, 4)) };
    }
    throw new CreateCheckRefusal(
      `Nepodařilo se zjistit aktuální účetní rok agendy, a tedy ověřit, zda ${lowerFirst(subject)} ` +
        `už neexistuje (${errorMessage(error)}). ${NOTHING_SENT} Zkus to znovu, nebo zadej datum dokladu.`,
    );
  }
  if (primary !== undefined) {
    return { years: [...new Set(days.map((d) => accountingYearOf(d, years)))], target: accountingYearOf(primary, years) };
  }
  const known = years.map((y) => y.year).filter((y): y is number => typeof y === "number" && Number.isInteger(y));
  try {
    const current = await currentAccountingYear(client, known);
    return { years: [current], target: current };
  } catch (error: unknown) {
    if (!(error instanceof UpdateRefusedError)) throw error;
    throw new CreateCheckRefusal(
      `Nepodařilo se zjistit aktuální účetní rok agendy (list_years nevrátil žádný rok), a tedy ověřit, zda ` +
        `${lowerFirst(subject)} už neexistuje. ${NOTHING_SENT} Zadej datum dokladu, nebo číslo vynech.`,
    );
  }
}

/** Target year of a yearly record (`agendaYear` kind): the given year, else the agenda's current one. */
async function agendaYear(client: MoneyS3Client, year: number | undefined, subject: string): Promise<number> {
  if (year !== undefined) return year;
  try {
    return await currentAccountingYear(client);
  } catch (error: unknown) {
    if (error instanceof CallCancelledError) throw error;
    if (error instanceof UpdateRefusedError) {
      throw new CreateCheckRefusal(
        `Nepodařilo se zjistit aktuální účetní rok agendy (list_years nevrátil žádný rok), a tedy ověřit, zda ` +
          `${lowerFirst(subject)} už neexistuje. ${NOTHING_SENT} Zadej parametr year.`,
      );
    }
    throw new CreateCheckRefusal(
      `Nepodařilo se zjistit aktuální účetní rok agendy, a tedy ověřit, zda ${lowerFirst(subject)} ` +
        `už neexistuje (${errorMessage(error)}). ${NOTHING_SENT} ${RETRY}`,
    );
  }
}

/**
 * The result of a key check: a refusal, or the year the create must write into
 * (agendaYear and document kinds, #70, #73).
 */
type KeyCheckResult = { refusal: string } | { refusal?: undefined; year?: number };

/**
 * Check that every key is free in every target year. Returns the refusal
 * (nothing sent), or the year to write into (agendaYear kind; document kind
 * when the year was defaulted) when the create may be sent. Throws CallCancelledError for a cancelled call.
 */
async function checkCreateKeys(client: MoneyS3Client, givenKeys: readonly CreateKey[], scope: CreateKeyYears): Promise<KeyCheckResult> {
  const keys: CreateKey[] = [];
  for (const key of givenKeys) {
    const checked = validateKeyInputs(key);
    if (checked.refusal !== undefined) return { refusal: checked.refusal };
    if (checked.given) keys.push(key);
  }
  // Nothing to read, but a yearly create still names its year (#71): a given `year` is never dropped.
  if (keys.length === 0 && scope.kind === "notYearly") return {};
  if (keys.length === 0 && scope.kind === "document") {
    // No number to check, but the document must still land in the year of its dates (#73):
    // without definitionXMLTransfer.year Money writes into the agenda's current year.
    // A year that cannot be found leaves the create as before (Money's own choice).
    try {
      return { year: (await documentYears(client, scope.params, "Doklad")).target };
    } catch (error: unknown) {
      if (error instanceof CallCancelledError) throw error;
      return {};
    }
  }
  throwIfCallCancelled();
  const subject = keys[0]?.subject ?? "Záznam";
  let years: Array<number | undefined>;
  let target: number | undefined;
  try {
    if (scope.kind === "document") {
      const found = await documentYears(client, scope.params, subject);
      years = found.years;
      target = found.target;
    } else if (scope.kind === "agendaYear") {
      target = await agendaYear(client, scope.year, subject);
      years = [target];
    } else years = [undefined];
  } catch (error: unknown) {
    if (error instanceof CreateCheckRefusal) return { refusal: error.message };
    throw error;
  }

  for (const key of keys) {
    for (const year of years) {
      throwIfCallCancelled();
      const inYear = year !== undefined ? ` v roce ${year}` : "";
      const unverified = (reason: string): string =>
        `Nepodařilo se ověřit, zda ${lowerFirst(key.subject)}${inYear} už neexistuje (${reason}). ${NOTHING_SENT}`;
      let page: CollectionResponse[string] | undefined;
      try {
        const where = await key.where();
        if (where === undefined) continue;
        const filter = year !== undefined ? { ...where, year: { eq: year } } : where;
        const result = await client.query<CollectionResponse>(key.lookup.query, { where: filter });
        page = result?.[key.lookup.root];
      } catch (error: unknown) {
        if (error instanceof CallCancelledError) throw error;
        if (error instanceof CreateKeyRefusedError) return { refusal: error.message };
        // A failed read says nothing about the key: retry, never "choose another key".
        return { refusal: `${unverified(errorMessage(error))} ${RETRY}` };
      }
      throwIfCallCancelled();
      const items = page?.items ?? [];
      const totalCount = page?.totalCount ?? items.length;
      const live = items.filter((item) => item && item.isDeleted !== true && (key.match === undefined || key.match(item)));
      if (live.length > 0) {
        const ids = live.map((item) => item.id).filter((id) => id !== undefined && id !== null);
        return {
          refusal:
            `${key.subject}${inYear} už existuje${ids.length > 0 ? ` (id ${ids.join(", ")})` : ""} — nic se do Money neodeslalo. ` +
            key.advice,
        };
      }
      if (items.length < totalCount) {
        // More matches than one page: the key is not unique — a retry or another key would not help.
        return { refusal: `${key.subject}${inYear}: klíč není jednoznačný (nalezeno ${totalCount}) — nic se neodeslalo.` };
      }
    }
  }
  return { year: target };
}

/**
 * Validate the parameters of a key (#71, see `CreateKey.inputs`): a refusal,
 * or whether the key was given (an optional key with a blank value was not).
 */
function validateKeyInputs(key: CreateKey): { refusal?: string; given: boolean } {
  let given = true;
  for (const [name, value] of Object.entries(key.inputs ?? {})) {
    if (typeof value !== "string") continue;
    if (isBlankKeyValue(value)) {
      if (key.required === false) {
        given = false;
        continue;
      }
      return {
        refusal: `Parametr ${name} je prázdný — nic se do Money neodeslalo. ${key.blankAdvice ?? `Zadej ${name} s neprázdnou hodnotou.`}`,
        given: false,
      };
    }
    if (value !== value.trim()) {
      return {
        refusal:
          `Parametr ${name} (${q(value)}) má na začátku nebo na konci mezeru — nic se do Money neodeslalo. ` +
          `Zadej ho bez okrajových mezer (${q(value.trim())}): kontrola, zda záznam už neexistuje, porovnává přesnou hodnotu, ` +
          "kdežto update_*/delete_* párují klíče bez okrajových mezer — existující záznam by se tak mohl přepsat nebo zdvojit.",
        given: false,
      };
    }
  }
  return { given };
}

/** Run the key check; a conflict (or a cancellation) is refused and nothing is sent, otherwise `send(year)`. */
async function executeCheckedCreate(
  client: MoneyS3Client,
  keys: readonly CreateKey[],
  scope: CreateKeyYears,
  send: (year: number | undefined) => Promise<ToolResponse>,
): Promise<ToolResponse> {
  let result: KeyCheckResult;
  try {
    result = await checkCreateKeys(client, keys, scope);
  } catch (error: unknown) {
    if (error instanceof CallCancelledError) return toolError(error.message);
    throw error;
  }
  if (result.refusal !== undefined) return toolError(result.refusal);
  const response = await send(result.year);
  if (keys.length === 0 || !response.isError || !/"state": "ERROR"/.test(response.content[0]?.text ?? "")) return response;
  // Money ended the import with ERROR, yet a codebook record can be written anyway —
  // incomplete (#78, verified 2026-12-17: create_account_chart without `type` ended
  // "[-37612] Není zadaný druh účtu" and the account existed, its `type` unreadable;
  // create_account_assignment_acc "[-37632] Zadán neplatný účet MD" the same). Say so.
  const written = await writtenDespiteError(client, keys, result.year);
  if (written.length === 0) return response;
  const note =
    `POZOR: Money S3 import označilo jako chybný, ale záznam PŘESTO ZALOŽILO (neúplný): ${written.join("; ")}. ` +
    "Create NEOPAKUJ (skončil by jako duplicita). Záznam doplň přes update_* (chybějící údaje z hlášky Money), " +
    "nebo ho smaž přes delete_*; uživatele na to upozorni.";
  return { ...response, content: [{ type: "text", text: `${note}\n\n${response.content[0].text}` }, ...response.content.slice(1)] };
}

/** The keys of a failed create that Money stored anyway (`subject (id …)`); a failed read gives nothing. */
async function writtenDespiteError(client: MoneyS3Client, keys: readonly CreateKey[], year: number | undefined): Promise<string[]> {
  const out: string[] = [];
  for (const key of keys) {
    try {
      if (!validateKeyInputs(key).given) continue;
      const where = await key.where();
      if (where === undefined) continue;
      const filter = year !== undefined ? { ...where, year: { eq: year } } : where;
      const result = await client.query<CollectionResponse>(key.lookup.query, { where: filter });
      const live = (result?.[key.lookup.root]?.items ?? []).filter(
        (item) => item && item.isDeleted !== true && (key.match === undefined || key.match(item)),
      );
      if (live.length === 0) continue;
      const ids = live.map((item) => item.id).filter((id) => id !== undefined && id !== null);
      out.push(`${key.subject}${year !== undefined ? ` v roce ${year}` : ""}${ids.length > 0 ? ` (id ${ids.join(", ")})` : ""}`);
    } catch {
      // The write was already answered: a failed (or cancelled) read only leaves the note out.
    }
  }
  return out;
}

function q(value: unknown): string {
  return `"${String(value)}"`;
}

/** The document-number key of a document create_* (undefined without `documentNumber`). */
function documentNumberKey(spec: CreateNumberSpec, params: CreateNumberParams): CreateKey | undefined {
  const number = params.documentNumber;
  if (number === undefined) return undefined;
  return {
    lookup: spec.lookup,
    // A given number must not be blank (#71): the record would be sent with an empty number.
    inputs: { documentNumber: number },
    blankAdvice: "Číslo vynech (Money přidělí nové z číselné řady), nebo zadej neprázdné.",
    where: () => ({ documentNumber: { eq: number } }),
    subject: `Doklad (${spec.czName}) s číslem ${q(number)}`,
    advice:
      "Číslo vynech (Money přidělí nové z číselné řady), nebo zadej jiné, které v tom roce ještě není. " +
      "Kopie z get_* by mohla přepsat originál nebo založit duplicitu; existující doklad mění update_*.",
  };
}

/**
 * Check that `params.documentNumber` is free in the target year(s). Returns the
 * refusal (nothing sent) or undefined when the create may be sent. Without
 * `documentNumber` nothing is read — Money assigns the number from the series.
 */
export async function documentNumberConflict(
  client: MoneyS3Client,
  spec: CreateNumberSpec,
  params: CreateNumberParams,
): Promise<string | undefined> {
  const key = documentNumberKey(spec, params);
  if (key === undefined) return undefined;
  return (await checkCreateKeys(client, [key], { kind: "document", params })).refusal;
}

/**
 * executeMutationWithCheck() for a document create_*: the document number is
 * checked first (documentNumberConflict()), a conflict is refused and nothing
 * is sent. The create always names its target year in `definitionXMLTransfer`
 * (withCreateYear, #70, #73) — the year checked is the year written. Every create_* of a document with a `documentNumber` parameter must
 * use this (test/create-document-number.test.mjs).
 */
export async function executeDocumentCreate(
  client: MoneyS3Client,
  spec: CreateNumberSpec,
  params: CreateNumberParams,
  mutation: string,
  variables: Record<string, unknown>,
  mutationKey: string,
): Promise<ToolResponse> {
  const key = documentNumberKey(spec, params);
  return executeCheckedCreate(client, key ? [key] : [], { kind: "document", params }, (year) => {
    const request = withCreateYear(mutation, variables, mutationKey, year);
    return executeMutationWithCheck(client, request.mutation, request.variables, mutationKey);
  });
}

/**
 * A create_* of a record with a matching key other than a document number
 * (#68, #69 decision 21): every key in `keys` is read first in the target year
 * (`scope`); a live match is refused with the key's subject and advice,
 * nothing is sent. `send` receives the year that was checked (`agendaYear`
 * scope; undefined otherwise) and must write the record into it. Keys whose
 * value was not given are left out by the caller. Every create_* is covered by
 * test/create-key-check.test.mjs (a check, or a reasoned exception).
 */
export async function executeKeyedCreate(
  client: MoneyS3Client,
  keys: readonly CreateKey[],
  scope: Exclude<CreateKeyYears, { kind: "document" }>,
  send: (year: number | undefined) => Promise<ToolResponse>,
): Promise<ToolResponse> {
  return executeCheckedCreate(client, keys, scope, send);
}

/**
 * Advice of a key that exists: change the existing record with `updateTool`,
 * or choose another key (`otherKey`, e.g. „jinou zkratku“). A copy from
 * get_* / list_* could overwrite the original.
 */
export function createKeyAdvice(updateTool: string, otherKey: string): string {
  return (
    `Pro změnu existujícího záznamu použij ${updateTool}, nebo zvol ${otherKey}. ` +
    "Kopie z get_*/list_* by mohla přepsat originál nebo založit duplicitu."
  );
}

/**
 * A key whose value is matched with `eq` on one field, e.g. a codebook's
 * shortcut (`field` = filter field = the tool parameter, `subject` = message
 * subject). Required by default; an optional key passes `{ required: false }`.
 */
export function eqKey(
  lookup: CreateNumberLookup,
  field: string,
  value: string | number,
  subject: string,
  advice: string,
  options: { required?: boolean } = {},
): CreateKey {
  return { lookup, where: () => ({ [field]: { eq: value } }), subject, advice, inputs: { [field]: value }, required: options.required ?? true };
}

/** Sentence appended to the description of a create_* with a key check (#69). */
export function createKeyNote(what: string, updateTool: string): string {
  return (
    ` Před zápisem se ověří, že ${what} ještě neexistuje – jinak se zápis odmítne a nic se neodešle ` +
    `(kopie z get_*/list_* by mohla přepsat originál); existující záznam mění ${updateTool}.`
  );
}
