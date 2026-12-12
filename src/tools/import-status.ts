import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import { toolError, toolSuccess, withErrorHandler } from "../helpers/response.js";
import { IMPORT_STATUS_QUERY } from "../graphql/queries/import-status.js";
import type { ImportStatusResponse } from "../helpers/types.js";
import { pendingStateHint } from "../helpers/import-poller.js";

export function registerImportStatusTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "check_import_status",
    "Zkontroluje stav asynchronního importu (zápisu) podle GUID. Stavy: UNPROCESSED (čeká ve frontě — zpracuje ho až úloha S3 Automatic „S3Api – fronta XML importu“), IN_PROCESS, OK, WARNING, ERROR. Nedokončený zápis nikdy neposílej znovu.",
    {
      guid: z
        .string()
        .uuid()
        .describe("GUID importu (UUID vrácené z mutace)"),
    },
    withErrorHandler(async (params) => {
      const result = await client.query<ImportStatusResponse>(
        IMPORT_STATUS_QUERY,
        { importGuid: params.guid },
      );

      const status = result?.importStatus ?? null;
      if (status === null) {
        return toolError(
          `Import s GUID ${params.guid} neexistuje nebo už vypršel ` +
            "(těsně po zápisu ho Money S3 ještě nemusí znát — zkus to za chvíli znovu).",
        );
      }

      const { guid, state, stateInfo } = status;
      const hint = pendingStateHint(state, guid ?? params.guid);
      return toolSuccess({
        guid,
        state,
        stateInfo,
        ...(hint !== undefined ? { hint } : {}),
      });
    }),
  );
}
