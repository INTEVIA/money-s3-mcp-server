/**
 * Guarded deletes: read the record before deleting it (#16).
 *
 * Money S3 delete mutations identify the record by a key (ID, shortcut, account
 * number) and — for codebooks and documents kept per accounting year — an
 * optional `year`. Without the year Money S3 decides on its own in which year
 * it looks for the record, and IDs/shortcuts repeat or differ between years
 * (codebooks carried over to the next year). A delete cannot be undone, so the
 * guard:
 *
 *  1. resolves the target year — the given `year` or the agenda's current
 *     accounting year (the latest year from `years`, as list_years),
 *  2. reads the record by its key in that year and refuses when it does not
 *     exist, exists only in another year (naming those years), is already
 *     deleted or is ambiguous,
 *  3. when the year was NOT given explicitly, also reads every other year and
 *     refuses when the same key points to a live record there too (IDs and
 *     shortcuts are unique only within one year — e.g. a next year opened
 *     early holds carried-over codebooks and its own document ID sequence),
 *     or when another year could not be checked,
 *  4. only then sends the mutation, always with the explicit `year`,
 *  5. reports which record was deleted (key, shortcut, name / document number).
 *
 * The agenda is resolved once per call (agenda pinning, #1): every lookup goes
 * through a client pinned to it (pinnedLookupClient from update-guard.ts) and
 * the mutation + import polling run against the same agenda.
 *
 * Shared with the update guard (update-guard.ts): the pinned lookup client and
 * the agenda's accounting years / current accounting year. The record read
 * itself differs on purpose: a delete pages through the year (bounded by
 * DELETE_LOOKUP_MAX_RECORDS) because yearly codebooks cannot be filtered by ID,
 * while ensureSingleRecord() reads a single page of matches by key.
 *
 * Read-before-write idea adapted from hlebtkachenko/moneys3-mcp (MIT).
 */

import type { MoneyS3Client } from "../graphql/client.js";
import type { DeleteLookup } from "../graphql/queries/delete-lookups.js";
import { executeMutationWithCheck } from "./mutation.js";
import { CallCancelledError, throwIfCallCancelled } from "./cancellation.js";
import { toolError, type ToolResponse } from "./response.js";
import type { CollectionResponse } from "./types.js";
import {
  agendaYears,
  currentAccountingYear,
  pinnedLookupClient,
  UpdateRefusedError,
  type LookupClient,
} from "./update-guard.js";

const NOTHING_DELETED = "Nic se nesmazalo (do Money se nic neodeslalo).";

/** Page size of the lookup when the key cannot be filtered on by the API. */
export const DELETE_LOOKUP_PAGE = 50;
/** Upper bound of records scanned client-side (keys the API cannot filter on). */
export const DELETE_LOOKUP_MAX_RECORDS = 2000;

/** A refusal raised by the guard; nothing has been sent to Money S3. */
export class DeleteRefusedError extends Error {}

/** Key the delete mutation identifies the record by. */
export interface DeleteKey {
  /** Field name on the record (and in the filter, when filterable). */
  field: string;
  value: string | number;
  /** Human-readable name for messages, e.g. "ID" or "zkratka". */
  label: string;
  /**
   * Whether the API filter supports this field (`{ field: { eq } }`). Yearly
   * codebooks keyed by ID (centres, operations, ...) cannot be filtered by ID:
   * the year's records are then paged and matched client-side.
   */
  filterable: boolean;
}

export interface GuardedDeleteSpec {
  lookup: DeleteLookup;
  /** Czech entity name for messages, e.g. "Středisko", "Vydaná faktura". */
  entity: string;
  /** Primary key (sent in the mutation). */
  key: DeleteKey;
  /**
   * Further keys sent in the mutation and matched client-side (e.g. dateFrom).
   * The mutation sends the verified record's value — `fromRecord` (required, so
   * a raw DateTime / number never reaches the mutation unconverted, #36)
   * converts it to the mutation's input format (e.g. DateTime → Date); the
   * parameter value is sent only when the record carries none.
   */
  extraKeys?: Array<{
    field: string;
    value: string;
    label: string;
    match: (actual: unknown) => boolean;
    fromRecord: (actual: unknown) => string;
  }>;
  /**
   * Record kept per accounting year: `year` defaults to the agenda's current
   * accounting year and is always sent in the mutation.
   */
  yearScoped: boolean;
  /** Explicit target year from the tool params. */
  year?: number;
  mutation: string;
  mutationKey: string;
  /** Mutation variable name, e.g. "centre". */
  inputName: string;
}

