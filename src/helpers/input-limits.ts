/**
 * Length caps on every list and string of every tool input (#65, decision 20).
 *
 * Introduced against zod 3's GHSA-mrhx-c7xc-m3w5 ("Zod can exhaust memory
 * while validating oversized constrained collections"); zod 4.6.7 (#66) fixed
 * it, the caps stay as a defence in depth and as documented limits in
 * `inputSchema`. defineTool() runs every tool's input shape through
 * boundedInputLengths():
 *
 * - every list gets `.max(MAX_INPUT_LIST_ITEMS)` (an existing maximum is
 *   kept) and every string `.max(MAX_INPUT_STRING_LENGTH)` (an existing
 *   maximum is kept), so the agent sees `maxItems` / `maxLength` in
 *   `inputSchema`,
 * - the capped schemas refuse an oversized value BEFORE anything inside it is
 *   validated, with a single Czech issue (a run hook, see zod-tree.ts;
 *   isBounded() tells them).
 *
 * The Money S3 schema (docs/schema.graphql) declares no length limits; the
 * caps are well above anything a real document or codebook needs (Money S3
 * documents have nowhere near 1 000 items, text fields are far shorter than
 * 10 000 characters). A parameter that legitimately needs more must declare its
 * own, documented `.max()` — boundedInputLengths() keeps it.
 */

import type { ZodArray, ZodString } from "zod";
import { hookRun, hookTags, kindOf, mapChildren, mapShape, maxLengthOf, type RawShape, type RunHook, type Schema } from "./zod-tree.js";

/** Maximum number of elements of any list parameter (document items, prices, …). */
export const MAX_INPUT_LIST_ITEMS = 1000;

/** Maximum length of any string parameter (characters). */
export const MAX_INPUT_STRING_LENGTH = 10_000;

/** Czech message of the list cap. */
export function listTooLongMessage(max: number): string {
  return `Seznam smí mít nejvýš ${max} položek — nic se neodeslalo. Rozděl zápis na menší části.`;
}

/** Czech message of the string cap. */
export function stringTooLongMessage(max: number): string {
  return `Text smí mít nejvýš ${max} znaků — nic se neodeslalo.`;
}

const BOUNDED = "bounded";

/** Was the schema capped by boundedInputLengths() (it refuses an oversized value at once)? */
export function isBounded(schema: Schema): boolean {
  return hookTags(schema).includes(BOUNDED);
}

/**
 * Refuse a value longer than `limit` with a single issue, before anything else
 * of the schema (elements of a list, other checks of a string) runs on it.
 */
function refuseOversized(schema: Schema, origin: "array" | "string", limit: number, message: string): Schema {
  const hook: RunHook = (payload, ctx, run) => {
    const value = payload.value;
    const length = origin === "array" ? (Array.isArray(value) ? value.length : -1) : typeof value === "string" ? value.length : -1;
    if (length > limit) {
      payload.issues.push({ code: "too_big", origin, maximum: limit, inclusive: true, input: value, message });
      return payload;
    }
    return run(payload, ctx);
  };
  hook.tag = BOUNDED;
  return hookRun(schema, hook);
}

/**
 * The shape with every list and string capped (recursively — optional /
 * nullable / default wrappers, lists, nested objects, pipes, unions).
 * Applied by defineTool() to every tool; descriptions are kept.
 */
export function boundedInputLengths<Shape extends RawShape>(shape: Shape): Shape {
  return mapShape(shape, bounded);
}

function bounded(schema: Schema): Schema {
  if (isBounded(schema)) return schema;
  const kind = kindOf(schema);
  if (kind === "string") {
    const own = maxLengthOf(schema);
    // An own lower maximum is checked as before (its own message); the cap is
    // refused at once — values up to it go through the normal checks.
    const string = schema as unknown as ZodString;
    const capped = own === null ? string.max(MAX_INPUT_STRING_LENGTH, stringTooLongMessage(MAX_INPUT_STRING_LENGTH)) : string.clone();
    const limit = Math.max(own ?? 0, MAX_INPUT_STRING_LENGTH);
    return refuseOversized(capped, "string", limit, stringTooLongMessage(limit));
  }
  if (kind === "array") {
    const own = maxLengthOf(schema);
    const withElement = mapChildren(schema, bounded) as unknown as ZodArray;
    const limit = own ?? MAX_INPUT_LIST_ITEMS;
    const capped = own === null ? withElement.max(limit, listTooLongMessage(limit)) : withElement.clone();
    return refuseOversized(capped, "array", limit, listTooLongMessage(limit));
  }
  return mapChildren(schema, bounded);
}
