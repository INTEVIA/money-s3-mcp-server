/**
 * Safe updates: read the record before writing, refuse blank and no-op updates.
 *
 * Money S3 update mutations identify the record by a key (shortcut, document
 * number, GUID, article + warehouse, ...). When the key matches nothing, the XML
 * transfer definition may silently CREATE a new record instead — so the only
 * reliable guard is to read the record first and send nothing unless the key
 * points at exactly the record the agent means.
 *
 * Approach adapted from hlebtkachenko/moneys3-mcp (MIT), commits 03d007a,
 * 81eee9e and 310dcab (read before update, refuse blank / no-op updates,
 * match every key an update sends).
 */

import type { ZodString } from "zod";
import { kindOf, mapChildren, mapShape, minLengthOf, type RawShape, type Schema } from "./zod-tree.js";
import type { MoneyS3Client } from "../graphql/client.js";
import { LIST_YEARS } from "../graphql/queries/agenda.js";
import { LOOKUP_TAKE } from "../graphql/queries/lookups.js";
import {
  injectDefinitionTransfer,
  MUTATION_DEFINITION_DEFAULTS,
  passesDefinitionTransfer,
  requestedDefinitionShortcut,
} from "./definition-xml-transfer.js";
import { executeMutationWithCheck } from "./mutation.js";
import { CallCancelledError } from "./cancellation.js";
import { toolError, type ToolResponse } from "./response.js";
import {
  checkUnchangeableFields,
  currentUnchangeableFields,
  replacedItemFieldsWarning,
  withItemsSelection,
  withStoredFields,
} from "./unknown-keys.js";
import { addToolWarning } from "./warnings.js";
import {
  applyReplacedBlocks,
  BlockNotPreservableError,
  BlockRefusedError,
  unappliedChanges,
  compareReplacedBlocks,
  replacedBlocksSelection,
  type AppliedBlocks,
  type ReplacedBlocks,
} from "./replaced-blocks.js";
import { MAX_ACCOUNTING_YEAR, MIN_ACCOUNTING_YEAR, type CollectionResponse, type YearsResponse } from "./types.js";

/**
 * The read side of the client a lookup may use. executeGuardedUpdate() hands
 * lookups a client pinned to the agenda resolved at the start of the call, so
 * the read-before-write and the mutation always hit the same agenda even if
 * switch_agenda runs concurrently in the session.
 */
export type LookupClient = Pick<MoneyS3Client, "query">;

/** A client whose queries all go to `agendaGuid` (the caller's options are kept). */
export function pinnedLookupClient(client: MoneyS3Client, agendaGuid: string | undefined): LookupClient {
  return {
    query: (queryStr, variables, options = {}) =>
      client.query(queryStr, variables, { ...options, agendaGuid: agendaGuid ?? options.agendaGuid }),
  };
}

/** A refusal raised by the guard; nothing has been sent to Money S3. */
export class UpdateRefusedError extends Error {}

const NOTHING_SENT = "Nic se do Money neodeslalo.";

export interface RecordLookup {
  /** Lookup query from graphql/queries/lookups.ts (takes a single `$where`). */
  query: string;
  /** Collection root in the response, e.g. "issuedInvoices". */
  root: string;
  where: Record<string, unknown>;
  /** Human-readable key for messages, e.g. `číslo dokladu "FV2026001"`. */
  label: string;
  /**
   * "unique": exactly one live record must match (documents, addresses, cards).
   * "perYear": codebooks kept once per accounting year — at least one match and
   * at most one per year.
   */
  mode: "unique" | "perYear";
  /** Optional client-side condition for keys the API cannot filter on. */
  match?: (item: Record<string, unknown>) => boolean;
  /**
   * Keys the mutation identifies the record by (e.g. the GUID). `where` may OR
   * them with further match fields to detect conflicts; the record found must
   * still carry every primary key, otherwise the declared key matches nothing
   * and the update is refused. Each field must be selected by the lookup query.
   */
  primary?: KeyField[];
}

/** One identifying field of a lookup: API field name, value, label for messages. */
export interface KeyField {
  field: string;
  value: unknown;
  /** Human-readable name, e.g. "GUID" or "IČO". */
  label: string;
}

function sameKey(actual: unknown, expected: unknown): boolean {
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase();
  }
  return actual === expected;
}

