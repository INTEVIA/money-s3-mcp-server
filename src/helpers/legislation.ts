/**
 * Legislation detection for Money S3 agendas.
 *
 * Money S3 supports CZ and SK legislation. Some GraphQL fields are only
 * available for SK agendas (e.g. vatPurpose, vatIdentificationNumberSk,
 * isSimplifiedTaxReceipt) and a few only for CZ agendas (e.g. the
 * employmentCode root query, IEmployee.idReport). Selecting them on an agenda
 * of the other legislation fails with
 *   "Member is available only for 'Sk' legislation" (resp. 'Cz').
 *
 * Restrictions are per (parent type, field) as generated from the schema
 * (helpers/sk-fields.generated.ts): the same field name can be SK-only on one
 * type and valid everywhere on another.
 *
 * Only the SK-only error tells us something about the agenda: it is Czech.
 * That fact is cached per agenda once a retry without SK fields succeeds.
 * A CZ-only error never changes the cache — it is answered with a readable
 * message (root query) or by dropping the nested CZ-only field and retrying.
 */

import {
  Kind,
  parse,
  print,
  visit,
  type ASTNode,
  type DefinitionNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type InlineFragmentNode,
  type OperationDefinitionNode,
} from "graphql";
import {
  ROOT_TYPES,
  SK_ONLY_TYPE_FIELDS as GEN_SK_ONLY,
  CZ_ONLY_TYPE_FIELDS as GEN_CZ_ONLY,
  FIELD_TYPES,
  OTHER_FIELDS,
} from "./sk-fields.generated.js";

export type LegislationType = "CZ" | "SK";

/** Per-agenda legislation cache: agendaGuid → CZ | SK */
const legislationCache = new Map<string, LegislationType>();

/** Global override from env (applies to all agendas). */
let globalOverride: LegislationType | undefined;

export function setGlobalLegislation(value: LegislationType | undefined): void {
  globalOverride = value;
}

export function getLegislation(agendaGuid: string): LegislationType | undefined {
  if (globalOverride) return globalOverride;
  return legislationCache.get(agendaGuid);
}

/** Set (or with `undefined` clear) the cached legislation of an agenda. */
export function setLegislation(agendaGuid: string, value: LegislationType | undefined): void {
  if (value === undefined) legislationCache.delete(agendaGuid);
  else legislationCache.set(agendaGuid, value);
}

export function isSkLegislation(agendaGuid: string): boolean {
  return getLegislation(agendaGuid) === "SK";
}

/**
 * Kind of a legislation error:
 * - `SK_ONLY` — a field is available only for SK legislation → the agenda is CZ
 * - `CZ_ONLY` — a field is available only for CZ legislation → the agenda is SK
 */
export type LegislationErrorKind = "SK_ONLY" | "CZ_ONLY";

/**
 * Money S3 (Hot Chocolate) message: "Member is available only for 'Sk' legislation".
 * Matched strictly so unrelated errors that merely contain the word
 * "legislation" are not mistaken for a legislation mismatch.
 */
const LEGISLATION_ERROR_RE = /\bavailable only for\s+'?(sk|cz)'?\s+legislation\b/i;

function errorMessages(error: unknown): string[] {
  if (error && typeof error === "object" && "response" in error) {
    const resp = (error as { response?: { errors?: Array<{ message?: unknown }> } }).response;
    const messages = resp?.errors
      ?.map((e) => e.message)
      .filter((m): m is string => typeof m === "string");
    if (messages && messages.length > 0) return messages;
  }
  if (error instanceof Error) return [error.message];
  return [];
}

/**
 * Classify a GraphQL error as a legislation mismatch. SK_ONLY wins when a
 * response carries both kinds (the agenda is then CZ and the CZ-only part is a
 * follow-up problem of the same request).
 */
export function classifyLegislationError(error: unknown): LegislationErrorKind | null {
  let kind: LegislationErrorKind | null = null;
  for (const message of errorMessages(error)) {
    const match = LEGISLATION_ERROR_RE.exec(message);
    if (!match) continue;
    if (match[1].toLowerCase() === "sk") return "SK_ONLY";
    kind = "CZ_ONLY";
  }
  return kind;
}

