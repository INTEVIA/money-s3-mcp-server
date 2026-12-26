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
  /** On TIMEOUT: the stateInfo Money S3 sent with that last state, if any (#26). */
  lastStateInfo?: string;
}

/** Readable message of any thrown value (shared by the poller, mutation and status tools). */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/** GraphQL error codes / messages of a validation or parse failure (Hot Chocolate). */
const VALIDATION_CODE_RE = /^HC\d+$|VALIDATION|PARSE|SYNTAX/i;
// Generic phrases ("is required", "cannot be found", "invalid value") count only
// right after a backticked identifier, as Hot Chocolate words its validation
// errors — an ordinary Money message with the same words must not end polling.
// "UUID cannot parse the given literal of type `StringValueNode`." is the real
// answer to a malformed variable (HTTP 500, no extensions; verified 2026-12-17, #23).
const VALIDATION_MESSAGE_RE =
  /does not exist on the type|Syntax Error|Unexpected token|cannot parse the given (?:literal|value) of type `|`[^`]+`[^.`]*\b(?:is not defined|is required|cannot be found|invalid value)/i;
/** Errors Money raises while the API session/versioning is not ready — transient even with a 4xx status. */
const TRANSIENT_CODE_RE = /^API_VERSIONING_MISSMATCH$/i;
const TRANSIENT_MESSAGE_RE = /Uzivatel nebyl prihlasen/i;

/**
 * True when a failed status query will fail the same way every time, so
 * polling on until the deadline is pointless (#26):
 * - HTTP 4xx (a 401 reaching here survived the client's token refresh),
 *   except 408 / 429 and the API versioning error, which are transient,
 * - a GraphQL validation / parse error of the status query itself.
 * Network errors, timeouts, 5xx and other GraphQL errors (e.g. the API's
 * "Uzivatel nebyl prihlasen" / API_VERSIONING_MISSMATCH error, with any HTTP
 * status) count as transient.
 * Looks through `cause` (MoneyS3Client.formatError wraps the original error).
 */
export function isPermanentRequestError(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    if ("response" in e) {
      const resp = (e as {
        response?: { status?: number; errors?: Array<{ message?: unknown; extensions?: { code?: unknown } }> };
      }).response;
      const status = resp?.status;
      const errors = resp?.errors ?? [];
      // The versioning / "not logged in" error is transient whatever HTTP status it comes with.
      const transient = errors.some((err) => {
        const code = err.extensions?.code;
        return (
          (typeof code === "string" && TRANSIENT_CODE_RE.test(code)) ||
          (typeof err.message === "string" && TRANSIENT_MESSAGE_RE.test(err.message))
        );
      });
      if (transient) return false;
      if (typeof status === "number" && status >= 400 && status < 500) {
        return status !== 408 && status !== 429;
      }
      return (
        errors.length > 0 &&
        errors.every((err) => {
          const code = err.extensions?.code;
          if (typeof code === "string" && VALIDATION_CODE_RE.test(code)) return true;
          return typeof err.message === "string" && VALIDATION_MESSAGE_RE.test(err.message);
        })
      );
    }
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * How to call check_import_status for this import: GUID plus, when known, the
 * agenda the write went to (#25) — the import is only visible in that agenda,
 * so after a switch_agenda a check without it would report "not found".
 */
export function checkImportStatusRef(guid: string, agendaGuid?: string): string {
  return agendaGuid
    ? `check_import_status s guid: ${guid} a agendaGuid: ${agendaGuid}`
    : `check_import_status s guid: ${guid}`;
}

/**
 * Czech message for a write that Money S3 accepted into the import queue but
 * whose outcome we could not verify. The write may still be applied, so the
 * agent must not resend it (a create would produce a duplicate record).
 */
export function importUnverifiedMessage(guid: string, reason: string, agendaGuid?: string): string {
  const agenda = agendaGuid ? ` v agendě ${agendaGuid}` : "";
  return (
    `Zápis byl přijat do fronty importu (guid ${guid})${agenda}, ale stav se nepodařilo ověřit: ${reason}. ` +
    `NEPOSÍLEJ zápis znovu — mohl by vzniknout dvakrát. ` +
    `Stav ověř nástrojem ${checkImportStatusRef(guid, agendaGuid)}`
  );
}

/**
 * Czech guidance for an import that is still waiting in the Money S3 queue.
 * Writes are only processed by the S3 Automatic task "S3Api – fronta XML importu";
 * without it every import stays UNPROCESSED forever. Shared by the poller timeout
 * message and the check_import_status tool so both say the same thing.
 */
export function unprocessedHint(guid: string, agendaGuid?: string): string {
  return (
    `Import ${guid} čeká ve frontě Money S3 (stav UNPROCESSED) — nikdo ho zatím nezpracovává. ` +
    `Zápisy zpracovává úloha S3 Automatic „S3Api – fronta XML importu“ ` +
    `(Money S3: Nástroje → S3 Automatic → Přidat úlohu); bez ní zůstane import ve frontě navždy. ` +
    `Zápis se provede sám, jakmile úloha poběží. ` +
    `NEPOSÍLEJ zápis znovu — vznikl by dvakrát. Stav ověř nástrojem ${checkImportStatusRef(guid, agendaGuid)}`
  );
}

/** Czech guidance for an import that Money S3 is processing but has not finished yet. */
export function inProcessHint(guid: string, agendaGuid?: string): string {
  return (
    `Import ${guid} se právě zpracovává (stav IN_PROCESS), jen ještě není dokončen. ` +
    `NEPOSÍLEJ zápis znovu. Výsledek ověř nástrojem ${checkImportStatusRef(guid, agendaGuid)}`
  );
}

/** Hint for a non-final import state, or undefined for final states. */
export function pendingStateHint(state: string, guid: string, agendaGuid?: string): string | undefined {
  if (state === "UNPROCESSED") return unprocessedHint(guid, agendaGuid);
  if (state === "IN_PROCESS") return inProcessHint(guid, agendaGuid);
  return undefined;
}

/**
 * Time source of waitForImport(). Production uses the real clock; tests inject
 * a virtual one (sleep advances `now` instantly), so poll counts and deadlines
 * do not depend on the speed of the machine (#31).
 */
export interface PollClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface WaitForImportOptions {
  timeoutMs?: number;
  intervalMs?: number;
  agendaGuid?: string;
  clock?: PollClock;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll importStatus until the async mutation completes.
 * States: UNPROCESSED → IN_PROCESS → OK | WARNING | ERROR
 *
 * Never throws: a transient failure of the status query (network error,
 * request timeout, 5xx) is tolerated and retried on the next interval, and a
 * null `importStatus` (GUID not registered yet right after queueing) is treated
 * as "still pending". A permanent failure (GraphQL validation error, 4xx incl.
 * a 401 that survived the token refresh) ends polling at once (#26). The
 * deadline is checked before every further query, so no query starts after it
 * (#26). Whenever it gives up, the result carries the GUID and a "do not
 * resend" warning.
 *
 * Every status query uses `agendaGuid` (when given) so polling stays on the
 * agenda the mutation was sent to, even if the session switches agenda meanwhile.
 */
export async function waitForImport(
  client: ImportStatusClient,
  guid: string,
  options?: WaitForImportOptions,
): Promise<ImportResult> {
  const timeout = options?.timeoutMs ?? 30_000;
  const interval = options?.intervalMs ?? 1_000;
  const now = options?.clock?.now ?? Date.now;
  const sleep = options?.clock?.sleep ?? defaultSleep;
  const maxAttempts = Math.max(1, Math.ceil(timeout / interval));
  // A single status request may itself take long (request timeout), so the
  // attempt count alone could overshoot the configured timeout considerably.
  const deadline = now() + timeout;

  /** Last state Money S3 actually reported (UNPROCESSED / IN_PROCESS), if any. */
  let lastState: string | undefined;
  /** stateInfo Money S3 sent with lastState. */
  let lastStateInfo: string | undefined;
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
        lastStateInfo = stateInfo ?? undefined;
        lastProblem = undefined;
      }
    } catch (error: unknown) {
      if (isPermanentRequestError(error)) {
        // Asking again would fail the same way — do not wait for the deadline.
        return {
          success: false,
          state: "UNKNOWN",
          ...(lastState !== undefined ? { lastState } : {}),
          ...(lastStateInfo !== undefined ? { lastStateInfo } : {}),
          stateInfo: importUnverifiedMessage(
            guid,
            `dotaz na stav importu trvale selhal (${errorMessage(error)}), další čekání by nepomohlo` +
              (lastState !== undefined ? `; poslední zjištěný stav: ${lastState}` : ""),
            options?.agendaGuid,
          ),
          guid,
        };
      }
      // Transient failure of the status query itself — try again next interval.
      lastProblem = `dotaz na stav importu selhal (${errorMessage(error)})`;
    }

    // Wait and retry (no sleep after the last poll). The deadline is checked
    // before sleeping and again right before the next query (#26): a slow
    // query or a long sleep must not start one more query past the deadline.
    // The check before sleeping only skips a sleep once the deadline has
    // passed — breaking already when less than one interval remains would end
    // polling an interval early and make the attempt count timing-dependent.
    if (i < maxAttempts - 1) {
      if (now() >= deadline) break;
      await sleep(interval);
      if (now() >= deadline) break;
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
        options?.agendaGuid,
      ),
      guid,
    };
  }

  const hint =
    pendingStateHint(lastState, guid, options?.agendaGuid) ??
    `Stav importu: ${lastState}. NEPOSÍLEJ zápis znovu. Výsledek ověř nástrojem ${checkImportStatusRef(guid, options?.agendaGuid)}`;
  const lastErrorNote = lastProblem ? ` Poslední dotaz na stav: ${lastProblem}.` : "";
  const lastInfoNote = lastStateInfo ? ` Poslední zpráva Money (${lastState}): ${lastStateInfo}.` : "";

  return {
    success: false,
    state: "TIMEOUT",
    lastState,
    ...(lastStateInfo !== undefined ? { lastStateInfo } : {}),
    stateInfo: `Import nebyl dokončen do ${limit}.${lastErrorNote}${lastInfoNote} ${hint}`,
    guid,
  };
}
