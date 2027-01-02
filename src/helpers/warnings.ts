/**
 * Per-tool-call warnings (#30).
 *
 * Code deep below a tool handler (e.g. MoneyS3Client's last-resort legislation
 * retry) can record a warning with addToolWarning(); defineTool() runs every
 * call inside collectToolWarnings() and attachToolWarnings() puts the
 * collected warnings into the tool response, so the agent sees that the data
 * may be incomplete instead of a silent console.error only.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const warningsContext = new AsyncLocalStorage<Set<string>>();

/** Record a warning for the tool call running in the current async context (no-op outside one). */
export function addToolWarning(message: string): void {
  warningsContext.getStore()?.add(message);
}

/** Run `fn` (one tool call) collecting the warnings added inside it. A nested call shares the outer set. */
export async function collectToolWarnings<T>(fn: () => T | Promise<T>): Promise<{ result: T; warnings: string[] }> {
  const outer = warningsContext.getStore();
  const store = outer ?? new Set<string>();
  const result = outer ? await fn() : await warningsContext.run(store, async () => fn());
  return { result, warnings: outer ? [] : [...store] };
}

interface TextContent {
  type: "text";
  text: string;
}

const isText = (block: unknown): block is TextContent =>
  typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text" &&
  typeof (block as { text?: unknown }).text === "string";

/**
 * Add `warnings` to a tool response: a successful JSON-object response gets a
 * top-level `warning` field as its first key (joined with any existing one); anything else
 * (error, non-object JSON) gets an extra text block "Upozornění: …".
 */
export function attachToolWarnings<R extends { content?: unknown[]; isError?: boolean }>(
  response: R,
  warnings: readonly string[],
): R {
  if (warnings.length === 0 || !Array.isArray(response.content)) return response;
  const message = warnings.join(" ");
  const [first, ...rest] = response.content;
  if (!response.isError && response.content.length === 1 && isText(first)) {
    let data: unknown;
    try {
      data = JSON.parse(first.text);
    } catch {
      data = undefined;
    }
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      const warning = typeof record.warning === "string" ? `${record.warning} ${message}` : message;
      // First key, so the agent reads it before the (possibly long) data.
      const others = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "warning"));
      return { ...response, content: [{ ...first, text: JSON.stringify({ warning, ...others }) }, ...rest] };
    }
  }
  return { ...response, content: [...response.content, { type: "text", text: `Upozornění: ${message}` }] };
}