function keyLabel(keys: KeyField[]): string {
  return keys.map((k) => `${k.label} ${q(k.value)}`).join(" / ");
}

/**
 * Read records by key and verify the key is unambiguous.
 * Soft-deleted records (isDeleted = true) do not count.
 * Throws UpdateRefusedError when the record is missing or the key is ambiguous.
 */
export async function ensureSingleRecord(
  client: LookupClient,
  lookup: RecordLookup,
): Promise<Record<string, unknown>[]> {
  const result = await client.query<CollectionResponse>(lookup.query, { where: lookup.where });
  const page = result[lookup.root];
  const items = page?.items ?? [];
  const totalCount = page?.totalCount ?? items.length;

  if (items.length < totalCount) {
    throw new UpdateRefusedError(
      `Klíči ${lookup.label} odpovídá ${totalCount} záznamů (víc než ${LOOKUP_TAKE}), nelze ověřit, který se má změnit. ${NOTHING_SENT}`,
    );
  }

  const live = items
    .filter((item) => item?.isDeleted !== true)
    .filter((item) => (lookup.match ? lookup.match(item) : true));

  if (live.length === 0) {
    throw new UpdateRefusedError(
      `Záznam s klíčem ${lookup.label} neexistuje (nebo je smazaný). ${NOTHING_SENT} ` +
        "Update nikdy nezakládá nový záznam — ověř klíč příslušným list_/get_ nástrojem.",
    );
  }

  if (lookup.mode === "unique" && live.length > 1) {
    const primary = lookup.primary;
    if (primary?.length && live.some((item) => primary.every((k) => sameKey(item[k.field], k.value)))) {
      throw new UpdateRefusedError(
        `Klíč ${lookup.label} není jednoznačný: záznam s klíčem ${keyLabel(primary)} existuje, ale ostatní ` +
          `zadané klíče odpovídají celkem ${live.length} záznamům (např. stejné číslo dokladu v jiném účetním roce), ` +
          `takže Money by import nemuselo spárovat se správným záznamem. ${NOTHING_SENT} ` +
          `Update posílá rok nalezeného dokladu, ale z tohoto klíče nedokáže určit, který rok je správný, ` +
          `takže doklad se stejným číslem ve více letech nelze přes API bezpečně upravit — uprav ho přímo v Money ` +
          `(nabízí-li nástroj parametr year, zadej ho).`,
      );
    }
    throw new UpdateRefusedError(
      `Klíč ${lookup.label} není jednoznačný: odpovídá mu ${live.length} záznamů. ${NOTHING_SENT} ` +
        "Klíč se může opakovat i v několika účetních letech (např. číslo dokladu). " +
        "Uprav duplicity v Money nebo použij jiný klíč, pokud ho nástroj nabízí. " +
        "Jde-li o stejné číslo dokladu ve více účetních letech: update z klíče nedokáže určit, který rok je správný, " +
        "takže takový doklad je nutné upravit přímo v Money (nabízí-li nástroj parametr year, zadej ho).",
    );
  }

  if (lookup.primary?.length) {
    const primary = lookup.primary;
    const matching = live.filter((item) => primary.every((k) => sameKey(item[k.field], k.value)));
    if (matching.length !== live.length) {
      throw new UpdateRefusedError(
        `Záznam s klíčem ${keyLabel(primary)} neexistuje (nebo je smazaný) — ostatní zadaná pole ` +
          `(${lookup.label}) ukazují na jiný záznam. ${NOTHING_SENT} ` +
          "Update nikdy nezakládá nový záznam — ověř klíč příslušným list_/get_ nástrojem.",
      );
    }
  }

  if (lookup.mode === "perYear") {
    const seen = new Set<string>();
    for (const item of live) {
      const year = String(item.year ?? "");
      if (seen.has(year)) {
        throw new UpdateRefusedError(
          `Klíč ${lookup.label} není jednoznačný: v jednom účetním roce (${year || "bez roku"}) mu odpovídá více záznamů. ${NOTHING_SENT}`,
        );
      }
      seen.add(year);
    }
  }

  return live;
}

/**
 * Dotted path of the first blank value — blank string, empty array or object
 * without a single defined field (e.g. `employmentRelationships: [{}]`, #28) —
 * in a value, if any.
 */