type FieldSets = Readonly<Record<string, ReadonlySet<string>>>;

function toSets(source: Readonly<Record<string, readonly string[] | string>>): FieldSets {
  const out: Record<string, ReadonlySet<string>> = {};
  for (const [type, fields] of Object.entries(source)) {
    out[type] = new Set(typeof fields === "string" ? fields.split(" ") : fields);
  }
  return out;
}

/**
 * (parent type → field names) marked `@legislationDirective(legislationType: SK)`
 * in docs/schema.graphql (generated: helpers/sk-fields.generated.ts).
 * Only these (type, field) pairs are stripped on CZ agendas: the same name on
 * another type (e.g. ICashVoucher.isSimplifiedTaxReceipt,
 * IInternalDocumentPartnerAddress.vatIdentificationNumberSk) is valid on CZ.
 */
export const SK_ONLY_TYPE_FIELDS: FieldSets = toSets(GEN_SK_ONLY);

/** (parent type → field names) marked `@legislationDirective(legislationType: CZ)`. */
export const CZ_ONLY_TYPE_FIELDS: FieldSets = toSets(GEN_CZ_ONLY);

const OTHER_FIELD_SETS: FieldSets = toSets(OTHER_FIELDS);

/** Union of nested (non-root) restricted field names — fallback matching only. */
function nestedNames(sets: FieldSets): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [type, fields] of Object.entries(sets)) {
    if (type === ROOT_TYPES.query || type === ROOT_TYPES.mutation) continue;
    for (const f of fields) names.add(f);
  }
  return names;
}

/**
 * Names of nested SK-only fields on any type. Used only where the parent type
 * cannot be determined (field or fragment type unknown to the generated map)
 * and as the last-resort retry when the API rejects a field the type map
 * considers valid.
 */
export const SK_ONLY_FIELD_NAMES: ReadonlySet<string> = nestedNames(SK_ONLY_TYPE_FIELDS);

/** Names of nested CZ-only fields on any type (fallback matching only). */
export const CZ_ONLY_FIELD_NAMES: ReadonlySet<string> = nestedNames(CZ_ONLY_TYPE_FIELDS);

/**
 * Root queries marked SK-only, with the message returned on a CZ agenda
 * instead of a request. Unlisted SK-only root fields get SK_ONLY_GENERIC_MESSAGE.
 */
export const SK_ONLY_ROOT_FIELDS: ReadonlyMap<string, string> = new Map([
  [
    "vatPurposes",
    "Číselník účelů DPH existuje jen v SK legislativě (agendy se slovenskou legislativou); agenda je česká (CZ).",
  ],
]);

/**
 * Root queries marked CZ-only, with the message returned on an SK agenda
 * instead of a request. Unlisted CZ-only root fields get CZ_ONLY_GENERIC_MESSAGE.
 */
export const CZ_ONLY_ROOT_FIELDS: ReadonlyMap<string, string> = new Map([
  [
    "employmentCode",
    "Číselník kódů zaměstnání (ČSSZ) je v Money S3 dostupný jen pro agendy s českou legislativou (CZ); agenda je slovenská (SK).",
  ],
]);

/** Generic message for a request that fails on CZ-only data on an SK agenda. */
export const CZ_ONLY_GENERIC_MESSAGE =
  "Požadovaná data jsou v Money S3 dostupná jen pro agendy s českou legislativou (CZ); agenda je slovenská (SK).";

/** Generic message for a request that fails on SK-only data on a CZ agenda. */
export const SK_ONLY_GENERIC_MESSAGE =
  "Požadovaná data jsou v Money S3 dostupná jen pro agendy se slovenskou legislativou (SK).";

/**
 * Warning added to a tool response whose data were read with the last-resort
 * stripSkFieldsByName() retry: CZ-valid fields of an SK-only name are missing (#30).
 */
