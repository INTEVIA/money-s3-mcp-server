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

import type { MoneyS3Client } from "../graphql/client.js";
import { LOOKUP_TAKE } from "../graphql/queries/lookups.js";
import { executeMutationWithCheck } from "./mutation.js";
import { toolError, type ToolResponse } from "./response.js";
import type { CollectionResponse, YearsResponse } from "./types.js";
import { LIST_YEARS } from "../graphql/queries/agenda.js";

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
          `takže Money by import nemuselo spárovat se správným záznamem. ${NOTHING_SENT}`,
      );
    }
    throw new UpdateRefusedError(
      `Klíč ${lookup.label} není jednoznačný: odpovídá mu ${live.length} záznamů. ${NOTHING_SENT} ` +
        "Klíč se může opakovat i v několika účetních letech (např. číslo dokladu). " +
        "Uprav duplicity v Money nebo použij jiný klíč, pokud ho nástroj nabízí.",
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

/** Dotted path of the first blank string or empty array in a value, if any. */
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
    for (const [key, v] of Object.entries(value)) {
      const found = findBlank(v, path ? `${path}.${key}` : key);
      if (found) return found;
    }
  }
  return undefined;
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
}

/** Year handling for updates of codebooks kept once per accounting year (#11). */
export interface YearScope<P> {
  /** Explicit target year from the params, if any. */
  year: (params: P) => number | undefined;
  /** Shortcut of the XML transfer definition the mutation uses by default (schema default). */
  definition: string;
}

/**
 * The agenda's current accounting year: the latest year from the `years` query
 * (the same list as list_years). Throws UpdateRefusedError when it cannot be
 * determined.
 */
export async function currentAccountingYear(client: LookupClient): Promise<number> {
  const result = await client.query<YearsResponse>(LIST_YEARS);
  const years = (result?.years ?? [])
    .map((y) => y?.year)
    .filter((y): y is number => typeof y === "number" && Number.isInteger(y));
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
 *  2. refuse an update that sends nothing besides the key,
 *  3. read the record by its key — missing or ambiguous → refuse; for
 *     year-scoped codebooks also missing in the target year → refuse (#11),
 *  4. only then send the mutation (never retried — see MoneyS3Client.mutate).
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
  // Compare what would be sent, not the arguments: builders may drop values.
  if (JSON.stringify(spec.buildVariables(keyOnly)) === JSON.stringify(variables)) {
    return toolError(
      `Update obsahuje jen identifikaci záznamu (${spec.keys.join(", ")}). Zadej alespoň jedno pole ke změně. ${NOTHING_SENT}`,
    );
  }

  const agendaGuid = client.getAgendaGuid();
  if (!agendaGuid) {
    return toolError(
      `Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID. ${NOTHING_SENT}`,
    );
  }
  const pinned = pinnedLookupClient(client, agendaGuid);

  let toSend = variables;
  try {
    const lookup = await spec.lookup(pinned, spec.params);
    const live = await ensureSingleRecord(pinned, lookup);
    if (spec.yearScope) {
      const year = spec.yearScope.year(spec.params) ?? (await currentAccountingYear(pinned));
      ensureRecordInYear(live, lookup.label, year);
      // Name the target year explicitly so Money S3 imports into the year that was checked.
      toSend = { ...variables, definitionXMLTransfer: { shortCut: spec.yearScope.definition, year } };
    }
  } catch (error) {
    if (error instanceof UpdateRefusedError) return toolError(error.message);
    const reason = error instanceof Error ? error.message : String(error);
    return toolError(`Záznam se nepodařilo před zápisem načíst (${reason}). ${NOTHING_SENT}`);
  }

  return executeMutationWithCheck(client, spec.mutation, toSend, spec.mutationKey, { agendaGuid });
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