function sameValue(actual: unknown, expected: unknown): boolean {
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase();
  }
  if (typeof expected === "number") return Number(actual) === expected;
  return actual === expected;
}

function quote(value: unknown): string {
  return typeof value === "string" ? `"${value}"` : String(value);
}

/**
 * Read every record matching `where` (paged, bounded). Every page is requested
 * with the lookup's deterministic `order` (#45): skip/take over an unordered
 * collection may repeat a record on two pages and skip another one, and a
 * skipped record in another year would let a delete without `year` through
 * (file header, point 3). Records repeated across pages anyway are counted
 * once (defence in depth). With `bestEffort` an over-limit collection returns
 * `undefined` instead of refusing.
 */
async function readAll(
  client: LookupClient,
  lookup: DeleteLookup,
  where: Record<string, unknown>,
  label: string,
  bestEffort = false,
): Promise<Record<string, unknown>[] | undefined> {
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let batchLength: number;
  // Advance by the records actually returned, so a server-side cap on `take`
  // cannot make the scan skip records.
  for (let skip = 0; ; skip += batchLength) {
    // A cancelled call stops paging (#47) — its result would be dropped anyway.
    throwIfCallCancelled();
    const result = await client.query<CollectionResponse>(lookup.query, {
      skip,
      take: DELETE_LOOKUP_PAGE,
      where,
      order: lookup.order,
    });
    const page = result?.[lookup.root];
    const batch = page?.items ?? [];
    batchLength = batch.length;
    // Without totalCount keep paging until an empty page (bounded below).
    const total = typeof page?.totalCount === "number" ? page.totalCount : undefined;
    const seenSoFar = total ?? skip + batch.length;
    if (seenSoFar > DELETE_LOOKUP_MAX_RECORDS) {
      if (bestEffort) return undefined;
      throw new DeleteRefusedError(
        `Nelze ověřit ${label}: k prohledání je ${total ?? `víc než ${DELETE_LOOKUP_MAX_RECORDS}`} záznamů (limit ${DELETE_LOOKUP_MAX_RECORDS}). ${NOTHING_DELETED}`,
      );
    }
    for (const item of batch) {
      const id = item?.id;
      if (id !== undefined && id !== null) {
        const identity = `${String(id)}|${String(item.year ?? "")}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
      }
      items.push(item);
    }
    if (batch.length === 0 || (total !== undefined && skip + batch.length >= total)) break;
  }
  return items;
}

/** Where else a key exists: years found, and years that could not be checked. */
interface OtherYears {
  years: number[];
  /** Live records with the key per other year (for identification in messages). */
  records: Map<number, Record<string, unknown>[]>;
  /** Years whose records could not be read or were too many to scan. */
  unchecked: number[];
  /** list_years itself failed: no other year could be checked at all. */
  yearsUnknown: boolean;
}

/**
 * Accounting years (other than `exclude`) in which a live record with the key
 * exists. Every year from list_years is read separately with the year filter,
 * so each read stays within DELETE_LOOKUP_MAX_RECORDS even for keys the API
 * cannot filter on (an unfiltered read across all years would overflow and
 * wrongly report "nowhere"). Best effort — a year that cannot be read or is
 * too large is reported in `unchecked` instead of failing the refusal.
 */
async function yearsWithKey(
  client: LookupClient,
  spec: GuardedDeleteSpec,
  exclude: number,
  knownYears?: number[],
): Promise<OtherYears> {
  let candidates: number[];
  try {
    candidates = (knownYears ?? (await agendaYears(client))).filter((y) => y !== exclude);
  } catch (error: unknown) {
    // A cancelled call must surface as cancelled, never as "years unknown" (#47).
    if (error instanceof CallCancelledError) throw error;
    return { years: [], records: new Map(), unchecked: [], yearsUnknown: true };
  }
  const records = new Map<number, Record<string, unknown>[]>();
  const unchecked: number[] = [];
  for (const y of [...new Set(candidates)].sort((p, q) => p - q)) {
    // Outside the try below, which turns a failed read into "unchecked" (#47).
    throwIfCallCancelled();
    const where: Record<string, unknown> = { year: { eq: y } };
    if (spec.key.filterable) where[spec.key.field] = { eq: spec.key.value };
    let items: Record<string, unknown>[] | undefined;
    try {
      items = await readAll(client, spec.lookup, where, "", true);
    } catch (error: unknown) {
      // readAll() pages with throwIfCallCancelled(): a cancel during the scan
      // stays a cancel, it is never turned into "unchecked" (#47).
      if (error instanceof CallCancelledError) throw error;
      items = undefined;
    }
    if (items === undefined) {
      unchecked.push(y);
      continue;
    }
    for (const item of matchKey(items, spec)) {
      const other = Number(item.year);
      if (item.isDeleted === true || !Number.isInteger(other) || other === exclude) continue;
      records.set(other, [...(records.get(other) ?? []), item]);
    }
  }
  return { years: [...records.keys()].sort((p, q) => p - q), records, unchecked, yearsUnknown: false };
}

function yearWord(count: number): string {
  return count === 1 ? "roce" : "letech";
}

function matchKey(items: Record<string, unknown>[], spec: GuardedDeleteSpec): Record<string, unknown>[] {
  return items
    .filter((item) => sameValue(item[spec.key.field], spec.key.value))
    .filter((item) => (spec.extraKeys ?? []).every((k) => k.match(item[k.field])));
}

function collectYears(items: Record<string, unknown>[], exclude: number): number[] {
  const years = new Set<number>();
  for (const item of items) {
    const y = Number(item.year);
    if (item.isDeleted !== true && Number.isInteger(y) && y !== exclude) years.add(y);
  }
  return [...years].sort((a, b) => a - b);
}

/** Fields reported back after the delete (identification of the record). */
const REPORT_FIELDS = [
  "id",
  "year",
  "shortCut",
  "shortcut",
  "account",
  "documentNumber",
  "stockTakingId",
  "stockTakingDocumentId",
  "code",
  "identificationNumber",
  "name",
  "description",
  "dateFrom",
];

function describeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of REPORT_FIELDS) {
    if (record[field] !== undefined && record[field] !== null) out[field] = record[field];
  }
  const billing = record.billingAddress as { name?: unknown } | null | undefined;
  if (billing?.name !== undefined && billing.name !== null) out.name = billing.name;
  return out;
}

function summary(record: Record<string, unknown>): string {
  const d = describeRecord(record);
  const key = d.documentNumber ?? d.shortCut ?? d.shortcut ?? d.account ?? d.code ?? d.identificationNumber;
  const name = d.name ?? d.description;
  return [key, name].filter((v) => v !== undefined && v !== "").map(String).join(" – ") || `ID ${String(d.id ?? "?")}`;
}

/**
 * Resolve the target year, read the record, verify it and return it.
 * Throws DeleteRefusedError when the delete must not be sent.
 */
export async function resolveDeleteTarget(
  client: LookupClient,
  spec: GuardedDeleteSpec,
): Promise<{ record: Record<string, unknown>; year?: number }> {
  // Years from list_years, when they had to be read for the default year (reused below).
  let knownYears: number[] | undefined;
  let year: number | undefined;
  if (spec.yearScoped) {
    if (spec.year !== undefined) {
      year = spec.year;
    } else {
      knownYears = await agendaYears(client);
      year = await currentAccountingYear(client, knownYears);
    }
  }
  const keyText = [
    `${spec.key.label} ${quote(spec.key.value)}`,
    ...(spec.extraKeys ?? []).map((k) => `${k.label} ${quote(k.value)}`),
  ].join(" / ");
  const where: Record<string, unknown> = {};
  if (spec.key.filterable) where[spec.key.field] = { eq: spec.key.value };
  if (year !== undefined) where.year = { eq: year };

  const items = (await readAll(client, spec.lookup, where, `záznam (${spec.entity}) s klíčem ${keyText}`)) ?? [];
  const matching = matchKey(items, spec);

  // Defensive: the API must honour the year filter; never trust a record from another year.
  const inYear = year === undefined ? matching : matching.filter((item) => Number(item.year) === year);
  const live = inYear.filter((item) => item.isDeleted !== true);

  if (live.length === 0) {
    if (year !== undefined && inYear.length > 0) {
      const fromPage = collectYears(matching, year);
      const others = fromPage.length > 0 ? fromPage : (await yearsWithKey(client, spec, year, knownYears)).years;
      const hint =
        others.length > 0
          ? ` Živý záznam s tímto klíčem existuje v ${yearWord(others.length)} ${others.join(", ")} – pro smazání ${
              others.length === 1 ? `zadej year: ${others[0]}` : "zadej year s jedním z těchto roků"
            }.`
          : "";
      throw new DeleteRefusedError(
        `Záznam (${spec.entity}) s klíčem ${keyText} je už v účetním roce ${year} označený jako smazaný.${hint} ${NOTHING_DELETED}`,
      );
    }
    if (year !== undefined) {
      // Name the years where the key does exist (as update_* does, #11).
      const fromPage = collectYears(matching, year);
      const { years: others, unchecked, yearsUnknown } =
        fromPage.length > 0
          ? { years: fromPage, unchecked: [], yearsUnknown: false }
          : await yearsWithKey(client, spec, year, knownYears);
      if (others.length > 0) {
        const list = others.join(", ");
        const suggestion = others.length === 1 ? `zadej year: ${others[0]}` : "zadej year s jedním z těchto roků";
        throw new DeleteRefusedError(
          `Záznam (${spec.entity}) s klíčem ${keyText} neexistuje v účetním roce ${year}, ` +
            `existuje jen v ${others.length === 1 ? "roce" : "letech"} ${list} – pro smazání ${suggestion}. ${NOTHING_DELETED}`,
        );
      }
      if (yearsUnknown) {
        throw new DeleteRefusedError(
          `Záznam (${spec.entity}) s klíčem ${keyText} neexistuje v účetním roce ${year}; ` +
            `jiné účetní roky se nepodařilo ověřit (list_years selhal). ${NOTHING_DELETED} ` +
            "Pokud záznam patří do jiného roku, zadej parametr year.",
        );
      }
      if (unchecked.length > 0) {
        throw new DeleteRefusedError(
          `Záznam (${spec.entity}) s klíčem ${keyText} neexistuje v účetním roce ${year}; ` +
            `v ${unchecked.length === 1 ? "roce" : "letech"} ${unchecked.join(", ")} se to nepodařilo ověřit ` +
            `(příliš mnoho záznamů nebo chyba čtení). ${NOTHING_DELETED} ` +
            "Pokud záznam patří do jiného roku, zadej parametr year (roky vypíše list_years).",
        );
      }
      throw new DeleteRefusedError(
        `Záznam (${spec.entity}) s klíčem ${keyText} neexistuje v účetním roce ${year} ani v jiném účetním roce. ${NOTHING_DELETED} ` +
          "Vypiš záznamy příslušným list_ nástrojem a zkontroluj klíč a pole year (roky vypíše list_years).",
      );
    }
    const already = inYear.length > 0 ? " (je už označený jako smazaný)" : "";
    throw new DeleteRefusedError(
      `Záznam (${spec.entity}) s klíčem ${keyText} neexistuje${already}. ${NOTHING_DELETED} Ověř klíč příslušným list_/get_ nástrojem.`,
    );
  }
  if (live.length > 1) {
    throw new DeleteRefusedError(
      `Klíč ${keyText} (${spec.entity}) není jednoznačný: odpovídá mu ${live.length} záznamů${year !== undefined ? ` v roce ${year}` : ""}. ${NOTHING_DELETED}`,
    );
  }
  if (spec.yearScoped && spec.year === undefined && year !== undefined) {
    // Year not given: the key must not point to a live record in another year
    // too, otherwise the agent may mean that one (see file header, point 3).
    const { records, years: others, unchecked, yearsUnknown } = await yearsWithKey(client, spec, year, knownYears);
    if (others.length > 0) {
      const list = [year, ...others]
        .sort((a, b) => a - b)
        .map((y) => {
          const recs = y === year ? live : (records.get(y) ?? []);
          return `${y} (${recs.map(summary).join("; ")})`;
        })
        .join(", ");
      throw new DeleteRefusedError(
        `${spec.entity} s klíčem ${keyText} existuje ve více účetních letech: ${list}. ` +
          `Bez parametru year nelze bezpečně určit, který záznam smazat – zadej year. ${NOTHING_DELETED}`,
      );
    }
    if (yearsUnknown || unchecked.length > 0) {
      const where = yearsUnknown
        ? "v ostatních účetních letech (list_years selhal)"
        : `v ${yearWord(unchecked.length)} ${unchecked.join(", ")} (příliš mnoho záznamů nebo chyba čtení)`;
      throw new DeleteRefusedError(
        `${spec.entity} s klíčem ${keyText} existuje v účetním roce ${year} (${summary(live[0])}), ale ${where} ` +
          `se nepodařilo ověřit, zda stejný klíč neoznačuje jiný záznam. Zadej parametr year. ${NOTHING_DELETED}`,
      );
    }
  }
  return { record: live[0], year };
}

/**
 * Read the record, refuse unsafe deletes, send the mutation with the explicit
 * year and report the identification of the deleted record.
 */
export async function executeGuardedDelete(
  client: MoneyS3Client,
  spec: GuardedDeleteSpec,
): Promise<ToolResponse> {
  // Pin the agenda: the lookups, the mutation and its import polling must all
  // hit the same agenda even if switch_agenda runs concurrently (#1).
  const agendaGuid = client.getAgendaGuid();
  if (!agendaGuid) {
    return toolError(
      `Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID. ${NOTHING_DELETED}`,
    );
  }
  let target: { record: Record<string, unknown>; year?: number };
  try {
    target = await resolveDeleteTarget(pinnedLookupClient(client, agendaGuid), spec);
  } catch (error) {
    if (error instanceof DeleteRefusedError) return toolError(error.message);
    if (error instanceof CallCancelledError) return toolError(error.message);
    // currentAccountingYear() refuses with the update guard's error class.
    if (error instanceof UpdateRefusedError) return toolError(`${error.message.replace(/ Nic se do Money neodeslalo\.$/, "")} ${NOTHING_DELETED}`);
    // A failed lookup happens before the mutation: say clearly nothing was deleted.
    const reason = error instanceof Error ? error.message : "Neznámá chyba";
    return toolError(`Nepodařilo se ověřit mazaný záznam (${spec.entity}): ${reason} ${NOTHING_DELETED}`);
  }

  // Send the verified record's own key value so that what was checked is
  // exactly what gets deleted (matching is trim/case-insensitive).
  const recordKey = target.record[spec.key.field];
  const keyValue = typeof spec.key.value === "string" && typeof recordKey === "string" ? recordKey : spec.key.value;
  const input: Record<string, unknown> = { [spec.key.field]: keyValue };
  for (const k of spec.extraKeys ?? []) {
    const actual = target.record[k.field];
    input[k.field] =
      actual === undefined || actual === null ? k.value : k.fromRecord(actual);
  }
  if (target.year !== undefined) input.year = target.year;

  const deleted = describeRecord(target.record);
  const from = target.year !== undefined ? ` z účetního roku ${target.year}` : "";
  const what = `${spec.entity}${from}: ${summary(target.record)}`;
  return executeMutationWithCheck(client, spec.mutation, { [spec.inputName]: input }, spec.mutationKey, {
    agendaGuid,
    extra: (state, stateInfo) => ({
      deleted,
      // A WARNING import may not have done everything; do not claim more than Money reported.
      message:
        state === "WARNING"
          ? `Smazáno s varováním – ${what}. Varování Money: ${stateInfo ?? "bez popisu"} – ověř výsledek příslušným list_/get_ nástrojem.`
          : state === "TIMEOUT" || state === "UNKNOWN"
            ? `Mazání je ve frontě importu, ale není ověřené – ${what}. NEPOSÍLEJ mazání znovu (ani jiného záznamu); stav ověř přes check_import_status.`
            : state === "ERROR"
              ? `Mazání se nepovedlo – ${what}. Money import odmítlo (stav ERROR).`
              : `Smazáno – ${what}`,
    }),
  });
}
