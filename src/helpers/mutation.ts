/**
 * Shared mutation execution with isSuccess check and import polling.
 * Eliminates duplication of the mutation → isSuccess → waitForImport pattern.
 */

import type { MoneyS3Client } from "../graphql/client.js";
import { toolError, toolMutationResponse, type ToolResponse } from "./response.js";
import type { ImportPromiseResponse } from "./types.js";
import { errorMessage, importUnverifiedMessage, type ImportResult } from "./import-poller.js";
import { applyDefinitionTransfer } from "./definition-xml-transfer.js";
import { explainImportError } from "./money-errors.js";
import { addToolWarning } from "./warnings.js";
import { fetchImportReport, foundedRecords, nothingImported, overwrittenRecords, reportMessages, reportSummary, type ImportReport } from "./import-report.js";
import { CALL_CANCELLED_MESSAGE, CallCancelledError, isCallCancelled, logCancelledWriteState, logWriteAfterCancel } from "./cancellation.js";
import { ArticleKeyError, withArticlePairingKeys } from "./article-keys.js";
import { UNCHANGEABLE_UNVERIFIED_MESSAGE, currentUnchangeableFields } from "./unknown-keys.js";

/**
 * Execute a mutation, check isSuccess, and poll for import completion.
 * Uses client.waitForImport() which respects configured poll timeouts.
 *
 * When the calling tool received `definitionShortcut`, the mutation is sent
 * with that shortcut in `definitionXMLTransfer`; otherwise it is sent unchanged
 * and Money applies the schema default (see definition-xml-transfer.ts).
 */
