/**
 * Standardized MCP tool response builders and handler wrapper.
 */

import { addToolWarning } from "./warnings.js";
import { getMaxPageSize } from "./pagination.js";

export interface ToolResponse {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: true;
}

/** Default limit of one tool output in characters (#27); MCP_MAX_OUTPUT_CHARS overrides it. */
export const DEFAULT_MAX_OUTPUT_CHARS = 100_000;

/** Current output limit — set once at startup from config (like the max page size). */
let maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS;

/** Set the output limit in characters. Called once from index.ts after config load. */
export function setMaxOutputChars(value: number): void {
  maxOutputChars = value;
}

/** Get the current output limit in characters. */
export function getMaxOutputChars(): number {
  return maxOutputChars;
}

/** Compact JSON (#27): indentation made list outputs tens of percent larger. */
const serialize = (data: unknown): string => JSON.stringify(data) ?? "null";

/**
 * Characters the final response may still add around the data (#39) — e.g. the
 * `warning` field attachToolWarnings() puts in after the handler returned. The
 * data has to fit `maxOutputChars - reserve`.
 */
let reserve = 0;

const fits = (data: unknown): boolean => serialize(data).length <= maxOutputChars - reserve;

/** Rebuilds a response for a smaller budget: `reserveChars` are kept free for what is added later (#39). */
type ResponseRebuilder = (reserveChars: number) => ToolResponse;

const REBUILD = Symbol("rebuildWithReserve");

/** Attach the rebuilder non-enumerably: a spread copy (`{ ...response }`) that changed the response drops it. */
function rebuildable(build: () => ToolResponse): ToolResponse {
  const response = build();
  const rebuild: ResponseRebuilder = (reserveChars) => {
    const previous = reserve;
    reserve = Math.max(0, reserveChars);
    try {
      return rebuildable(build);
    } finally {
      reserve = previous;
    }
  };
  Object.defineProperty(response, REBUILD, { value: rebuild, enumerable: false });
  return response;
}

/**
 * The function that rebuilds `response` (from toolSuccess / toolListResponse)
 * with `reserveChars` kept free, or undefined for any other response (#39).
 */
export function responseRebuilder(response: unknown): ResponseRebuilder | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const rebuild = (response as { [REBUILD]?: unknown })[REBUILD];
  return typeof rebuild === "function" ? (rebuild as ResponseRebuilder) : undefined;
}

