/**
 * Cancellation of a tool call (#47).
 *
 * The MCP SDK aborts `extra.signal` of a running call when the client sends
 * `notifications/cancelled` and when the transport closes (DELETE /mcp, the
 * session TTL / idle cap in src/http.ts, shutdown). The SDK then drops the
 * handler's result — the agent never sees it. A write sent after that moment
 * would reach Money S3 while the agent gets no GUID and no "do not resend"
 * warning, so it would send the write again (a duplicate for create_*).
 *
 * defineTool() runs every call inside runWithCallSignal(); the write path
 * checks isCallCancelled() right before sending the mutation and refuses to
 * send it. Once a mutation is sent it is never cancelled — its GUID and agenda
 * are logged instead (logWriteAfterCancel()), so it can be traced.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const signalContext = new AsyncLocalStorage<AbortSignal>();

/** Czech message: the call was cancelled before anything was written. */
export const CALL_CANCELLED_MESSAGE =
  "Volání bylo zrušeno klientem (nebo se zavřela session) dřív, než se zápis odeslal — " +
  "nic se do Money neodeslalo. Zápis lze bezpečně poslat znovu.";

/**
 * Czech message for a cancelled read (get_*, list_*, check_*, #60): nothing
 * was written and nothing is pending, so it says nothing about a write.
 */
export const CALL_CANCELLED_READ_MESSAGE =
  "Volání bylo zrušeno klientem (nebo se zavřela session) dřív, než se čtení dokončilo — " +
  "nic se nezapisovalo. Dotaz lze bezpečně zopakovat.";

/**
 * Thrown by throwIfCallCancelled(). The guards (executeGuardedUpdate(),
 * executeGuardedDelete()) catch it and return CALL_CANCELLED_MESSAGE as a tool
 * error; withErrorHandler() is only the generic fallback for any other path.
 */
export class CallCancelledError extends Error {
  override name = "CallCancelledError";
  constructor(message: string = CALL_CANCELLED_MESSAGE) {
    super(message);
  }
}

/** Run `fn` (one tool call) with the call's abort signal available below it. */
export function runWithCallSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  if (!signal || signalContext.getStore()) return fn();
  return signalContext.run(signal, fn);
}

/** True when the tool call running in the current async context was cancelled. */
export function isCallCancelled(): boolean {
  return signalContext.getStore()?.aborted === true;
}

/**
 * Stop a long read-before-write (e.g. paging the years of a delete guard) of a
 * cancelled call. Read tools pass CALL_CANCELLED_READ_MESSAGE (#60).
 */
export function throwIfCallCancelled(message: string = CALL_CANCELLED_MESSAGE): void {
  if (isCallCancelled()) throw new CallCancelledError(message);
}

/**
 * The extra argument of an SDK tool callback is the last one (`(args, extra)`
 * for tools with an input schema, `(extra)` without). Returns its signal.
 */
export function signalFromToolArgs(args: readonly unknown[]): AbortSignal | undefined {
  const extra = args[args.length - 1];
  if (typeof extra !== "object" || extra === null) return undefined;
  const signal = (extra as { signal?: unknown }).signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

/**
 * Log a write the agent will not hear about: its call was cancelled after the
 * mutation had been sent. The GUID and agenda let an operator find it with
 * check_import_status. Logged once per write: by executeMutationWithCheck()
 * right after the mutation when the cancel came while it was in flight (the
 * final import state then follows as logCancelledWriteState()), otherwise
 * after the import polling, with its state.
 */
export function logWriteAfterCancel(mutationKey: string, guid: string, agendaGuid: string | undefined, state?: string): void {
  const outcome = state === undefined ? "zařazen do fronty importu" : `stav importu ${state}`;
  console.error(
    `Zápis ${mutationKey} odeslán, ale volání bylo mezitím zrušeno klientem — agent výsledek nedostal: ` +
      `${outcome}, guid ${guid}, agenda ${agendaGuid ?? "(neznámá)"}`,
  );
}

/**
 * Supplement to logWriteAfterCancel() already logged for the same write: only
 * the import state reached after polling (or "neověřen"), keyed by the GUID.
 */
export function logCancelledWriteState(mutationKey: string, guid: string, state: string): void {
  console.error(`Doplnění k zrušenému zápisu ${mutationKey} (guid ${guid}): stav importu ${state}`);
}
