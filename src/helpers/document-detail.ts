/**
 * Detail (get_*) of documents whose update replaces the items as a whole (#20):
 * order documents (orders, offers, inquiries), in-store documents (slips,
 * delivery notes, transfer notes) and stock-taking documents.
 *
 * The agent must be able to read the current items before it sends a complete
 * item list to update_*; otherwise it would have to invent them. The tools look
 * the document up by ID or document number (the key update_* uses), refuse a key
 * that is missing or ambiguous (repeated across accounting years) and return the
 * header with all items. Over the output limit (#27) the items are cut with an
 * `outputTruncated` notice that forbids using them for an update.
 */

import { addToolWarning } from "./warnings.js";
import { Kind, parse, print, visit, type FieldNode, type OperationDefinitionNode, type SelectionSetNode } from "graphql";
import { z } from "zod";
import type { MoneyS3Client } from "../graphql/client.js";
import { toolError, toolSuccess, type ToolResponse } from "./response.js";
import { idSchema, yearSchema, type CollectionResponse } from "./types.js";
import { CALL_CANCELLED_READ_MESSAGE, CallCancelledError, throwIfCallCancelled } from "./cancellation.js";

/** Records read per lookup: 2 is enough to tell "unique" from "ambiguous". */
const DETAIL_TAKE = 2;

/** Notice sentence when the items of a document detail had to be cut (#27). */
export const DETAIL_ITEMS_TRUNCATED_HINT =
  "Položky dokladu jsou NEÚPLNÉ – nepoužívej je jako kompletní seznam pro update_* (vynechané položky by se ztratily). " +
  "Úpravu položek takového dokladu proveď v Money S3, nebo nech správce zvýšit MCP_MAX_OUTPUT_CHARS.";

/** Key parameters of order and in-store document detail tools. */
export const documentDetailKeyFields = {
  id: idSchema.optional().describe("ID dokladu (z list_*). Zadej id, nebo documentNumber."),
  documentNumber: z
    .string()
    .optional()
    .describe("Číslo dokladu (přesná shoda) – stejný identifikátor, jaký používá update_*. Zadej id, nebo documentNumber."),
  year: yearSchema
    .optional()
    .describe("Účetní rok (nepovinné) – zúží hledání, když se ID nebo číslo dokladu opakuje v různých letech"),
};

export interface DocumentDetailKeyParams {
  id?: number;
  documentNumber?: string;
  year?: number;
}

/** Description suffix of document get_* tools (items, limit, link to update). */
export function documentDetailDescription(updateTool?: string): string {
  return (
    "Vrátí hlavičku i všechny položky. Dohledá doklad podle id nebo čísla dokladu (documentNumber); " +
    "neexistující nebo nejednoznačný doklad (stejné číslo v různých letech) odmítne – pak zadej year nebo id." +
    (updateTool
      ? ` Před ${updateTool} s položkami načti doklad tímto nástrojem a pošli všechny položky (i nezměněné) s jejich údaji; ` +
        "vnořené odkazy převeď na parametry update: warehouse.code → warehouseCode, article.guid → articleGuid, " +
        "centre/jobOrder/operation.shortCut → centreShortCut/jobOrderShortCut/operationShortCut."
      : "") +
    " Když odpověď obsahuje outputTruncated, položky jsou neúplné."
  );
}

/** Where filter of a document detail lookup, or a Czech validation error. */
export function documentDetailWhere(
  params: DocumentDetailKeyParams,
): { where: Record<string, unknown>; label: string } | { error: string } {
  const documentNumber = params.documentNumber?.trim();
  if (params.documentNumber !== undefined && !documentNumber) {
    return { error: "Parametr documentNumber je prázdný. Zadej číslo dokladu, nebo parametr vynech a zadej id." };
  }
  if (params.id === undefined && documentNumber === undefined) {
    return { error: "Zadej id dokladu, nebo číslo dokladu (documentNumber)." };
  }
  const where: Record<string, unknown> = {};
  const label: string[] = [];
  if (params.id !== undefined) {
    where.id = { eq: params.id };
    label.push(`ID ${params.id}`);
  }
  if (documentNumber !== undefined) {
    where.documentNumber = { eq: documentNumber };
    label.push(`číslo dokladu „${documentNumber}“`);
  }
  if (params.year !== undefined) {
    where.year = { eq: params.year };
    label.push(`rok ${params.year}`);
  }
  return { where, label: label.join(", ") };
}