/** Total length of the text blocks of a tool response (what the limit is about). */
export function responseLength(response: { content?: unknown[] }): number {
  if (!Array.isArray(response.content)) return 0;
  return response.content.reduce<number>((sum, block) => {
    const text = (block as { text?: unknown } | null)?.text;
    return sum + (typeof text === "string" ? text.length : 0);
  }, 0);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Largest n in [min, max] for which ok(n) holds (ok(min) is assumed, ok monotonic). */
function largestFittingBy(min: number, max: number, ok: (n: number) => boolean): number {
  let lo = min;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Largest n in [min, max] for which build(n) fits the limit (fits(build(min)) is assumed). */
function largestFitting(min: number, max: number, build: (n: number) => unknown): number {
  return largestFittingBy(min, max, (n) => fits(build(n)));
}

/**
 * Shrink an over-limit detail record (#27): cut its top-level arrays (document
 * items, payments, addresses …), the largest first, until the record fits, and
 * add `outputTruncated` saying how many entries of which array were left out.
 * The notice lives under its own key because records have their own `message`.
 * `wrap` puts the record into the envelope it is returned in (a list response,
 * #39), so the whole output — not only the record — is checked against the limit.
 * A record with no array to cut is returned whole, even over the limit: this is
 * the one documented exception from MCP_MAX_OUTPUT_CHARS (decision on #39).
 */
function truncateRecord(
  record: Record<string, unknown>,
  hint?: string,
  wrap: (record: Record<string, unknown>) => unknown = (r) => r,
): Record<string, unknown> {
  const fitsWrapped = (candidate: Record<string, unknown>) => fits(wrap(candidate));
  const arrays = Object.keys(record)
    .filter((key) => Array.isArray(record[key]) && (record[key] as unknown[]).length > 0)
    .sort((a, b) => serialize(record[b]).length - serialize(record[a]).length);
  if (arrays.length === 0) return record;

  const fields: Record<string, { returnedCount: number; totalCount: number }> = {};
  const notice = () => {
    const parts = Object.entries(fields).map(
      ([key, f]) => `${key}: ${f.returnedCount} z ${f.totalCount} (vynecháno ${f.totalCount - f.returnedCount})`,
    );
    return {
      message:
        `Výstup zkrácen na limit ${maxOutputChars} znaků (MCP_MAX_OUTPUT_CHARS) — vynechány položky polí ${parts.join(", ")}. ` +
        (hint ?? "Data jsou neúplná; zbylé položky dohledej užším dotazem (např. list_* s filtrem)."),
      fields,
    };
  };
  let result: Record<string, unknown> = { ...record };
  for (const key of arrays) {
    const full = record[key] as unknown[];
    const build = (n: number) => {
      fields[key] = { returnedCount: n, totalCount: full.length };
      return { ...result, [key]: full.slice(0, n), outputTruncated: notice() };
    };
    if (fitsWrapped(build(full.length))) {
      delete fields[key];
      continue;
    }
    const n = fitsWrapped(build(0)) ? largestFittingBy(0, full.length, (count) => fitsWrapped(build(count))) : 0;
    result = build(n);
    delete result.outputTruncated;
    if (fitsWrapped({ ...result, outputTruncated: notice() })) break;
  }
  return Object.keys(fields).length > 0 ? { ...result, outputTruncated: notice() } : record;
}

/**
 * Return a successful tool response with JSON data. Output over the
 * MCP_MAX_OUTPUT_CHARS limit (#27) is shrunk: a detail record (get_*) loses
 * entries of its arrays (`items` …) with an `outputTruncated` notice; anything
 * else is returned as it is. `options.truncationHint` replaces the generic
 * "how to get the rest" sentence of that notice (e.g. document detail, #20).
 * The response can be rebuilt for a smaller budget (responseRebuilder(), #39).
 */
export function toolSuccess(data: unknown, options?: { truncationHint?: string }): ToolResponse {
  return rebuildable(() => {
    const output = isPlainObject(data) && !fits(data) ? truncateRecord(data, options?.truncationHint) : data;
    return { content: [{ type: "text", text: serialize(output) }] };
  });
}

/** Plain success response without the size check (list responses truncate themselves). */
function textResponse(data: unknown): ToolResponse {
  return { content: [{ type: "text", text: serialize(data) }] };
}

/** Return an error tool response with a human-readable message. */
export function toolError(message: string): ToolResponse {
  return {
    content: [{ type: "text", text: `Chyba: ${message}` }],
    isError: true,
  };
}

/**
 * Below this `nextPage.pageSize` the message also offers starting over with a
 * smaller pageSize (#39): continuing exactly after an odd offset can force
 * paging by one or two records.
 */
export const SMALL_NEXT_PAGE_SIZE = 5;

/**
 * Page/pageSize that continue right after the first `offset` records (#27):
 * the largest page size up to `returnedCount` that divides `offset`, so the
 * page boundary lands exactly behind the last returned record.
 */
function continuation(offset: number, returnedCount: number): { page: number; pageSize: number } {
  let pageSize = Math.max(1, returnedCount);
  while (offset % pageSize !== 0) pageSize--;
  return { page: offset / pageSize + 1, pageSize };
}

/**
 * Format a list response with pagination info; `extra` fields (e.g. a message) are appended.
 *
 * Output over the MCP_MAX_OUTPUT_CHARS limit (#27) keeps only as many leading
 * items as fit (at least one; a single over-limit item has its own arrays cut)
 * and adds `truncated: true`, `returnedCount`, `message` and `nextPage`
 * — the page/pageSize that continue right after the last returned item, so no
 * record is skipped. `hasNextPage` is then true: the omitted items still wait.
 * The whole response (envelope incl. notice) is held to the limit (#39); when
 * `nextPage.pageSize` comes out small (offset not divisible by a larger size),
 * the message also suggests starting again from page 1 with a smaller pageSize.
 */
export function toolListResponse(
  items: unknown[],
  totalCount: number,
  page: number,
  pageSize: number,
  extra?: Record<string, unknown>,
): ToolResponse {
  // The request was clamped to MAX_PAGE_SIZE (toPaginationArgs); report the page it really asked for.
  const effectivePageSize = Math.min(pageSize, getMaxPageSize());
  if (pageSize > effectivePageSize) {
    // Never silently (#77): an agent could take the shorter page for the whole list.
    addToolWarning(
      `pageSize ${pageSize} je víc než maximum serveru (MAX_PAGE_SIZE = ${effectivePageSize}) – stránka má nejvýše ` +
        `${effectivePageSize} záznamů. Další záznamy načti přes page (viz hasNextPage / totalPages).`,
    );
  }
  const totalPages = Math.ceil(totalCount / effectivePageSize) || 1;
  const base = {
    totalCount,
    page,
    pageSize: effectivePageSize,
    totalPages,
    hasNextPage: page < totalPages,
    ...extra,
  };
  return rebuildable(() => listResponse(items, base, page, effectivePageSize, extra));
}

function listResponse(
  items: unknown[],
  base: Record<string, unknown>,
  page: number,
  effectivePageSize: number,
  extra?: Record<string, unknown>,
): ToolResponse {
  const full = { items, ...base };
  if (fits(full) || items.length === 0) return textResponse(full);

  const offset = (page - 1) * effectivePageSize;
  const build = (list: unknown[]) => {
    const next = continuation(offset + list.length, list.length);
    const restart =
      next.pageSize < SMALL_NEXT_PAGE_SIZE && next.pageSize < list.length
        ? ` Pokračování navazuje jen po ${next.pageSize} ${next.pageSize === 1 ? "záznamu" : "záznamech"}; ` +
          `pohodlnější je začít znovu od page=1 s pageSize=${list.length} (nebo menším), nebo zpřesnit filtr.`
        : "";
    const notice = {
      truncated: true,
      returnedCount: list.length,
      hasNextPage: true,
      nextPage: next,
      message:
        `Výstup zkrácen na ${list.length} z ${items.length} položek stránky (limit ${maxOutputChars} znaků, MCP_MAX_OUTPUT_CHARS). ` +
        `Pokračuj voláním s page=${next.page} a pageSize=${next.pageSize}, nebo zmenši pageSize či zpřesni filtr.` +
        restart +
        (typeof extra?.message === "string" ? ` ${extra.message}` : ""),
    };
    return { items: list, ...base, ...notice };
  };
  const n = largestFitting(1, items.length - 1, (count) => build(items.slice(0, count)));
  if (n > 1 || fits(build(items.slice(0, 1)))) return textResponse(build(items.slice(0, n)));
  // A single over-limit item: cut its arrays against the whole envelope (#39).
  const first = isPlainObject(items[0]) ? truncateRecord(items[0], undefined, (rec) => build([rec])) : items[0];
  const list = [first];
  return textResponse(build(list));
}

/**
 * Format a mutation result response.
 *
 * On TIMEOUT / UNKNOWN the write is queued but unverified: the error text
 * (GUID + "do not resend" warning from import-poller) is followed by a JSON
 * block with the GUID, the last state and stateInfo Money S3 reported and the
 * `extra` fields (agendaGuid, the record a delete_* targeted, …) so the agent
 * still knows exactly which write is pending (#26).
 *
 * On ERROR the same JSON block (guid, state, stateInfo + `extra`) follows the
 * "Import selhal" line, so a failed write still names its agenda and a failed
 * delete_* the record it targeted (#36).
 *
 * The write's own identification (guid, state, …) is always spread after
 * `extra`: a colliding key in `extra` can never overwrite it (#36).
 */
export function toolMutationResponse(result: {
  success: boolean;
  state: string;
  stateInfo?: string;
  guid: string;
  lastState?: string;
  lastStateInfo?: string;
  /** Errors / warnings from the Money import report (#75), "[code] text". */
  messages?: string[];
  /** Per-record summary of the Money import report (#75). */
  report?: Array<Record<string, unknown>>;
}, extra?: Record<string, unknown>): ToolResponse {
  const reportFields = {
    ...(result.messages !== undefined && result.messages.length > 0 ? { moneyMessages: result.messages } : {}),
    ...(result.report !== undefined ? { moneyReport: result.report } : {}),
  };
  if (!result.success) {
    if (result.state === "TIMEOUT" || result.state === "UNKNOWN") {
      // Not a failure: the write is queued and may still be applied later.
      const message =
        result.stateInfo ?? `Stav importu ${result.guid} se nepodařilo ověřit. NEPOSÍLEJ zápis znovu.`;
      const details = {
        ...extra,
        guid: result.guid,
        state: result.state,
        ...(result.lastState !== undefined ? { lastState: result.lastState } : {}),
        ...(result.lastStateInfo !== undefined ? { lastStateInfo: result.lastStateInfo } : {}),
      };
      return toolError(`${message}\n\n${JSON.stringify(details, null, 2)}`);
    }
    const details = {
      ...extra,
      guid: result.guid,
      state: result.state,
      ...(result.stateInfo !== undefined ? { stateInfo: result.stateInfo } : {}),
      ...reportFields,
    };
    // The report names the real reason; stateInfo only says "viz výstupní zpráva".
    const reason = result.messages !== undefined && result.messages.length > 0
      ? `Money S3 hlásí:\n- ${result.messages.join("\n- ")}`
      : (result.stateInfo ?? "Neznámá chyba");
    return toolError(
      `Import selhal (${result.state}): ${reason}\n\n${JSON.stringify(details, null, 2)}`,
    );
  }
  return toolSuccess({
    ...extra,
    success: true,
    state: result.state,
    stateInfo: result.stateInfo,
    ...reportFields,
    guid: result.guid,
  });
}

/**
 * Wrap a tool handler with standardised error handling.
 * Eliminates duplicated try/catch blocks across all tools.
 */
export function withErrorHandler<T>(
  handler: (params: T) => Promise<ToolResponse>,
): (params: T) => Promise<ToolResponse> {
  return async (params: T) => {
    try {
      return await handler(params);
    } catch (error) {
      return toolError(
        error instanceof Error ? error.message : "Neznámá chyba",
      );
    }
  };
}
