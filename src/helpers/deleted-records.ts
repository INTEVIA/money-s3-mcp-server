/**
 * Soft-deleted records in list_* results (#78, verified 2026-12-17 in the TEST
 * agenda 019).
 *
 * Money S3 keeps a deleted invoice, cash voucher, bank statement, internal
 * document, liability, receivable or journal entry with `isDeleted: true`, and
 * the API returns it in the collection together with the live records — in
 * `totalCount` too. The filter inputs have no `isDeleted`, so it cannot be
 * filtered out in Money. A list_* of these types therefore drops the deleted
 * records of the page it read (unless `includeDeleted`), reports how many it
 * dropped (`deletedOnPage`) and warns that `totalCount` / paging still count
 * them. Without this, a deleted invoice came back e.g. from
 * list_issued_invoices(remainingAmountGt: 0) as unpaid.
 */
import { z } from "zod";
import { addToolWarning } from "./warnings.js";

export const includeDeletedField = {
  includeDeleted: z
    .boolean()
    .default(false)
    .describe(
      "Vrátit i smazané záznamy (isDeleted: true). Money je eviduje dál a API je neumí odfiltrovat; " +
        "výchozí false je ze stránky vyřadí (počet uvádí deletedOnPage).",
    ),
};

/** Sentence for the description of a list_* with includeDeleted. */
export const DELETED_RECORDS_NOTE =
  " Smazané záznamy (Money je eviduje s isDeleted: true) se ve výchozím stavu ze stránky vyřadí; " +
  "totalCount a stránkování je ale počítají (Money je neumí odfiltrovat), počet vyřazených uvádí deletedOnPage.";

/** The page without soft-deleted records, and the extra fields of the list response. */
export function withoutDeleted<T>(items: T[], includeDeleted: boolean | undefined): { items: T[]; extra?: Record<string, unknown> } {
  if (includeDeleted) return { items };
  const live = items.filter((item) => (item as { isDeleted?: unknown } | null)?.isDeleted !== true);
  const dropped = items.length - live.length;
  if (dropped === 0) return { items };
  addToolWarning(
    `Ze stránky bylo vyřazeno ${dropped} smazaných záznamů (isDeleted: true). totalCount a stránkování je ` +
      "zahrnují — Money S3 smazané záznamy eviduje dál a API je neumí odfiltrovat. Vypsat je jde přes includeDeleted: true.",
  );
  return { items: live, extra: { deletedOnPage: dropped } };
}