export const INCOMPLETE_DATA_WARNING =
  "Některá pole byla vynechána kvůli legislativě agendy (Money odmítlo pole, které mapa SK polí považuje za platné " +
  "na CZ, a dotaz se zopakoval bez všech polí se SK názvem) — data mohou být neúplná. " +
  "Přegenerujte mapu SK polí (npm run introspect, npm run generate:sk-fields -- docs/schema.graphql).";

/** Parent type whose fields are unknown to the generated map (newer API). */
const UNKNOWN = "\u0000unknown";

function isKnownType(name: string): boolean {
  return name in FIELD_TYPES || name in OTHER_FIELDS || name in GEN_SK_ONLY || name in GEN_CZ_ONLY;
}

/**
 * Remove restricted fields from a parsed document, tracking the parent type of
 * every selected field (AST visit with a type stack over the generated map —
 * the runtime has no full GraphQLSchema, so graphql's TypeInfo cannot be used).
 * A field is removed when its (parent type, name) pair is restricted; under an
 * unknown parent type the name-based `fallbackNames` apply. Fields whose
 * selection ends up empty are removed as well, keeping the document valid.
 */
function stripFields(
  doc: DocumentNode,
  restricted: FieldSets,
  fallbackNames: ReadonlySet<string>,
  emptyMessage: string,
  typeAware = true,
): DocumentNode {
  const stack: string[] = [];
  const top = (): string => stack[stack.length - 1] ?? UNKNOWN;
  const resolve = (name: string): string => (typeAware && isKnownType(name) ? name : UNKNOWN);

  const stripped = visit(doc, {
    OperationDefinition: {
      enter(node) {
        stack.push(resolve(ROOT_TYPES[node.operation]));
      },
      leave(node) {
        stack.pop();
        if (node.selectionSet.selections.length === 0) throw new Error(emptyMessage);
        return undefined;
      },
    },
    FragmentDefinition: {
      enter(node) {
        stack.push(resolve(node.typeCondition.name.value));
      },
      leave() {
        stack.pop();
      },
    },
    InlineFragment: {
      enter(node) {
        stack.push(node.typeCondition ? resolve(node.typeCondition.name.value) : top());
      },
      leave(node) {
        stack.pop();
        return node.selectionSet.selections.length === 0 ? null : undefined;
      },
    },
    Field: {
      // Every path that returns undefined pushes exactly one entry; null
      // (remove) and false (skip subtree) do not, because leave() is then
      // not called for the node.
      enter(node) {
        const parent = top();
        const name = node.name.value;
        if (parent === UNKNOWN) {
          if (fallbackNames.has(name)) return null;
          stack.push(UNKNOWN);
          return undefined;
        }
        if (restricted[parent]?.has(name)) return null;
        const next = FIELD_TYPES[parent]?.[name];
        if (next !== undefined) {
          stack.push(next);
          return undefined;
        }
        // Known field whose subtree cannot hold a restricted field.
        if (name === "__typename" || OTHER_FIELD_SETS[parent]?.has(name)) return false;
        // Field unknown to the generated map (newer API): match names below it.
        if (fallbackNames.has(name)) return null;
        stack.push(UNKNOWN);
        return undefined;
      },
      leave(node: FieldNode) {
        stack.pop();
        return node.selectionSet && node.selectionSet.selections.length === 0 ? null : undefined;
      },
    },
  });
  return removeUnusedVariables(removeDeadFragments(stripped, emptyMessage));
}

const isFragment = (def: DefinitionNode): def is FragmentDefinitionNode => def.kind === Kind.FRAGMENT_DEFINITION;
const isOperation = (def: DefinitionNode): def is OperationDefinitionNode => def.kind === Kind.OPERATION_DEFINITION;
const isEmpty = (node: FieldNode | InlineFragmentNode): boolean =>
  node.selectionSet !== undefined && node.selectionSet.selections.length === 0;