export interface DocumentDetailConfig {
  query: string;
  /** Collection root of the query, e.g. "receivedOrders". */
  root: string;
  where: Record<string, unknown>;
  /** Human-readable key for messages, e.g. `číslo dokladu „OP001“`. */
  label: string;
  /** Czech document name for messages, e.g. "přijatá objednávka". */
  czName: string;
  /**
   * Does the tool take the document `id`? (default true). Without it the
   * ambiguity refusal advises only `year` — advising an `id` the tool silently
   * drops would loop the agent (get_stock_taking_document, #61).
   */
  acceptsId?: boolean;
}

/** Fields shown for each candidate of an ambiguous key. */
export function candidate(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["id", "year", "shortCut", "name", "documentNumber", "stockTakingId", "stockTakingDocumentId", "dateOfIssue"]) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  return out;
}

/** Records read when a key with `year` misses, to name the years it exists in (#58). */
const OTHER_YEARS_TAKE = 10;

export interface SingleRecordConfig {
  query: string;
  /** Collection root of the query, e.g. "jobOrders". */
  root: string;
  /** The key filter, incl. `year` when given. */
  where: Record<string, unknown>;
  /**
   * The `year` of the filter, when given: a key that misses in that year is
   * looked up in every year, and the refusal names the years it exists in.
   */
  year?: number;
  /** Czech message when nothing matches, e.g. "Zakázka se zkratkou „Z1“ nebyla nalezena". */
  notFound: string;
  /** Czech refusal of an ambiguous key (several matching records). */
  ambiguous: (totalCount: number, items: readonly Record<string, unknown>[]) => string;
  /** `outputTruncated` notice when the record's lists had to be cut (#27). */
  truncationHint?: string;
  /** Applied to the found record before it is returned (e.g. personal data, #22). */
  transform?: (record: Record<string, unknown>) => Record<string, unknown>;
}

/**
 * The common core of every get_* that looks one record up by a key (#56,
 * #58): read `DETAIL_TAKE` records with `totalCount`, refuse a missing or an
 * ambiguous key — never `take: 1` + `items[0]`, which would return (and let
 * update_* modify) an arbitrary match, e.g. a document or a yearly codebook
 * entry of another year. With `year` and no match the key is read once more
 * without the year, so the refusal can say that it exists in another year.
 */
export async function fetchSingleRecord(client: MoneyS3Client, cfg: SingleRecordConfig): Promise<ToolResponse> {
  const result = await client.query<CollectionResponse>(cfg.query, { take: DETAIL_TAKE, where: cfg.where });
  const collection = result[cfg.root];
  const items = collection?.items ?? [];
  const totalCount = Math.max(collection?.totalCount ?? items.length, items.length);

  if (items.length === 0) {
    return toolError(sentence(cfg.notFound) + (await otherYearsHint(client, cfg)));
  }
  if (totalCount > 1) {
    return toolError(cfg.ambiguous(totalCount, items));
  }
  const record = cfg.transform ? cfg.transform(items[0]) : items[0];
  // Money keeps a deleted document (#78): say so, the record alone reads like a live one.
  if (record.isDeleted === true) {
    addToolWarning("Záznam je SMAZANÝ (isDeleted: true) — Money S3 ho eviduje dál, ale v účetnictví už neplatí. Nepracuj s ním jako s platným dokladem.");
  }
  return toolSuccess(record, cfg.truncationHint ? { truncationHint: cfg.truncationHint } : undefined);
}

/** `text` ending with a full stop, so an appended hint starts a new sentence (#60). */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Sentence appended to „nebyl nalezen" when the other years could not be read (#59). */
export const OTHER_YEARS_UNCHECKED_HINT =
  " Ostatní účetní roky se nepodařilo ověřit (dotaz bez year selhal) – zkus year vynechat, nebo zadat jiný.";