export function findBlank(value: unknown, path = ""): string | undefined {
  if (typeof value === "string" && value.trim() === "") return path || "(hodnota)";
  if (Array.isArray(value)) {
    if (value.length === 0) return path || "(seznam)";
    for (let i = 0; i < value.length; i++) {
      const found = findBlank(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    const defined = Object.entries(value).filter(([, v]) => v !== undefined);
    if (defined.length === 0) return path || "(objekt)";
    for (const [key, v] of defined) {
      const found = findBlank(v, path ? `${path}.${key}` : key);
      if (found) return found;
    }
  }
  return undefined;
}

/** Message of the `.min(1)` added to update string parameters (nonBlankStrings). */
export const BLANK_STRING_MESSAGE =
  "Pole je prázdné. Pole, která nechceš měnit, vynech — prázdná hodnota se neposílá (mazání hodnot update nepodporuje).";

/**
 * Add `.min(1)` to every string in an update tool's input shape (recursively —
 * optional / nullable wrappers, arrays, nested objects, unions), so the agent
 * sees in `inputSchema` (`minLength: 1`) that blank values are refused (#28).
 * Applied by defineTool() to every update_* tool. findBlank() in
 * executeGuardedUpdate() stays as the runtime safety net (whitespace-only
 * strings, empty lists, empty objects). Strings that already require at least
 * one character are left as they are; descriptions are kept.
 */
export function nonBlankStrings<Shape extends RawShape>(shape: Shape): Shape {
  return mapShape(shape, nonBlank);
}

function nonBlank(schema: Schema): Schema {
  if (kindOf(schema) === "string") {
    const min = minLengthOf(schema);
    return min !== null && min >= 1 ? schema : (schema as unknown as ZodString).min(1, BLANK_STRING_MESSAGE);
  }
  // A default value is not validated (as before #66): its string stays as it is.
  if (kindOf(schema) === "default") return schema;
  return mapChildren(schema, nonBlank);
}

export interface GuardedUpdateSpec<P extends object> {
  params: P;
  /** Parameter names that identify the record (they alone do not change anything). */
  keys: ReadonlyArray<keyof P & string>;
  /** Builds the mutation variables; called with the full params and with the keys only. */
  buildVariables: (params: P) => Record<string, unknown>;
  /** Read-before-write lookup; may run preparatory queries and throw UpdateRefusedError. */
  lookup: (client: LookupClient, params: P) => RecordLookup | Promise<RecordLookup>;
  mutation: string;
  mutationKey: string;
  /**
   * Codebooks kept once per accounting year (lookup mode "perYear"): the record
   * must exist in the target year — the given `year` or the agenda's current
   * accounting year — and that year is sent in `definitionXMLTransfer`.
   */
  yearScope?: YearScope<P>;
  /**
   * Documents kept per accounting year (invoices, cash / bank / internal
   * documents, liabilities, receivables, order, in-store and stock-taking
   * documents, #67): the update key carries no year and Money S3 would import
   * the update into the default year — where a document found only in another
   * year does not exist, so Money could add a new one. With `documentYear` the
   * mutation is sent into the year of the record the lookup found:
   * `definitionXMLTransfer: { shortCut, year }` (the caller's
   * `definitionShortcut`, else the schema default). The lookup must select `year`.
   */
  documentYear?: boolean;
  /**
   * A check of parameters the builder leaves out against the stored record
   * (e.g. an invoice exchange rate without currencyCode, #55): `select` is
   * added to the lookup's record selection, `check` gets the target record and
   * returns a Czech refusal, or undefined when the values are equal (they are
   * then left out). Runs before the no-op check, like the UnchangeableFields.
   */
  storedCheck?: StoredCheck;
  /**
   * Blocks of the document Money S3 replaces as a whole on update (#72):
   * every block the caller did not give is sent back from the record the
   * lookup read (or the update is refused when that would lose data), and
   * after the import the document is read again and the kept blocks compared.
   */
  replacedBlocks?: ReplacedBlocks;
  /**
   * Fields Money S3 pairs the imported document by (documents: the document
   * number, #74). When the caller identified the record by another key (GUID)
   * and left this field out, the value of the record found is sent — without it
   * Money cannot pair the update and the import ends with an error.
   */
  pairBy?: ReadonlyArray<string>;
  /**
   * Refusal when none of the `pairBy` fields has a value after filling them in
   * (companies without IČO and code, #74): Money would find no record to pair
   * with and the import ends with "Pro záznamy bez klíče …" or founds a copy.
   */
  pairByMissing?: string;
  /**
   * `all` (default): every `pairBy` field must keep its stored value (companies:
   * Money needs IČO and code to match). `any`: Money pairs by whichever field
   * matches (articles: catalogue / bar code / PLU, verified #24) — fields the
   * caller changes are allowed as long as at least one stored, non-empty value
   * is sent unchanged; the stored values of the fields left out are sent too.
   */
  pairByMode?: "all" | "any";
  /**
   * Fields Money requires in every import of the record, not only when they
   * change (#78, verified 2026-12-17: an update_account_chart with only `name`
   * ended "[-37612] Není zadaný druh účtu" / "[-37614] Není zadaný příznak
   * Ovlivňující daň z příjmů"). A field the caller left out is sent with the
   * stored value (non-null scalars only).
   */
  resendStored?: ReadonlyArray<string>;
}

/** See GuardedUpdateSpec.storedCheck. */
export interface StoredCheck {
  /** Fields of the record to read (GraphQL selection, e.g. "exchangeRate exchangeRateAmount"). */
  select: string;
  check: (record: Record<string, unknown> | undefined) => string | undefined;
}

/** Year handling for updates of codebooks kept once per accounting year (#11). */
export interface YearScope<P> {
  /** Explicit target year from the params, if any. */
  year: (params: P) => number | undefined;
  /**
   * Shortcut of the XML transfer definition the mutation uses by default
   * (schema default); sent unless the caller passed `definitionShortcut`.
   */
  definition: string;
}

/** All accounting years of the agenda (the `years` query, as list_years). */
export async function agendaYears(client: LookupClient): Promise<number[]> {
  const result = await client.query<YearsResponse>(LIST_YEARS);
  return (result?.years ?? [])
    .map((y) => y?.year)
    .filter((y): y is number => typeof y === "number" && Number.isInteger(y));
}

/**
 * The agenda's current accounting year: the latest year from the `years` query
 * (the same list as list_years). Throws UpdateRefusedError when it cannot be
 * determined. `knownYears` — years already read by the caller (saves a query).
 */
export async function currentAccountingYear(client: LookupClient, knownYears?: number[]): Promise<number> {
  const years = knownYears ?? (await agendaYears(client));
  if (years.length === 0) {
    throw new UpdateRefusedError(
      `Nepodařilo se zjistit aktuální účetní rok agendy (list_years nevrátil žádný rok). Zadej parametr year. ${NOTHING_SENT}`,
    );
  }
  return Math.max(...years);
}

/**
 * Year-scoped codebooks: the update key carries no year, so a key that exists
 * only in another accounting year passes the plain lookup and Money S3 may then
 * add a new record in the target year (new records = add in the standard XML
 * definition). Refuse unless a live record exists in the target year.
 */
export function ensureRecordInYear(
  live: Record<string, unknown>[],
  label: string,
  year: number,
): void {
  if (live.some((item) => Number(item.year) === year)) return;
  const others = [...new Set(live.map((item) => String(item.year ?? "?")))].sort();
  const subject = label.charAt(0).toUpperCase() + label.slice(1);
  throw new UpdateRefusedError(
    `${subject} existuje jen v roce ${others.join(", ")}; v roce ${year} by Money založil nový záznam. ${NOTHING_SENT} ` +
      "Pro úpravu záznamu v jiném roce zadej parametr year (účetní roky vypíše list_years).",
  );
}

/**
 * Validate and run an update:
 *  1. refuse blank strings and empty lists anywhere in the arguments,
 *  2. refuse an update that sends nothing besides the key (when the arguments
 *     carry fields to compare — step 4 — only after that comparison, #55),
 *  3. read the record by its key — missing or ambiguous → refuse; for
 *     year-scoped codebooks also missing in the target year → refuse (#11),
 *  4. fields copied from get_* that the update cannot write (UnchangeableField,
 *     #54) are compared with the stored record read in step 3 — equal values
 *     are left out, a different value → refuse (items paired in order, #55);
 *     the copy's own id / year / guid must be those of the record found (#61),
 *  5. only then send the mutation (never retried — see MoneyS3Client.mutate).
 * The agenda is resolved once: the lookup, the mutation and its import polling
 * all run against it (agenda pinning, #1).
 */
export async function executeGuardedUpdate<P extends object>(
  client: MoneyS3Client,
  spec: GuardedUpdateSpec<P>,
): Promise<ToolResponse> {
  const blank = findBlank(spec.params);
  if (blank) {
    return toolError(
      `Pole "${blank}" je prázdné. Pole, která nechceš měnit, vynech — prázdná hodnota se neposílá ` +
        `(mazání hodnot update nepodporuje). ${NOTHING_SENT}`,
    );
  }

  const variables = spec.buildVariables(spec.params);
  const keyOnly = {} as P;
  for (const key of spec.keys) {
    if (spec.params[key] !== undefined) keyOnly[key] = spec.params[key];
  }
  // Fields copied from get_* that the update cannot write (decision 17, #54):
  // the lookup also reads their stored values; equal → left out, different → refused.
  const unchangeable = currentUnchangeableFields();
  const compare = unchangeable && unchangeable.fields.length > 0 ? unchangeable : undefined;

  // Compare what would be sent, not the arguments: builders may drop values.
  const keyOnlyMessage =
    JSON.stringify(spec.buildVariables(keyOnly)) === JSON.stringify(variables)
      ? `Update obsahuje jen identifikaci záznamu (${spec.keys.join(", ")}). Zadej alespoň jedno pole ke změně. ${NOTHING_SENT}`
      : undefined;
  // Without fields to compare the no-op is refused before any read. With them
  // the comparison comes first (#55): a field that differs from the stored
  // record says „nejde přes update změnit" instead of the generic no-op message.
  if (keyOnlyMessage && !compare && !spec.storedCheck) return toolError(keyOnlyMessage);

  const agendaGuid = client.getAgendaGuid();
  if (!agendaGuid) {
    return toolError(
      `Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID. ${NOTHING_SENT}`,
    );
  }
  const pinned = pinnedLookupClient(client, agendaGuid);

  let requestedShortcut: string | undefined;
  try {
    requestedShortcut = requestedDefinitionShortcut(spec.mutationKey);
  } catch (error) {
    return toolError(`${error instanceof Error ? error.message : String(error)} ${NOTHING_SENT}`);
  }

  // A document update is sent with definitionXMLTransfer { shortCut, year } (#67): without a
  // requested shortcut it needs the schema default of its mutation. A mutation without one
  // is a registration error of the tool — refused before anything is read (review !64).
  const documentShortCut = spec.documentYear
    ? (requestedShortcut ?? MUTATION_DEFINITION_DEFAULTS[spec.mutationKey])
    : undefined;
  if (spec.documentYear && documentShortCut === undefined) {
    return toolError(
      `Nástroj nemá výchozí definici XML přenosu pro mutaci ${spec.mutationKey}, a nemůže tedy poslat ` +
        `změnu do účetního roku dokladu. Zadej parametr definitionShortcut. ${NOTHING_SENT}`,
    );
  }

  let toSend = variables;
  let mutation = spec.mutation;
  let applied: AppliedBlocks | undefined;
  let verifyLookup: RecordLookup | undefined;
  let verifyTarget: Record<string, unknown> | undefined;
  try {
    const found = await spec.lookup(pinned, spec.params);
    let query = compare ? withStoredFields(found.query, compare.tool, compare.fields) : found.query;
    if (spec.storedCheck) query = withItemsSelection(query, spec.storedCheck.select);
    const extraSelection = [
      ...(spec.replacedBlocks ? ["id year", replacedBlocksSelection(spec.replacedBlocks)] : []),
      ...(spec.pairBy ?? []),
      ...(spec.resendStored ?? []),
    ].join(" ");
    if (extraSelection !== "") query = withItemsSelection(query, extraSelection);
    const lookup = { ...found, query };
    verifyLookup = lookup;
    const live = await ensureSingleRecord(pinned, lookup);
    let target = live[0];
    if (spec.yearScope) {
      const year = spec.yearScope.year(spec.params) ?? (await currentAccountingYear(pinned));
      ensureRecordInYear(live, lookup.label, year);
      target = live.find((item) => Number(item.year) === year) ?? target;
      // Name the target year explicitly so Money S3 imports into the year that was checked.
      // The definition is the one the caller asked for (definitionShortcut, #3),
      // the schema default only when none was given.
      const shortCut = requestedShortcut ?? spec.yearScope.definition;
      toSend = { ...variables, definitionXMLTransfer: { shortCut, year } };
    } else if (spec.documentYear) {
      // The document's own accounting year (#67): without it Money imports into
      // the default year and may create a copy instead of changing this record.
      const year = recordYear(target, lookup.label);
      const shortCut = documentShortCut as string;
      if (!passesDefinitionTransfer(mutation, spec.mutationKey)) {
        mutation = injectDefinitionTransfer(mutation, spec.mutationKey);
      }
      toSend = { ...variables, definitionXMLTransfer: { shortCut, year } };
    }
    if (spec.storedCheck) {
      const refused = spec.storedCheck.check(target);
      if (refused !== undefined) return toolError(refused);
    }
    if (compare) {
      const check = checkUnchangeableFields(compare.tool, compare.fields, target);
      if (check.error) return toolError(check.error);
      if (keyOnlyMessage) return toolError(keyOnlyMessage);
      if (check.replacedItemFields.length > 0) addToolWarning(replacedItemFieldsWarning(compare.tool, check.replacedItemFields));
      compare.verified = true;
    }
    if (keyOnlyMessage) return toolError(keyOnlyMessage);
    if (spec.resendStored && target) {
      const inputKey = singleInputKey(toSend);
      if (inputKey !== undefined) {
        const input = { ...((toSend[inputKey] as Record<string, unknown> | undefined) ?? {}) };
        for (const field of spec.resendStored) {
          const stored = target[field];
          if (input[field] === undefined && stored !== null && stored !== undefined && typeof stored !== "object") input[field] = stored;
        }
        toSend = { ...toSend, [inputKey]: input };
      }
    }
    if (spec.pairBy || spec.replacedBlocks) {
      const inputKey = spec.replacedBlocks?.input ?? singleInputKey(toSend);
      if (inputKey !== undefined && target) {
        toSend = withPairingFields(toSend, inputKey, spec.pairBy ?? [], target, spec.pairByMissing, spec.pairByMode);
        if (spec.replacedBlocks) {
          const result = applyReplacedBlocks(spec.replacedBlocks, toSend, target);
          toSend = result.variables;
          applied = result.applied;
          verifyTarget = target;
        }
      }
    }
  } catch (error) {
    if (error instanceof BlockNotPreservableError) return toolError(notPreservableMessage(error.message));
    if (error instanceof BlockRefusedError) return toolError(`${error.message} ${NOTHING_SENT}`);
    if (error instanceof UpdateRefusedError) return toolError(error.message);
    if (error instanceof CallCancelledError) return toolError(error.message);
    const reason = error instanceof Error ? error.message : String(error);
    return toolError(`Záznam se nepodařilo před zápisem načíst (${reason}). ${NOTHING_SENT}`);
  }

  const kept = applied && Object.keys(applied.preserved).length > 0 ? applied : undefined;
  return executeMutationWithCheck(client, mutation, toSend, spec.mutationKey, {
    agendaGuid,
    extra: kept ? { preserved: preservedSummary(kept) } : undefined,
    afterImport:
      kept && spec.replacedBlocks && verifyLookup && verifyTarget
        ? () => verifyReplacedBlocks(pinned, spec.replacedBlocks as ReplacedBlocks, kept, verifyLookup as RecordLookup, verifyTarget as Record<string, unknown>)
        : undefined,
  });
}

/** The only key of the mutation variables besides definitionXMLTransfer (the record input). */
function singleInputKey(variables: Record<string, unknown>): string | undefined {
  const keys = Object.keys(variables).filter((k) => k !== "definitionXMLTransfer");
  return keys.length === 1 ? keys[0] : undefined;
}

/** Fill the fields Money pairs by from the record found, where the caller left them out (#74). */
function withPairingFields(
  variables: Record<string, unknown>,
  inputKey: string,
  fields: ReadonlyArray<string>,
  target: Record<string, unknown>,
  missing?: string,
  mode: "all" | "any" = "all",
): Record<string, unknown> {
  const input = { ...((variables[inputKey] as Record<string, unknown> | undefined) ?? {}) };
  let changed = false;
  if (mode === "any") {
    const stored = (field: string): string => (typeof target[field] === "string" ? (target[field] as string) : "");
    for (const field of fields) {
      if (input[field] === undefined && stored(field).trim() !== "") {
        input[field] = stored(field);
        changed = true;
      }
    }
    const pairs = fields.some((field) => stored(field).trim() !== "" && sameKey(stored(field), input[field]));
    if (!pairs) {
      throw new UpdateRefusedError(
        `${missing ?? `Úprava nemá žádný z klíčů ${fields.join(" / ")} se stávající hodnotou, podle kterých Money páruje záznam.`} ${NOTHING_SENT}`,
      );
    }
    return changed ? { ...variables, [inputKey]: input } : variables;
  }
  for (const field of fields) {
    // A missing key may come back as null as well as "" (review !70): both mean "none".
    // A field the read did not return at all (undefined) is left as the caller sent it.
    const raw = target[field];
    if (raw !== null && typeof raw !== "string") continue;
    const value = raw ?? "";
    if (input[field] !== undefined && !sameKey(value, input[field])) {
      // Money pairs the import by this field: a different value would miss the stored
      // record and import a copy (with every block sent back) instead (#74). Verified
      // for companies too: a new IČO or code founded a second company.
      const stored = value.trim() === "" ? "prázdné" : q(value);
      throw new UpdateRefusedError(
        `Záznam nalezený podle zadaného klíče má ${field} ${stored}, úprava posílá ${q(input[field])}. ` +
          `Money páruje úpravu podle ${field}, takže by místo změny založilo nový záznam — tuto hodnotu ` +
          `přes update změnit nejde (změň ji přímo v Money). ${NOTHING_SENT}`,
      );
    }
    if (input[field] === undefined && value.trim() !== "") {
      input[field] = value;
      changed = true;
    }
  }
  if (missing !== undefined && !fields.some((field) => typeof input[field] === "string" && (input[field] as string).trim() !== "")) {
    throw new UpdateRefusedError(`${missing} ${NOTHING_SENT}`);
  }
  return changed ? { ...variables, [inputKey]: input } : variables;
}

function notPreservableMessage(reason: string): string {
  return (
    `${reason} Money při úpravě dokladu nahrazuje položky, souhrn DPH i účetní položky celé — co update ` +
    `nepošle, smaže. Tuto část nejde poslat zpět beze ztráty, proto se úprava odmítá. ${NOTHING_SENT} ` +
    "Doklad uprav přímo v Money."
  );
}

/** `preserved` of the response: label → count of entries sent back unchanged. */
function preservedSummary(applied: AppliedBlocks): Record<string, number> {
  return Object.fromEntries(Object.entries(applied.preserved).map(([field, n]) => [applied.labels[field] ?? field, n]));
}

/** Message of a write whose kept blocks differ afterwards. */
export const REPLACED_BLOCKS_CHANGED =
  "Zápis proběhl, ale části dokladu, které server poslal zpět beze změny, se po zápisu liší od stavu před ním. " +
  "Zkontroluj doklad v Money (get_*) a oprav ho podle původního stavu níže. Zápis NEOPAKUJ.";

/** Message of a write whose kept parts are intact, but Money did not take some requested changes (#76). */
export const REQUESTED_CHANGES_UNAPPLIED =
  "POZOR: zápis proběhl a ostatní údaje dokladu zůstaly, ale Money tyto požadované změny nepřevzalo (např. partner " +
  "s IČO firmy z adresáře se bere z adresáře). Neoznamuj je jako provedené; zápis NEOPAKUJ, změnu proveď jinak " +
  "(update_company, přímo v Money).";

/** Message when the document could not be read back after the write. */
export const REPLACED_BLOCKS_UNVERIFIED =
  "Zápis proběhl, ale doklad se po zápisu nepodařilo znovu načíst, takže není ověřeno, že položky / souhrn DPH / " +
  "účetní položky zůstaly beze změny. Zkontroluj doklad přes get_*.";

/**
 * Read the document again after the import and compare the blocks sent back
 * with their state before the write (#72).
 */
async function verifyReplacedBlocks(
  client: LookupClient,
  spec: ReplacedBlocks,
  applied: AppliedBlocks,
  lookup: RecordLookup,
  before: Record<string, unknown>,
): Promise<{ error?: string; extra?: Record<string, unknown> }> {
  let after: Record<string, unknown> | undefined;
  try {
    const result = await client.query<CollectionResponse>(lookup.query, { where: lookup.where });
    after = (result[lookup.root]?.items ?? []).find(
      (item) => item?.isDeleted !== true && item?.id === before.id && Number(item?.year) === Number(before.year),
    );
  } catch {
    // Never turn a written update into an error that hides its GUID: unverified is a warning.
    after = undefined;
  }
  if (!after) {
    addToolWarning(REPLACED_BLOCKS_UNVERIFIED);
    return {};
  }
  const differences = compareReplacedBlocks(spec, applied, after);
  if (differences.length > 0) return { error: `${REPLACED_BLOCKS_CHANGED}\n- ${differences.join("\n- ")}` };
  // The kept parts are intact; did the caller's own changes of a merged block land (#76)?
  // Nothing was lost, so this is a warning with its own field, not an error.
  const unapplied = unappliedChanges(spec, applied, after);
  if (unapplied.length > 0) {
    addToolWarning(`${REQUESTED_CHANGES_UNAPPLIED}\n- ${unapplied.join("\n- ")}`);
    return { extra: { preservedVerified: true, notApplied: unapplied } };
  }
  return { extra: { preservedVerified: true } };
}

/**
 * Accounting year of a record found by a document lookup (#67); refuses when the
 * read carries none, or a value that is no accounting year (an integer outside
 * yearSchema's 1990–2100 — e.g. 0 or a negative placeholder, review !64): Money
 * would import the update into a year that does not exist.
 */
function recordYear(record: Record<string, unknown> | undefined, label: string): number {
  const raw = record?.year;
  const year = typeof raw === "number" || typeof raw === "string" ? Number(raw) : Number.NaN;
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "") || !Number.isInteger(year)) {
    throw new UpdateRefusedError(
      `U dokladu s klíčem ${label} se nepodařilo zjistit účetní rok, do kterého patří. ${NOTHING_SENT}`,
    );
  }
  if (year < MIN_ACCOUNTING_YEAR || year > MAX_ACCOUNTING_YEAR) {
    throw new UpdateRefusedError(
      `U dokladu s klíčem ${label} se nepodařilo zjistit účetní rok, do kterého patří (Money vrátilo rok ${year}, ` +
        `platný je ${MIN_ACCOUNTING_YEAR}–${MAX_ACCOUNTING_YEAR}). ${NOTHING_SENT}`,
    );
  }
  return year;
}

