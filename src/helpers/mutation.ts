/**
 * Shared mutation execution with isSuccess check and import polling.
 * Eliminates duplication of the mutation → isSuccess → waitForImport pattern.
 */

import type { MoneyS3Client } from "../graphql/client.js";
import { toolError, toolMutationResponse, type ToolResponse } from "./response.js";
import type { ImportPromiseResponse } from "./types.js";
import { importUnverifiedMessage, type ImportResult } from "./import-poller.js";

/**
 * Execute a mutation, check isSuccess, and poll for import completion.
 * Uses client.waitForImport() which respects configured poll timeouts.
 */
export async function executeMutationWithCheck(
  client: MoneyS3Client,
  mutation: string,
  variables: Record<string, unknown>,
  mutationKey: string,
  options: { agendaGuid?: string } = {},
): Promise<ToolResponse> {
  // Pin the agenda: the mutation and its import polling must hit the same agenda
  // even if switch_agenda is called concurrently in this session. A caller that
  // read the record first (executeGuardedUpdate) passes the agenda it read from.
  const agendaGuid = options.agendaGuid ?? client.getAgendaGuid();
  const result = await client.mutate<ImportPromiseResponse>(mutation, variables, { agendaGuid });
  const importPromise = result[mutationKey];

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
    const reason = error instanceof Error && error.message ? error.message : String(error);
    return toolError(importUnverifiedMessage(importPromise.guid, reason));
  }
  return toolMutationResponse(importResult);
}
