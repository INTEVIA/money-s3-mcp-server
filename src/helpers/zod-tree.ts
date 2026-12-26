/**
 * Walking and rebuilding zod 4 schemas (#66).
 *
 * defineTool() rewrites every tool's input shape several times (date formats,
 * blank strings, length caps, strict objects). zod 4 keeps a schema's parts in
 * `_zod.def` (`type` names the kind); a changed part is put into a clone of
 * the schema (`clone(def, { parent: true })`): the clone keeps the description
 * and other metadata of the original, its JSON Schema follows the new def.
 */

import { z } from "zod";

// A missing required value keeps zod 3's short message ("Required at type"):
// zod 4 says "Invalid input: expected string, received undefined" or, for an
// enum, lists every option — agents (and the recorded Money sessions, #78)
// know the short form. Other messages are zod 4's.
z.config({
  customError: (issue) => (issue.input === undefined && (issue.code === "invalid_type" || issue.code === "invalid_value") ? "Required" : undefined),
});

export type Schema = z.core.$ZodType;
export type RawShape = Readonly<Record<string, Schema>>;

/** Wrappers whose only child is `def.innerType`. */
const INNER_TYPE_WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "readonly", "catch", "nonoptional"]);

interface AnyDef {
  type: string;
  innerType?: Schema;
  element?: Schema;
  shape?: RawShape;
  in?: Schema;
  out?: Schema;
  options?: readonly Schema[];
  checks?: ReadonlyArray<{ _zod: { def: Record<string, unknown> } }>;
  [key: string]: unknown;
}

export function defOf(schema: Schema): AnyDef {
  return (schema as unknown as { _zod: { def: AnyDef } })._zod.def;
}

/** The kind of a schema (`string`, `object`, `array`, `optional`, `pipe`, …). */
export function kindOf(schema: Schema): string {
  return defOf(schema).type;
}

/** A clone of `schema` with parts of its def replaced (metadata and run hooks kept). */
export function rebuild<T extends Schema>(schema: T, patch: Partial<AnyDef>): T {
  const next = (schema as unknown as { clone(def: unknown, params: { parent: boolean }): T }).clone(
    { ...defOf(schema), ...patch },
    { parent: true },
  );
  for (const hook of HOOKS.get(schema) ?? []) hookRun(next, hook);
  return next;
}

/** The description of a schema (zod 4 keeps it in the global registry). */
export function descriptionOf(schema: Schema): string | undefined {
  return z.globalRegistry.get(schema)?.description;
}

/** Is it a wrapper with one inner schema (optional / nullable / default / …)? */
export function isInnerWrapper(schema: Schema): boolean {
  return INNER_TYPE_WRAPPERS.has(kindOf(schema));
}

/** A `z.preprocess()` pipe: `in` is the transform, the schema is `out`. */
export function isPreprocess(schema: Schema): boolean {
  const def = defOf(schema);
  return def.type === "pipe" && def.in !== undefined && kindOf(def.in) === "transform";
}

/** The schema a pipe validates its input with (`in`, or `out` of a preprocess). */
export function pipeTarget(schema: Schema): Schema {
  const def = defOf(schema);
  return (isPreprocess(schema) ? def.out : def.in) as Schema;
}

/** The pipe with its validating schema replaced. */
export function withPipeTarget(schema: Schema, target: Schema): Schema {
  return isPreprocess(schema) ? rebuild(schema, { out: target }) : rebuild(schema, { in: target });
}

/** The shape of an object schema. */
export function shapeOf(schema: Schema): RawShape {
  return defOf(schema).shape as RawShape;
}

/** Checks of a string / array schema by their kind (`max_length`, `min_length`, `string_format`, …). */
export function checksOf(schema: Schema): Array<Record<string, unknown>> {
  return (defOf(schema).checks ?? []).map((c) => c._zod.def);
}

/** The own maximum length of a string / array (null without one). */
export function maxLengthOf(schema: Schema): number | null {
  const max = checksOf(schema)
    .filter((c) => c.check === "max_length")
    .map((c) => c.maximum as number);
  return max.length > 0 ? Math.min(...max) : null;
}

/** The own minimum length of a string / array (null without one). */
export function minLengthOf(schema: Schema): number | null {
  const min = checksOf(schema)
    .filter((c) => c.check === "min_length")
    .map((c) => c.minimum as number);
  return min.length > 0 ? Math.max(...min) : null;
}

/**
 * A schema with every child mapped by `child` (wrapper inner type, list
 * element, object property, the validating side of a pipe, union options);
 * the same instance when nothing changed. Other kinds are returned as they are.
 */
export function mapChildren(schema: Schema, child: (s: Schema, role: "inner" | "element" | "property" | "pipe" | "option", key?: string) => Schema): Schema {
  const def = defOf(schema);
  if (isInnerWrapper(schema)) {
    const inner = child(def.innerType as Schema, "inner");
    return inner === def.innerType ? schema : rebuild(schema, { innerType: inner });
  }
  switch (def.type) {
    case "array": {
      const element = child(def.element as Schema, "element");
      return element === def.element ? schema : rebuild(schema, { element });
    }
    case "object": {
      const shape = shapeOf(schema);
      const next: Record<string, Schema> = {};
      let changed = false;
      for (const [key, value] of Object.entries(shape)) {
        next[key] = child(value, "property", key);
        if (next[key] !== value) changed = true;
      }
      return changed ? rebuild(schema, { shape: next }) : schema;
    }
    case "pipe": {
      const target = pipeTarget(schema);
      const next = child(target, "pipe");
      return next === target ? schema : withPipeTarget(schema, next);
    }
    case "union": {
      const options = def.options as Schema[];
      const next = options.map((o) => child(o, "option"));
      return next.every((o, i) => o === options[i]) ? schema : rebuild(schema, { options: next });
    }
    default:
      return schema;
  }
}

/** Map every value of a raw shape. */
export function mapShape<Shape extends RawShape>(shape: Shape, fn: (schema: Schema, key: string) => Schema): Shape {
  const out: Record<string, Schema> = {};
  for (const [key, schema] of Object.entries(shape)) out[key] = fn(schema, key);
  return out as unknown as Shape;
}

/** zod 4 parse payload / context (internal API of `_zod.run`). */
export interface ParsePayload {
  value: unknown;
  issues: Array<Record<string, unknown>>;
  aborted?: boolean;
}
type Run = (payload: ParsePayload, ctx: unknown) => ParsePayload | Promise<ParsePayload>;
export type RunHook = ((payload: ParsePayload, ctx: unknown, run: Run) => ParsePayload | Promise<ParsePayload>) & { tag?: string };

/** Hooks installed on each instance (rebuild() installs them on the clone too). */
const HOOKS = new WeakMap<Schema, RunHook[]>();

/** The tags of the hooks installed on a schema. */
export function hookTags(schema: Schema): string[] {
  return (HOOKS.get(schema) ?? []).flatMap((h) => (h.tag ? [h.tag] : []));
}

/**
 * Hook into how a schema instance parses (zod 4 replacement of overriding
 * zod 3's `_parse`): `hook` gets the payload and the original run; whoever
 * parses this instance (a parent object / list, safeParse of the MCP SDK)
 * goes through it. Returns the same instance.
 */
export function hookRun<T extends Schema>(schema: T, hook: RunHook): T {
  const internals = (schema as unknown as { _zod: { run: Run } })._zod;
  const original = internals.run;
  internals.run = (payload, ctx) => hook(payload, ctx, original);
  HOOKS.set(schema, [...(HOOKS.get(schema) ?? []), hook]);
  return schema;
}
