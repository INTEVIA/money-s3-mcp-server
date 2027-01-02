/**
 * Document header fields that Money S3 needs before it accepts an import:
 * payment account (payOn / payFrom / cashBox / bankAccount), numerical series,
 * předkontace (account assignment) and členění DPH (VAT classification).
 *
 * When omitted, Money S3 falls back to the presets of the XML transfer
 * definition. The standard definitions of a fresh agenda may have none, and
 * Money S3 then rejects the import (-37120 / -35500 no payment account,
 * -50001 no numerical series, -37094 předkontace without členění DPH).
 *
 * Findings adapted from hlebtkachenko/moneys3-mcp, MIT (commit 45c9c2b,
 * CHANGELOG 2.1.2); the parameter names follow this project's `*ShortCut`
 * convention.
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Zod fields (Czech descriptions — the agent reads them). Except for
// numericalSeriePrefixField (create tools only — a series on update could
// renumber the document), the same fields are used on update tools, where an
// omitted value simply leaves the record as is.
// ---------------------------------------------------------------------------

export const numericalSeriePrefixField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Prefix číselné řady (viz list_numerical_series). Když chybí, použije se řada přednastavená " +
      "v XML definici přenosu; pokud ji definice nemá, Money import odmítne (-50001).",
  );

export const accountAssignmentShortCutField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Zkratka předkontace (viz list_account_assignments_acc / list_account_assignments_tr). " +
      "Při vytvoření: když chybí, použije se předkontace z XML definice. Zadávejte ji spolu " +
      "s vatClassificationShortCut.",
  );

export const vatClassificationShortCutField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Zkratka členění DPH (viz list_vat_classifications). Při vytvoření: když chybí, použije se " +
      "přednastavení XML definice. U vydané faktury s předkontací ho Money vyžaduje (-37094) — " +
      "zadávejte ho spolu s předkontací.",
  );

/** Payment account on invoices and liabilities (payOn / payFrom). */
export const paymentAccountShortCutField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Zkratka bankovního účtu nebo pokladny, přes kterou se doklad hradí (viz " +
      "list_bank_account_cash_boxes). Při vytvoření: když chybí, použije se účet z XML definice; pokud ho " +
      "definice nemá, Money import odmítne („musíte uvést zkratku účtu nebo pokladny“). Zkratku, která v " +
      "agendě neexistuje, Money odmítne také (-37120 „neplatnou zkratku účtu nebo pokladny“).",
  );

export const cashBoxShortCutField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Zkratka pokladny (viz list_bank_account_cash_boxes). Při vytvoření: když chybí, použije se pokladna " +
      "z XML definice; pokud ji definice nemá, Money import odmítne.",
  );

export const bankAccountShortCutField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Zkratka bankovního účtu (viz list_bank_account_cash_boxes). Při vytvoření: když chybí, použije se účet " +
      "z XML definice; pokud ho definice nemá, Money import odmítne.",
  );

export const dateOfTaxingField = z
  .string()
  .optional()
  .describe("Datum zdanitelného plnění — DUZP (YYYY-MM-DD)");

// ---------------------------------------------------------------------------
// Input builders
// ---------------------------------------------------------------------------

export interface PostingParams {
  numericalSeriePrefix?: string;
  accountAssignmentShortCut?: string;
  vatClassificationShortCut?: string;
}

/**
 * Wrap flat posting params into the RefInput objects of the GraphQL input.
 * Absent params produce absent keys (never `undefined` values).
 */
export function buildPostingInput(params: PostingParams): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (params.numericalSeriePrefix !== undefined)
    input.numericalSerie = { prefix: params.numericalSeriePrefix };
  if (params.accountAssignmentShortCut !== undefined)
    input.accountAssignment = { shortCut: params.accountAssignmentShortCut };
  if (params.vatClassificationShortCut !== undefined)
    input.vatClassification = { shortCut: params.vatClassificationShortCut };
  return input;
}

/** `{ [field]: { shortCut } }` or `{}` — for payOn / payFrom / cashBox / bankAccount. */
export function buildShortCutRef(
  field: string,
  shortCut: string | undefined,
): Record<string, unknown> {
  return shortCut !== undefined ? { [field]: { shortCut } } : {};
}

// ---------------------------------------------------------------------------
// Pre-flight validation
// ---------------------------------------------------------------------------

/**
 * Money S3 rejects an issued invoice that has a předkontace but no členění DPH
 * (-37094). Catch it before the write goes to the import queue.
 *
 * Returns a Czech error message, or `undefined` when the input is fine.
 */
export function checkAssignmentHasVatClassification(
  params: PostingParams,
): string | undefined {
  const assignment = params.accountAssignmentShortCut?.trim();
  const vatClassification = params.vatClassificationShortCut?.trim();
  if (assignment && !vatClassification) {
    return (
      `Předkontace „${assignment}“ je zadaná bez členění DPH. ` +
      "Money S3 takový doklad odmítne (-37094). Doplňte vatClassificationShortCut " +
      "(seznam viz list_vat_classifications; pokud XML definice přenosu členění DPH " +
      "přednastavuje, zadejte tutéž zkratku), nebo předkontaci vynechte."
    );
  }
  return undefined;
}
