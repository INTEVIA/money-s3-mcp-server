import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import { toolError, toolSuccess, withErrorHandler } from "../helpers/response.js";
import { IMPORT_STATUS_QUERY } from "../graphql/queries/import-status.js";
import type { ImportStatusResponse } from "../helpers/types.js";
import { checkImportStatusRef, errorMessage, pendingStateHint } from "../helpers/import-poller.js";
import { explainImportError } from "../helpers/money-errors.js";
import { fetchImportReport, reportMessages, reportSummary } from "../helpers/import-report.js";

/**
 * Status query whose failure always names the GUID (#26): the agent must not
 * lose track of a queued write because the status check itself failed.
 */
async function queryImportStatus(
  client: MoneyS3Client,
  guid: string,
  agendaGuid: string | undefined,
): Promise<ImportStatusResponse> {
  try {
    return await client.query<ImportStatusResponse>(IMPORT_STATUS_QUERY, { importGuid: guid }, { agendaGuid });
  } catch (error: unknown) {
    const agenda = agendaGuid ? ` v agendě ${agendaGuid}` : "";
    throw new Error(
      `Stav importu ${guid}${agenda} se nepodařilo zjistit: ${errorMessage(error)}. ` +
        `NEPOSÍLEJ zápis znovu. Zkus později znovu ${checkImportStatusRef(guid, agendaGuid)}`,
      { cause: error },
    );
  }
}

export function registerImportStatusTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "check_import_status",
    "Zkontroluje stav asynchronního importu (zápisu) podle GUID. Stavy: UNPROCESSED (čeká ve frontě — zpracuje ho až úloha S3 Automatic „S3Api – fronta XML importu“), IN_PROCESS, OK, WARNING, ERROR. U dokončeného importu vrací i hlášky Money z výstupní zprávy (moneyMessages) a co Money se záznamem udělalo (moneyReport: action Add = nový záznam, Update = oprava existujícího). U create_* znamená Update, že Money přepsalo existující záznam; u update_* Add, že založilo nový – upozorni na to uživatele. Import je vidět jen v agendě, do které zápis šel — zadej agendaGuid z odpovědi zápisu (bez něj se ptá aktivní agendy session). Nedokončený zápis nikdy neposílej znovu.",
    {
      guid: z.guid()
        .describe("GUID importu (UUID vrácené z mutace)"),
      agendaGuid: z.guid()
        .optional()
        .describe("GUID agendy, do které zápis šel (agendaGuid z odpovědi zápisu); výchozí = aktivní agenda session"),
    },
    withErrorHandler(async (params) => {
      const agendaGuid = params.agendaGuid ?? client.getAgendaGuid();
      const result = await queryImportStatus(client, params.guid, agendaGuid);

      const status = result?.importStatus ?? null;
      if (status === null) {
        const otherAgenda = params.agendaGuid
          ? ""
          : " Pokud zápis šel do jiné agendy (např. před switch_agenda), zadej její agendaGuid — jinde import vidět není.";
        const where = agendaGuid !== undefined ? `v agendě ${agendaGuid}` : "bez nastavené agendy";
        return toolError(
          `Import s GUID ${params.guid} ${where} neexistuje nebo už vypršel ` +
            "(těsně po zápisu ho Money S3 ještě nemusí znát — zkus to za chvíli znovu)." +
            otherAgenda,
        );
      }

      const { guid, state, stateInfo } = status;
      const hint = pendingStateHint(state, guid ?? params.guid, agendaGuid);
      // Same hint as executeMutationWithCheck gives, for imports read back later
      // (e.g. after waitForImport timed out).
      // A finished import carries Money's report with the real errors / warnings (#75).
      const finished = state === "OK" || state === "WARNING" || state === "ERROR";
      const report = finished ? await fetchImportReport(client, guid ?? params.guid, agendaGuid) : undefined;
      const messages = reportMessages(report);
      const napoveda = finished
        ? explainImportError([stateInfo ?? "", ...messages].join("\n"), { warningsToo: state !== "ERROR" })
        : undefined;
      return toolSuccess({
        guid,
        agendaGuid,
        state,
        stateInfo,
        ...(messages.length > 0 ? { moneyMessages: messages } : {}),
        // Always the action Money took (Add / Update): after a timeout this is how a
        // create_* that overwrote a record, or an update_* that founded one, shows (#73, #74).
        ...(reportSummary(report) !== undefined ? { moneyReport: reportSummary(report) } : {}),
        ...(hint !== undefined ? { hint } : {}),
        ...(napoveda !== undefined ? { napoveda } : {}),
      });
    }),
  );
}
