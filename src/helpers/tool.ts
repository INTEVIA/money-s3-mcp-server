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

import type {
  McpServer,
  RegisteredTool,
  ToolCallback,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";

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
  // update_* — overwrites existing values; document items may be appended,
  // so repeating the call is not guaranteed to be a no-op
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

export interface DefineToolOptions {
  /** Explicit title; derived from the description when omitted. */
  title?: string;
  /** Overrides merged over the preset for the tool's kind. */
  annotations?: Partial<ToolAnnotations>;
}

/**
 * Register a tool via `server.registerTool()` with a title and annotations.
 * Drop-in replacement for the deprecated `server.tool(name, description, shape, cb)`.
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
  return server.registerTool(
    name,
    {
      title,
      description,
      inputSchema,
      annotations: {
        title,
        ...TOOL_ANNOTATIONS[toolKind(name)],
        ...options.annotations,
      },
    },
    handler,
  );
}