/**
 * Keep the document valid after fields were removed (#30): a fragment left
 * with an empty selection is dropped together with its spreads (which may
 * empty further fields, inline fragments and fragments — repeated until
 * nothing changes), and so is a fragment no operation reaches any more
 * ("Fragment X is never used"). An operation left empty fails with
 * `emptyMessage`. The queries in src/graphql use no named fragments today;
 * this is a safeguard for future ones.
 */
function removeDeadFragments(doc: DocumentNode, emptyMessage: string): DocumentNode {
  let current = doc;
  for (;;) {
    const empty = new Set(
      current.definitions.filter(isFragment).filter((f) => f.selectionSet.selections.length === 0).map((f) => f.name.value),
    );
    if (empty.size === 0) break;
    current = visit(current, {
      FragmentDefinition: (node) => (empty.has(node.name.value) ? null : undefined),
      FragmentSpread: (node) => (empty.has(node.name.value) ? null : undefined),
      Field: { leave: (node) => (isEmpty(node) ? null : undefined) },
      InlineFragment: { leave: (node) => (isEmpty(node) ? null : undefined) },
      OperationDefinition: {
        leave(node) {
          if (node.selectionSet.selections.length === 0) throw new Error(emptyMessage);
          return undefined;
        },
      },
    });
  }

  const fragments = new Map(current.definitions.filter(isFragment).map((f) => [f.name.value, f]));
  const reachable = new Set<string>();
  const walk = (node: ASTNode): void => {
    visit(node, {
      FragmentSpread(spread) {
        const name = spread.name.value;
        if (reachable.has(name)) return;
        reachable.add(name);
        const fragment = fragments.get(name);
        if (fragment) walk(fragment);
      },
    });
  };
  for (const op of current.definitions.filter(isOperation)) walk(op);
  if ([...fragments.keys()].every((name) => reachable.has(name))) return current;
  return {
    ...current,
    definitions: current.definitions.filter((d) => !isFragment(d) || reachable.has(d.name.value)),
  };
}

/** Names of the variables an operation uses (directly or through its fragments). */
function usedVariables(op: OperationDefinitionNode, fragments: ReadonlyMap<string, FragmentDefinitionNode>): Set<string> {
  const used = new Set<string>();
  const seen = new Set<string>();
  const walk = (node: ASTNode): void => {
    visit(node, {
      VariableDefinition: () => false,
      Variable(variable) {
        used.add(variable.name.value);
      },
      FragmentSpread(spread) {
        const name = spread.name.value;
        if (seen.has(name)) return;
        seen.add(name);
        const fragment = fragments.get(name);
        if (fragment) walk(fragment);
      },
    });
  };
  walk(op);
  return used;
}

/**
 * Drop variable definitions no longer used after stripping (#30): a removed
 * field may have been the only user of `$x`, and Money would then reject the
 * retry with "Variable $x is never used". The matching keys are dropped from
 * the request variables by pruneVariables().
 */
function removeUnusedVariables(doc: DocumentNode): DocumentNode {
  const fragments = new Map(doc.definitions.filter(isFragment).map((f) => [f.name.value, f]));
  let changed = false;
  const definitions = doc.definitions.map((def) => {
    if (!isOperation(def) || !def.variableDefinitions?.length) return def;
    const used = usedVariables(def, fragments);
    const kept = def.variableDefinitions.filter((v) => used.has(v.variable.name.value));
    if (kept.length === def.variableDefinitions.length) return def;
    changed = true;
    return { ...def, variableDefinitions: kept };
  });
  return changed ? { ...doc, definitions } : doc;
}

function declaredVariables(query: string): Set<string> {
  const names = new Set<string>();
  for (const def of parse(query).definitions) {
    if (!isOperation(def)) continue;
    for (const v of def.variableDefinitions ?? []) names.add(v.variable.name.value);
  }
  return names;
}

/**
 * Variables for a stripped document (#30): keys whose variable the original
 * document declared but the stripped one no longer does are left out; any
 * other key is kept as it was.
 */