/** „ – existuje ale v roce 2025 …" when a key given with `year` exists in other years; "" otherwise. */
async function otherYearsHint(client: MoneyS3Client, cfg: SingleRecordConfig): Promise<string> {
  if (cfg.year === undefined) return "";
  const where = { ...cfg.where };
  delete where.year;
  // Outside the try below: a cancelled call stays cancelled, never "unchecked"
  // (#47, #59); a read says nothing about a write (#60)
  throwIfCallCancelled(CALL_CANCELLED_READ_MESSAGE);
  let collection: CollectionResponse[string] | undefined;
  try {
    // Only id + year + totalCount — the hint needs no header or items (#59)
    const result = await client.query<CollectionResponse>(otherYearsQuery(cfg.query, cfg.root), {
      take: OTHER_YEARS_TAKE,
      where,
    });
    collection = result[cfg.root];
  } catch (error: unknown) {
    // The record was not found either way: a failed hint query must not
    // replace that answer with its own error (#59)
    if (error instanceof CallCancelledError) throw error;
    return OTHER_YEARS_UNCHECKED_HINT;
  }
  const items = collection?.items ?? [];
  const years = [...new Set(items.map((item) => item.year).filter((y) => typeof y === "number" && y !== cfg.year))]
    .sort((a, b) => Number(a) - Number(b));
  if (years.length === 0) return "";
  const more = (collection?.totalCount ?? items.length) > items.length ? " a případně dalších" : "";
  return (
    ` V roce ${cfg.year} neexistuje, existuje ale v ${years.length === 1 ? "roce" : "letech"} ${years.join(", ")}${more}` +
    ` – zadej správný year (${years.join(" nebo ")}), nebo year vynech.`
  );
}

/**
 * Derived queries by root + detail query. Unbounded on purpose: the keys are
 * only the static detail queries of src/graphql/queries (one per get_* with
 * `year`), never anything built from call arguments — a new key per call
 * would make this a leak (#60).
 */
const otherYearsQueries = new Map<string, string>();

/** Selection set of plain fields, e.g. `{ id year }`. */
function plainSelection(fields: readonly (string | FieldNode)[]): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: fields.map((f) => (typeof f === "string" ? { kind: Kind.FIELD, name: { kind: Kind.NAME, value: f } } : f)),
  };
}

/**
 * The detail query of `root` reduced to `totalCount items { id year }` (#59):
 * same root field, arguments and variable types, only the variables the root
 * field still uses, no fragments. Derived from the detail query, so every
 * get_* gets its lightweight "which years" query without a hand-written copy.
 */
