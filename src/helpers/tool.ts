/**
 * Tool registration through the MCP SDK `registerTool()` API.
 *
 * Every tool gets a human-readable `title` and MCP tool annotations
 * (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so that
 * clients can tell reads from writes and deletes — e.g. auto-approve `list_*`
 * but always ask before `delete_*`.
 *
 * Annotations are derived from the tool name prefix (the project naming
 * convention, see CLAUDE.md). A tool whose name does not match a known prefix
 * is rejected at registration time, so a new tool cannot silently ship without
 * a classification.
 *
 * Annotation presets adapted from hlebtkachenko/moneys3-mcp, MIT.
 */

import { isoDateStrings } from "./date-format.js";
import type {
  McpServer,
  RegisteredTool,
  ToolCallback,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import { withDefinitionShortcut } from "./definition-xml-transfer.js";
import {
  readTreeForWriteTool,
  rejectUnknownKeys,
  runWithUnchangeableFields,
  unchangeableFieldsOf,
  type ReadTree,
} from "./unknown-keys.js";
import { runWithCallSignal, signalFromToolArgs } from "./cancellation.js";
import { nonBlankStrings } from "./update-guard.js";
import { boundedInputLengths } from "./input-limits.js";
import { attachToolWarnings, collectToolWarnings } from "./warnings.js";
import { getMaxOutputChars, responseLength, responseRebuilder } from "./response.js";

type WarnableResponse = { content?: unknown[]; isError?: boolean };

/**
 * Attach the call's warnings without letting them push the output over
 * MCP_MAX_OUTPUT_CHARS (#39): a response from toolSuccess / toolListResponse is
 * rebuilt with the overflow kept free (a few rounds, the warning's size depends
 * only slightly on the data). Other responses (errors, hand-made ones) get the
 * warning as they are.
 */
export function attachWarningsWithinLimit(result: WarnableResponse, warnings: readonly string[]): WarnableResponse {
  let response = attachToolWarnings(result, warnings);
  const rebuild = responseRebuilder(result);
  if (!rebuild || warnings.length === 0) return response;
  const limit = getMaxOutputChars();
  let reserveChars = 0;
  for (let round = 0; round < 3; round++) {
    const over = responseLength(response) - limit;
    if (over <= 0) break;
    reserveChars += over;
    response = attachToolWarnings(rebuild(reserveChars), warnings);
  }
  return response;
}

/** Read tree of delete_ tools: nothing of a read tool is handled, every unknown key is refused (#52). */
const NO_READ_TREE: ReadTree = new Map();

/** Appended to every update_* description (#53, #54). */
export const UPDATE_COPY_NOTE =
  " Záznam z get_* lze předat celý: pole jen ke čtení se vynechají, pole, která update nezapisuje (např. numericalSerie), " +
  "se porovnají s uloženým záznamem – shoda se vynechá, rozdíl je chyba; id/year/guid kopie musí patřit záznamu nalezenému klíčem. Hodnota null znamená „nezadáno“ – pole nesmaže.";

/** Appended to the description of every create_* with a `documentNumber` parameter (#64, decision 19). */
export const CREATE_NUMBER_NOTE =
  " Doklad se zapíše do cílového účetního roku: year, jinak rok data dokladu (účetního případu, vystavení, DUZP), " +
  "jinak aktuální účetní rok – rok se do Money posílá vždy (bez něj by Money zapsalo do aktuálního roku). " +
  "Zadané číslo dokladu (documentNumber) se před zápisem ověří: existuje-li v roce dokladu, zápis se odmítne a nic se neodešle – " +
  "číslo vynech (Money přidělí nové z číselné řady), nebo zadej jiné. Kdyby Money přesto existující doklad přepsalo, " +
  "odpověď je chyba „PŘEPSALO existující“.";

/** What a tool does to the Money S3 data (or to the server state). */
export type ToolKind = "read" | "create" | "update" | "delete" | "session";

/**
 * Annotation presets. Money S3 is a closed system (one accounting database),
 * hence `openWorldHint: false` everywhere. Hints are conservative: a write is
 * only marked idempotent when repeating it provably has no further effect.
 */
export const TOOL_ANNOTATIONS: Readonly<Record<ToolKind, ToolAnnotations>> = {
  // list_*, get_*, check_* — never modify anything
  read: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // create_* — adds a record; calling twice creates two records
  create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  // update_* — overwrites existing values; document items, when sent, replace
  // the whole item list (spec §8a), they are never appended. Still not marked
  // idempotent: each call is a new asynchronous import and Money recalculates
  // the record, so repeating it is not guaranteed to be a no-op
  update: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  // delete_* — removes a record
  delete: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  // switch_agenda — changes the server-side context only, never Money S3 data
  session: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const PREFIX_KINDS: ReadonlyArray<readonly [string, ToolKind]> = [
  ["list_", "read"],
  ["get_", "read"],
  ["check_", "read"],
  ["create_", "create"],
  ["update_", "update"],
  ["delete_", "delete"],
  ["switch_", "session"],
];

/** Classify a tool by its name prefix; throws for an unknown prefix. */
export function toolKind(name: string): ToolKind {
  for (const [prefix, kind] of PREFIX_KINDS) {
    if (name.startsWith(prefix)) {
      return kind;
    }
  }
  throw new Error(
    `Nástroj "${name}" nemá známý prefix (${PREFIX_KINDS.map(([p]) => p).join(", ")}) — ` +
      "nelze určit MCP anotace.",
  );
}

// Phrases after which the rest of the first sentence is detail, not title
const TITLE_CUTS = [" s filtrováním", " s filtrování", " podle ", " dle ", ", ", " — "];

/**
 * Derive a short Czech title from the tool description, e.g.
 * "Vypíše vydané faktury s filtrováním dle data…" → "Vypíše vydané faktury".
 * Short parenthesised qualifiers that tell sibling tools apart are kept
 * ("(podvojné účetnictví)", "(příjemky)"); explanatory ones are dropped
 * ("(ISO kódy, země, kurzy)", "(identifikace dle zkratky)").
 */
export function deriveTitle(description: string): string {
  let title = description.trim();
  const sentenceEnd = title.indexOf(". ");
  if (sentenceEnd > 0) {
    title = title.slice(0, sentenceEnd);
  }
  title = title.replace(/\s*\(([^()]*)\)/g, (match, inner: string) =>
    inner.length <= 30 && !/,|\bdle\b|\bpodle\b|identifikace/.test(inner) ? match : "",
  );
  for (const cut of TITLE_CUTS) {
    const at = title.indexOf(cut);
    if (at > 0 && !isInsideParens(title, at)) {
      title = title.slice(0, at);
    }
  }
  return title.replace(/[.:;,]+$/, "").trim();
}

function isInsideParens(text: string, index: number): boolean {
  const before = text.slice(0, index);
  return before.lastIndexOf("(") > before.lastIndexOf(")");
}

/** Anything that can pin the agenda for one tool call (MoneyS3Client). */
export interface AgendaPinner {
  runWithPinnedAgenda<T>(fn: () => T): T;
}

const agendaPinners = new WeakMap<object, AgendaPinner>();

/**
 * Make every tool later registered on `server` through defineTool() run its
 * whole call with the agenda pinned (#25): the agenda is read once when the
 * call starts and all its requests go there, even if switch_agenda runs
 * concurrently in the same session. Session tools (switch_agenda) are not
 * pinned — they change the agenda. Call before registering the tools.
 */
export function pinAgendaPerToolCall(server: McpServer, pinner: AgendaPinner): void {
  agendaPinners.set(server, pinner);
}

export interface DefineToolOptions {
  /** Explicit title; derived from the description when omitted. */
  title?: string;
  /** Overrides merged over the preset for the tool's kind. */
  annotations?: Partial<ToolAnnotations>;
}

/**
 * Register a tool via `server.registerTool()` with a title and annotations.
 * Drop-in replacement for the deprecated `server.tool(name, description, shape, cb)`.
 * Create/update tools whose mutation takes an XML transfer definition also get
 * the optional `definitionShortcut` parameter (see definition-xml-transfer.ts).
 * Every string parameter of an update tool gets `.min(1)` (nonBlankStrings, #28).
 * Every list and string parameter of every tool is capped (boundedInputLengths,
 * #65): at most MAX_INPUT_LIST_ITEMS elements / MAX_INPUT_STRING_LENGTH
 * characters, refused before the contents are validated.
 * Create/update tools refuse unknown keys at every level of their arguments;
 * of the keys their read tool returns at that same level, read-only and empty
 * values are dropped, references are mapped onto parameters and other writable
 * data is refused on create_*, compared with the stored record on update_*
 * (rejectUnknownKeys, #46, #50, #54). Delete tools refuse unknown
 * keys too, without any read keys handled (#52).
 */
export function defineTool<Shape extends ZodRawShape>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: Shape,
  handler: ToolCallback<Shape>,
  options: DefineToolOptions = {},
): RegisteredTool {
  const title = options.title ?? deriveTitle(description);
  const kind = toolKind(name);
  // update_ tools refuse blank strings already in their inputSchema (#28)
  const shape = kind === "update" ? nonBlankStrings(inputSchema) : inputSchema;
  // update_ tools say how data copied from get_* and null values are handled (#53, #54)
  const fullDescription =
    kind === "update"
      ? `${description}${UPDATE_COPY_NOTE}`
      : kind === "create" && "documentNumber" in shape
        ? `${description}${CREATE_NUMBER_NOTE}`
        : description;
  // create_/update_ tools get the optional definitionShortcut parameter (#3)
  const withShortcut = withDefinitionShortcut(name, fullDescription, shape, handler);
  // every list and string of every tool has a length cap, refused before its
  // contents are validated (#65; defence in depth after zod 4, #66)
  // date parameters ("YYYY-MM-DD" in their description) refuse other formats with a Czech message (#77)
  const parts = { ...withShortcut, inputSchema: boundedInputLengths(isoDateStrings(withShortcut.inputSchema)) };
  // create_/update_ tools refuse unknown (mistyped) keys instead of dropping them (#46);
  // delete_ tools too, with an empty read tree — nothing of get_* is copied into
  // a delete, and a dropped `yaer` would delete the record of the current year (#52)
  const registeredSchema =
    kind === "create" || kind === "update"
      ? rejectUnknownKeys(parts.inputSchema, readTreeForWriteTool(name), name)
      : kind === "delete"
        ? rejectUnknownKeys(parts.inputSchema, NO_READ_TREE, name)
        : parts.inputSchema;
  const pinner = kind === "session" ? undefined : agendaPinners.get(server);
  const run = parts.handler as (...a: unknown[]) => unknown;
  const pinnedRun = pinner ? (...args: unknown[]) => pinner.runWithPinnedAgenda(() => run(...args)) : run;
  // update_ tools: fields from get_* the update cannot write travel with the
  // parsed arguments to executeGuardedUpdate(), which compares them with the
  // stored record (decision 17, #54)
  const pinned =
    kind === "update"
      ? (...args: unknown[]) => runWithUnchangeableFields(name, unchangeableFieldsOf(args[0]), () => pinnedRun(...args))
      : pinnedRun;
  // Warnings recorded below the handler (e.g. incomplete data after the
  // last-resort legislation retry, #30) end up in the tool response.
  // The call's abort signal (client cancel, session closed) reaches the write
  // path, which refuses to send a mutation of a cancelled call (#47).
  const callback = (async (...args: unknown[]) => {
    const { result, warnings } = await collectToolWarnings(() =>
      runWithCallSignal(signalFromToolArgs(args), () => pinned(...args)),
    );
    return attachWarningsWithinLimit(result as WarnableResponse, warnings);
  }) as unknown as typeof parts.handler;
  return server.registerTool(
    name,
    {
      title,
      description: parts.description,
      inputSchema: registeredSchema as unknown as typeof parts.inputSchema,
      annotations: {
        title,
        ...TOOL_ANNOTATIONS[kind],
        ...options.annotations,
      },
    },
    callback,
  );
}