export function pruneVariables(
  originalQuery: string,
  strippedQuery: string,
  variables: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!variables) return variables;
  const before = declaredVariables(originalQuery);
  const after = declaredVariables(strippedQuery);
  const removed = [...before].filter((name) => !after.has(name) && name in variables);
  if (removed.length === 0) return variables;
  return Object.fromEntries(Object.entries(variables).filter(([key]) => !removed.includes(key)));
}

/** Remove the named fields regardless of their parent type (last resort). */
function stripFieldsByName(doc: DocumentNode, names: ReadonlySet<string>, emptyMessage: string): DocumentNode {
  return stripFields(doc, {}, names, emptyMessage, false);
}

/**
 * Remove SK-only (type, field) pairs from a GraphQL document for a CZ agenda.
 * Fields of the same name that are valid on CZ (e.g.
 * ICashVoucher.isSimplifiedTaxReceipt) are kept. Throws a readable Czech error
 * if nothing would be left of the operation.
 */
export function stripSkFields(query: string): string {
  return print(stripFields(parse(query), SK_ONLY_TYPE_FIELDS, SK_ONLY_FIELD_NAMES, SK_ONLY_GENERIC_MESSAGE));
}

/**
 * Last-resort variant of stripSkFields: removes every field whose name is
 * SK-only on any type. Used only when the API still rejects an SK field after
 * the type-aware stripping (i.e. the generated map is out of date). It may drop
 * fields valid on CZ too (e.g. ICashVoucher.isSimplifiedTaxReceipt), so the
 * client adds INCOMPLETE_DATA_WARNING to the tool response (#30).
 */
export function stripSkFieldsByName(query: string): string {
  return print(stripFieldsByName(parse(query), SK_ONLY_FIELD_NAMES, SK_ONLY_GENERIC_MESSAGE));
}

/**
 * Mirror of stripSkFields for SK agendas: drops nested CZ-only (type, field)
 * pairs (e.g. IEmployee.idReport; the nested
 * IEmploymentRelationshipTimePeriod.employmentCode stays).
 * Root CZ-only queries are not stripped — see czOnlyRootMessage().
 */
export function stripCzFields(query: string): string {
  const restricted: FieldSets = Object.fromEntries(
    Object.entries(CZ_ONLY_TYPE_FIELDS).filter(([type]) => type !== ROOT_TYPES.query),
  );
  return print(stripFields(parse(query), restricted, CZ_ONLY_FIELD_NAMES, CZ_ONLY_GENERIC_MESSAGE));
}

/** Message for the first restricted root query field of the operation(s). */
function rootMessage(
  query: string,
  rootFields: ReadonlySet<string> | undefined,
  messages: ReadonlyMap<string, string>,
  generic: string,
): string | undefined {
  let doc: DocumentNode;
  try {
    doc = parse(query);
  } catch {
    return undefined;
  }
  for (const def of doc.definitions) {
    if (def.kind !== "OperationDefinition" || def.operation !== "query") continue;
    for (const sel of def.selectionSet.selections) {
      if (sel.kind !== "Field") continue;
      const name = sel.name.value;
      if (messages.has(name)) return messages.get(name);
      if (rootFields?.has(name)) return generic;
    }
  }
  return undefined;
}

/**
 * If the operation selects a CZ-only root query, return the message to show on
 * an SK agenda; otherwise undefined.
 */
export function czOnlyRootMessage(query: string): string | undefined {
  return rootMessage(query, CZ_ONLY_TYPE_FIELDS[ROOT_TYPES.query], CZ_ONLY_ROOT_FIELDS, CZ_ONLY_GENERIC_MESSAGE);
}

/**
 * If the operation selects an SK-only root query (e.g. vatPurposes), return
 * the message to show on a CZ agenda; otherwise undefined.
 */
export function skOnlyRootMessage(query: string): string | undefined {
  return rootMessage(query, SK_ONLY_TYPE_FIELDS[ROOT_TYPES.query], SK_ONLY_ROOT_FIELDS, SK_ONLY_GENERIC_MESSAGE);
}

/** Canonical form of a document, used to tell whether stripping changed it. */
export function normalizeQuery(query: string): string {
  return print(parse(query));
}