export function otherYearsQuery(query: string, root: string): string {
  const cacheKey = `${root}\n${query}`;
  const cached = otherYearsQueries.get(cacheKey);
  if (cached !== undefined) return cached;

  const op = parse(query).definitions.find(
    (d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION,
  );
  const field = op?.selectionSet.selections.find(
    (s): s is FieldNode => s.kind === Kind.FIELD && (s.alias?.value ?? s.name.value) === root,
  );
  if (!op || !field) throw new Error(`Dotaz neobsahuje kořen ${root}.`);

  const light: FieldNode = {
    ...field,
    selectionSet: plainSelection([
      "totalCount",
      { kind: Kind.FIELD, name: { kind: Kind.NAME, value: "items" }, selectionSet: plainSelection(["id", "year"]) },
    ]),
  };
  const used = new Set<string>();
  visit(light, {
    Variable(node) {
      used.add(node.name.value);
    },
  });
  const printed = print({
    kind: Kind.DOCUMENT,
    definitions: [
      {
        ...op,
        name: { kind: Kind.NAME, value: `OtherYears_${root}` },
        variableDefinitions: op.variableDefinitions?.filter((v) => used.has(v.variable.name.value)),
        selectionSet: { kind: Kind.SELECTION_SET, selections: [light] },
      },
    ],
  });
  otherYearsQueries.set(cacheKey, printed);
  return printed;
}

/** Read one document by its key and return it with all items (or a Czech refusal). */
export async function fetchDocumentDetail(client: MoneyS3Client, cfg: DocumentDetailConfig): Promise<ToolResponse> {
  return fetchSingleRecord(client, {
    query: cfg.query,
    root: cfg.root,
    where: cfg.where,
    year: yearOf(cfg.where),
    notFound: `Doklad (${cfg.czName}) s ${cfg.label} nebyl nalezen.`,
    ambiguous: (totalCount, items) => {
      const years = [...new Set(items.map((item) => item.year).filter((y) => y != null))];
      const advice =
        cfg.acceptsId === false
          ? `Zadej year${years.length > 0 ? ` (např. ${years.join(" nebo ")})` : ""}.`
          : "Zadej year nebo id.";
      return (
        `${cfg.label} odpovídá ${totalCount} dokladům (${cfg.czName}) – doklad není jednoznačný. ` +
        `${advice} Nalezené: ${JSON.stringify(items.map(candidate))}`
      );
    },
    truncationHint: DETAIL_ITEMS_TRUNCATED_HINT,
  });
}

/** The `year.eq` of a where filter. */
function yearOf(where: Record<string, unknown>): number | undefined {
  const year = where.year;
  if (year && typeof year === "object" && "eq" in year && typeof year.eq === "number") return year.eq;
  return undefined;
}

export interface DocumentByIdConfig {
  query: string;
  /** Collection root of the query, e.g. "issuedInvoices". */
  root: string;
  id: number;
  year?: number;
  /** Czech message when nothing matches, e.g. "Vydaná faktura s ID 42 nebyla nalezena". */
  notFound: string;
  /** Czech plural for the ambiguity message, e.g. "vydaným fakturám". */
  czPluralDative: string;
  /**
   * `outputTruncated` notice when the document's items had to be cut (#27, #58):
   * invoices pass DETAIL_ITEMS_TRUNCATED_HINT — cut items must not go into update_*.
   */
  truncationHint?: string;
}

/**
 * get_* of invoices and accounting documents (cash vouchers, bank statements,
 * internal documents, liabilities, receivables) by ID (#56). Document IDs repeat
 * across accounting years, so without `year` one ID can match several documents:
 * the lookup reads `DETAIL_TAKE` records with `totalCount` and refuses an
 * ambiguous ID with the candidates (id, year, documentNumber, dateOfIssue) and a
 * request to give `year` — an arbitrary match copied into update_* would modify
 * a document of a different year.
 */
export async function fetchDocumentById(client: MoneyS3Client, cfg: DocumentByIdConfig): Promise<ToolResponse> {
  const where: Record<string, unknown> = { id: { eq: cfg.id } };
  if (cfg.year !== undefined) where.year = { eq: cfg.year };
  return fetchSingleRecord(client, {
    query: cfg.query,
    root: cfg.root,
    where,
    year: cfg.year,
    notFound: cfg.notFound,
    ambiguous: (totalCount, items) => {
      const years = [...new Set(items.map((item) => item.year).filter((y) => y != null))];
      return (
        `ID ${cfg.id}${cfg.year !== undefined ? ` (rok ${cfg.year})` : ""} odpovídá ${totalCount} ${cfg.czPluralDative} – ` +
        "ID dokladů se v různých účetních letech opakují, doklad není jednoznačný. " +
        `Zadej year${years.length > 0 ? ` (např. ${years.join(" nebo ")})` : ""}. ` +
        `Nalezené: ${JSON.stringify(items.map((item) => candidate(item)))}`
      );
    },
    truncationHint: cfg.truncationHint,
  });
}

/**
 * get_* of records whose ID is unique in the agenda (companies, articles,
 * warehouse stocks, employees — no `year` in the schema, #58). The ID cannot
 * be ambiguous by the schema; two records are read anyway as a safeguard, and
 * more than one match is refused instead of returning an arbitrary one.
 */
export async function fetchRecordById(
  client: MoneyS3Client,
  cfg: {
    query: string;
    root: string;
    id: number;
    notFound: string;
    czPluralDative: string;
    transform?: SingleRecordConfig["transform"];
  },
): Promise<ToolResponse> {
  return fetchSingleRecord(client, {
    query: cfg.query,
    transform: cfg.transform,
    root: cfg.root,
    where: { id: { eq: cfg.id } },
    notFound: cfg.notFound,
    ambiguous: (totalCount) =>
      `ID ${cfg.id} odpovídá ${totalCount} ${cfg.czPluralDative} – záznam není jednoznačný, nic se nevrací. ` +
      "Takový stav API neočekává; ověř záznam v Money S3 nebo ho dohledej přes list_* podle jiného údaje.",
  });
}

/** Description sentence of get_* tools that look a document up by ID (#56). */
export const DOCUMENT_BY_ID_HINT =
  "ID dokladů se v různých účetních letech opakují: bez year nástroj nejednoznačné ID odmítne a vypíše nalezené doklady s rokem – pak zadej year.";

/** `year` parameter of get_* tools that look a document up by ID (#56). */
export const documentByIdYearField = yearSchema
  .optional()
  .describe("Účetní rok – nutný, když se ID dokladu opakuje v různých letech (jinak nástroj doklad odmítne jako nejednoznačný)");
