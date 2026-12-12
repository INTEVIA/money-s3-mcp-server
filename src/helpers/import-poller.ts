import type { RequestOptions } from "../graphql/client.js";
import { IMPORT_STATUS_QUERY } from "../graphql/queries/import-status.js";
import type { ImportStatusResponse } from "./types.js";

/** Minimal client surface the poller needs (lets tests pass a fake). */
export interface ImportStatusClient {
  query<T>(
    queryStr: string,
    variables?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T>;
}

export interface ImportResult {
  success: boolean;
  /**
   * Final state (OK / WARNING / ERROR), "TIMEOUT" when the import was still
   * pending when polling gave up, or "UNKNOWN" when the write was queued but
   * its state could not be verified (status query failed / import not found).
   */
  state: string;
  stateInfo?: string;
  guid: string;
  /** On TIMEOUT: the last state Money S3 reported (UNPROCESSED / IN_PROCESS). */
  lastState?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/**
 * Czech message for a write that Money S3 accepted into the import queue but
 * whose outcome we could not verify. The write may still be applied, so the
 * agent must not resend it (a create would produce a duplicate record).
 */
export function importUnverifiedMessage(guid: string, reason: string): string {
  return (
    `Zápis byl přijat do fronty importu (guid ${guid}), ale stav se nepodařilo ověřit: ${reason}. ` +
    `NEPOSÍLEJ zápis znovu — mohl by vzniknout dvakrát. ` +
    `Stav ověř nástrojem check_import_status s guid: ${guid}`
  );
}

/**
 * Czech guidance for an import that is still waiting in the Money S3 queue.
 * Writes are only processed by the S3 Automatic task "S3Api – fronta XML importu";
 * without it every import stays UNPROCESSED forever. Shared by the poller timeout
 * message and the check_import_status tool so both say the same thing.
 */
export function unprocessedHint(guid: string): string {
  return (
    `Import ${guid} čeká ve frontě Money S3 (stav UNPROCESSED) — nikdo ho zatím nezpracovává. ` +
    `Zápisy zpracovává úloha S3 Automatic „S3Api – fronta XML importu“ ` +
    `(Money S3: Nástroje → S3 Automatic → Přidat úlohu); bez ní zůstane import ve frontě navždy. ` +
    `Zápis se provede sám, jakmile úloha poběží. ` +
    `NEPOSÍLEJ zápis znovu — vznikl by dvakrát. Stav ověř nástrojem check_import_status s guid: ${guid}`
  );
}

/** Czech guidance for an import that Money S3 is processing but has not finished yet. */
export function inProcessHint(guid: string): string {
  return (
    `Import ${guid} se právě zpracovává (stav IN_PROCESS), jen ještě není dokončen. ` +
    `NEPOSÍLEJ zápis znovu. Výsledek ověř nástrojem check_import_status s guid: ${guid}`
  );
}

/** Hint for a non-final import state, or undefined for final states. */
export function pendingStateHint(state: string, guid: string): string | undefined {
  if (state === "UNPROCESSED") return unprocessedHint(guid);
  if (state === "IN_PROCESS") return inProcessHint(guid);
  return undefined;
}

/**
 * Poll importStatus until the async mutation completes.
 * States: UNPROCESSED → IN_PROCESS → OK | WARNING | ERROR
 *
 * Never throws: a failed status query (network error, request timeout, 5xx,
 * failed 401 retry) is tolerated and retried on the next interval, and a null
 * `importStatus` (GUID not registered yet right after queueing) is treated as
 * "still pending". Only after the timeout is exhausted does it give up — the
 * result then always carries the GUID and a "do not resend" warning.
 *
 * Every status query uses `agendaGuid` (when given) so polling stays on the
 * agenda the mutation was sent to, even if the session switches agenda meanwhile.
 */
export async function waitForImport(
  client: ImportStatusClient,
  guid: string,
  options?: { timeoutMs?: number; intervalMs?: number; agendaGuid?: string },
): Promise<ImportResult> {
  const timeout = options?.timeoutMs ?? 30_000;
  const interval = options?.intervalMs ?? 1_000;
  const maxAttempts = Math.max(1, Math.ceil(timeout / interval));
  // A single status request may itself take long (request timeout), so the
  // attempt count alone could overshoot the configured timeout considerably.
  const deadline = Date.now() + timeout;

  /** Last state Money S3 actually reported (UNPROCESSED / IN_PROCESS), if any. */
  let lastState: string | undefined;
  /** Why the last attempt did not yield a state (error message or "not found"). */
  let lastProblem: string | undefined;

  for (let i = 0; i < maxAttempts; i++) {
    try {
      const result = await client.query<ImportStatusResponse>(
        IMPORT_STATUS_QUERY,
        { importGuid: guid },
        { agendaGuid: options?.agendaGuid },
      );
      const status = result?.importStatus ?? null;

      if (status === null) {
        // Unknown GUID — usually not registered yet right after queueing.
        lastProblem = "Money S3 import s tímto GUID zatím nezná";
      } else {
        const { state, stateInfo } = status;
        if (state === "OK" || state === "WARNING") {
          return { success: true, state, stateInfo: stateInfo ?? undefined, guid };
        }
        if (state === "ERROR") {
          return { success: false, state, stateInfo: stateInfo ?? undefined, guid };
        }
        // Still UNPROCESSED or IN_PROCESS
        lastState = state;
        lastProblem = undefined;
      }
    } catch (error: unknown) {
      // Transient failure of the status query itself — try again next interval.
      lastProblem = `dotaz na stav importu selhal (${errorMessage(error)})`;
    }

    // Wait and retry (no sleep after the last poll; stop once the deadline passed)
    if (i < maxAttempts - 1) {
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }

  const limit = timeout >= 1000 ? `${Math.round(timeout / 1000)} s` : `${timeout} ms`;

  if (lastState === undefined) {
    // Never got a real state: every query failed or the GUID stayed unknown.
    return {
      success: false,
      state: "UNKNOWN",
      stateInfo: importUnverifiedMessage(
        guid,
        `${lastProblem ?? "stav nebyl zjištěn"} (čekáno ${limit})`,
      ),
      guid,
    };
  }

  const hint =
    pendingStateHint(lastState, guid) ??
    `Stav importu: ${lastState}. NEPOSÍLEJ zápis znovu. Výsledek ověř nástrojem check_import_status s guid: ${guid}`;
  const lastErrorNote = lastProblem ? ` Poslední dotaz na stav: ${lastProblem}.` : "";

  return {
    success: false,
    state: "TIMEOUT",
    lastState,
    stateInfo: `Import nebyl dokončen do ${limit}.${lastErrorNote} ${hint}`,
    guid,
  };
}