/**
 * Resolve a single record's numeric id (multi-step lookups, e.g. article and
 * warehouse before a warehouse stock). Throws UpdateRefusedError otherwise.
 */
export async function resolveSingleId(
  client: LookupClient,
  lookup: Omit<RecordLookup, "mode">,
): Promise<number> {
  const [item] = await ensureSingleRecord(client, { ...lookup, mode: "unique" });
  const id = item?.id;
  if (typeof id !== "number") {
    throw new UpdateRefusedError(`Záznam s klíčem ${lookup.label} nemá ID. ${NOTHING_SENT}`);
  }
  return id;
}

/** `where` matching any of the given fields that has a value (OR over keys). */
export function anyOf(pairs: Array<[string, Record<string, unknown> | undefined]>): Record<string, unknown> {
  const conditions = pairs
    .filter(([, filter]) => filter !== undefined)
    .map(([field, filter]) => ({ [field]: filter }));
  return conditions.length === 1 ? conditions[0] : { or: conditions };
}

/**
 * Lookup for updates keyed by `primary` (e.g. the GUID) that also send further
 * fields Money may pair the record by (document number, IČO, bar code, ...).
 * The lookup ORs all given fields so that a conflict (two different records)
 * is detected, and requires the found record to carry every primary key so a
 * non-existent primary key cannot slip through on another field's match.
 * Fields with an undefined value are ignored.
 */
export function keyedLookup(spec: {
  query: string;
  root: string;
  primary: KeyField[];
  others?: KeyField[];
}): RecordLookup {
  const primary = spec.primary.filter((k) => k.value !== undefined);
  const all = [...primary, ...(spec.others ?? []).filter((k) => k.value !== undefined)];
  return {
    query: spec.query,
    root: spec.root,
    where: anyOf(all.map((k): [string, Record<string, unknown>] => [k.field, { eq: k.value }])),
    label: keyLabel(all),
    mode: "unique",
    primary,
  };
}

/** Quote a value for refusal messages. */
export function q(value: unknown): string {
  return `"${String(value)}"`;
}