export async function executeMutationWithCheck(
  client: MoneyS3Client,
  mutation: string,
  variables: Record<string, unknown>,
  mutationKey: string,
  options: {
    agendaGuid?: string;
    /**
     * Extra fields merged into a successful response (e.g. the deleted record,
     * #16), or a function building them from the final import state. They are
     * also attached to a TIMEOUT / UNKNOWN (#26) and an ERROR (#36) response,
     * so the agent keeps the identification of the write. Keys `agendaGuid`,
     * `guid`, `state`, … in `extra` never override the real values.
     */
    extra?: Record<string, unknown> | ((state: string, stateInfo?: string) => Record<string, unknown>);
    /**
     * Check run after a successful import (OK / WARNING), e.g. the read-back of
     * the blocks an update sent back unchanged (#72). `error` turns the response
     * into an error that still carries the GUID and the import state; `extra`
     * is merged into a successful response. It must not throw.
     */
    afterImport?: (context: { report?: ImportReport }) => Promise<{ error?: string; extra?: Record<string, unknown> }>;
  } = {},
): Promise<ToolResponse> {
  // Pin the agenda: the mutation and its import polling must hit the same agenda
  // even if switch_agenda is called concurrently in this session. A caller that
  // read the record first (executeGuardedUpdate) passes the agenda it read from.
  const agendaGuid = options.agendaGuid ?? client.getAgendaGuid();
  // Fields from get_* an update cannot write are left out only after the
  // update guard compared them with the stored record (#54); never drop them unchecked.
  const unchangeable = currentUnchangeableFields();
  if (unchangeable && unchangeable.fields.length > 0 && !unchangeable.verified) {
    return toolError(UNCHANGEABLE_UNVERIFIED_MESSAGE);
  }
  let request: { mutation: string; variables: Record<string, unknown> };
  try {
    request = applyDefinitionTransfer(mutation, variables, mutationKey);
  } catch (error: unknown) {
    return toolError(`${errorMessage(error)} Nic se do Money neodeslalo.`);
  }
  // Money pairs an article by catalogue / bar code / PLU, never by GUID (#24).
  try {
    request = { ...request, variables: await withArticlePairingKeys(client, request.variables, mutationKey, agendaGuid) };
  } catch (error: unknown) {
    if (error instanceof ArticleKeyError) return toolError(error.message);
    if (error instanceof CallCancelledError) throw error;
    return toolError(
      `Nepodařilo se načíst artikl z položek, podle kterého Money páruje zápis (${errorMessage(error)}). ` +
        "Nic se do Money neodeslalo — zkus to znovu.",
    );
  }
  // Last moment to honour a cancelled call (#47): the client no longer waits
  // for the result, so a write sent now would reach Money without the agent
  // ever getting its GUID — and the agent would send it again.
  if (isCallCancelled()) {
    return toolError(CALL_CANCELLED_MESSAGE);
  }
  // From here on the write is never cancelled (no signal on the request).
  const result = await client.mutate<ImportPromiseResponse>(request.mutation, request.variables, { agendaGuid });
  const importPromise = result[mutationKey];
  // Cancelled while the mutation was in flight: log the write once, now (#47).
  // The import state after polling is then only logged as a supplement.
  const cancelledAtSend = importPromise?.isSuccess === true && isCallCancelled();
  if (cancelledAtSend) logWriteAfterCancel(mutationKey, importPromise.guid, agendaGuid);
  const logCancelledOutcome = (state: string): void => {
    if (cancelledAtSend) logCancelledWriteState(mutationKey, importPromise.guid, state);
    else if (isCallCancelled()) logWriteAfterCancel(mutationKey, importPromise.guid, agendaGuid, state);
  };

  if (!importPromise?.isSuccess) {
    return toolError("Požadavek nebyl přijat do fronty importu.");
  }

  // From here on the write is queued in Money S3. Whatever goes wrong while
  // verifying it, the agent must get the GUID and a "do not resend" warning,
  // never a bare error (resending a create would duplicate the record).
  let importResult: ImportResult;
  try {
    importResult = await client.waitForImport(importPromise.guid, { agendaGuid });
  } catch (error: unknown) {
    logCancelledOutcome("neověřen");
    return toolError(importUnverifiedMessage(importPromise.guid, errorMessage(error), agendaGuid));
  }
  logCancelledOutcome(importResult.state);
  // Finished import: read Money's report for the real errors / warnings (#75).
  const finished = importResult.state === "OK" || importResult.state === "WARNING" || importResult.state === "ERROR";
  const report = finished ? await fetchImportReport(client, importResult.guid, agendaGuid) : undefined;
  if (finished && report === undefined && importResult.success && /^(create|update)/.test(mutationKey)) {
    // Never silently: without the report the overwrite / new-record check below cannot run.
    addToolWarning(
      "Výstupní zprávu importu se nepodařilo načíst, takže není ověřeno, že Money " +
        (mutationKey.startsWith("create") ? "nezapsalo do existujícího záznamu" : "nezaložilo nový záznam") +
        ` — zkontroluj výsledek přes get_*/list_* (nebo check_import_status s guid ${importResult.guid}).`,
    );
  }
  const messages = reportMessages(report);
  // The report is shown when Money says something — and always for deletes and wages:
  // it names the record deleted (OsCislo / Mesic / Rok of a wage) and a wage's Mzda_ID,
  // the only read-back the API offers for wages (no wage query, #23).
  const alwaysReport = mutationKey.startsWith("delete") || /Wage$/.test(mutationKey);
  const summary = messages.length > 0 || alwaysReport ? reportSummary(report) : undefined;
  const withReport: ImportResult & { messages?: string[]; report?: Array<Record<string, unknown>> } = {
    ...importResult,
    ...(messages.length > 0 ? { messages } : {}),
    ...(summary !== undefined ? { report: summary } : {}),
  };
  // Money finished the import but wrote nothing (#78, verified 2026-12-17): the
  // definition's filter does not tick the entity, so the report has no record,
  // only "[99999] Nebyl proveden import žádného záznamu …" — with state WARNING
  // and isSuccess. Never "success".
  if (importResult.success && nothingImported(report)) {
    const definition = (request.variables.definitionXMLTransfer as { shortCut?: unknown } | undefined)?.shortCut;
    const details = {
      ...(typeof options.extra === "function" ? options.extra(importResult.state, importResult.stateInfo) : options.extra),
      agendaGuid,
      guid: importResult.guid,
      state: importResult.state,
      moneyMessages: messages,
    };
    return toolError(
      `Money S3 NIC NEZAPSALO: import skončil stavem ${importResult.state}, ale nezpracoval žádný záznam ` +
        `(${messages.join("; ")}). Definice XML importu${typeof definition === "string" ? ` ${definition}` : ""} v této agendě ` +
        "tento druh záznamu ve filtru nemá zaškrtnutý (nebo agenda tento číselník nepoužívá — např. daňová evidence v " +
        "agendě s podvojným účetnictvím). Zápis neopakuj; uživatel musí definici upravit v Money (Money → Nastavení → " +
        "XML přenosy) nebo zvolit jinou přes definitionShortcut." +
        `\n\n${JSON.stringify(details, null, 2)}`,
    );
  }
  // A create_* that Money paired with an existing record changed that record
  // instead of founding a new one (#73). The checks before the write should
  // prevent it; when it happens anyway, say so plainly — never "success".
  // The other way round: an update_* that Money could not pair founded a new
  // record (verified for companies with another code, #74).
  const founded = mutationKey.startsWith("update") && importResult.success ? foundedRecords(report) : [];
  if (founded.length > 0) {
    const what = founded.map((r) => (r.reference ? Object.entries(r.reference).map(([k, v]) => `${k} ${v}`).join(", ") : r.kind)).join("; ");
    const details = {
      ...(typeof options.extra === "function" ? options.extra(importResult.state, importResult.stateInfo) : options.extra),
      agendaGuid,
      guid: importResult.guid,
      state: importResult.state,
      ...(messages.length > 0 ? { moneyMessages: messages } : {}),
      moneyReport: reportSummary(report),
    };
    return toolError(
      `POZOR: Money S3 úpravu nespárovalo s existujícím záznamem a ZALOŽILO NOVÝ (${what}). NEOPAKUJ zápis. ` +
        "Původní záznam zůstal beze změny; nově založený zkontroluj (list_*/get_*) a případně smaž; uživatele na to upozorni." +
        `\n\n${JSON.stringify(details, null, 2)}`,
    );
  }
  const overwritten = mutationKey.startsWith("create") && importResult.success ? overwrittenRecords(report) : [];
  if (overwritten.length > 0) {
    const what = overwritten.map((r) => (r.reference ? Object.values(r.reference).join(" / ") : r.kind)).join(", ");
    const details = {
      ...(typeof options.extra === "function" ? options.extra(importResult.state, importResult.stateInfo) : options.extra),
      agendaGuid,
      guid: importResult.guid,
      state: importResult.state,
      ...(messages.length > 0 ? { moneyMessages: messages } : {}),
      moneyReport: reportSummary(report),
    };
    return toolError(
      `POZOR: Money S3 nezaložilo nový záznam, ale PŘEPSALO existující (${what}) — import spároval zápis ` +
        "s existujícím záznamem (stejné číslo dokladu / klíč ve stejném roce). NEOPAKUJ zápis. " +
        "Zkontroluj přepsaný záznam (get_*/list_*) a případně ho oprav přes update_*; uživatele na to upozorni." +
        `\n\n${JSON.stringify(details, null, 2)}`,
    );
  }
  const baseExtra = typeof options.extra === "function"
    ? options.extra(importResult.state, importResult.stateInfo)
    : options.extra;
  let extra = baseExtra;
  if (importResult.success && options.afterImport) {
    const check = await options.afterImport({ report });
    if (check.error !== undefined) {
      const details = {
        ...baseExtra,
        agendaGuid,
        guid: importResult.guid,
        state: importResult.state,
        stateInfo: importResult.stateInfo,
        ...(messages.length > 0 ? { moneyMessages: messages } : {}),
      };
      return toolError(`${check.error}\n\n${JSON.stringify(details, null, 2)}`);
    }
    extra = { ...baseExtra, ...check.extra };
  }
  // Known Money S3 rejections (no payment account, no series, předkontace
  // without členění DPH, …) get a hint naming what to do; known warnings of a
  // successful import (re-posting, closed VAT period, …) one saying what they
  // mean. The codes come from the report messages; stateInfo is still checked
  // for older wordings.
  const hintSource = [importResult.stateInfo ?? "", ...messages].join("\n");
  const hint = explainImportError(hintSource, { warningsToo: importResult.success });

  // The agenda the write went to: check_import_status needs it after a
  // switch_agenda (the import GUID is only known in that agenda, #25). It goes
  // after `extra`, so a colliding key there can never replace it (#36).
  const response = toolMutationResponse(withReport, {
    ...extra,
    ...(hint !== undefined && importResult.success ? { napoveda: hint } : {}),
    agendaGuid,
  });
  if (hint !== undefined && response.isError) {
    return { ...response, content: [{ type: "text", text: `${response.content[0].text}\n\nNápověda: ${hint}` }] };
  }
  return response;
}
