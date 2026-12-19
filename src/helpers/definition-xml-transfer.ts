/**
 * XML transfer definitions (definice XML přenosu).
 *
 * Every create/update mutation of the Money S3 API is imported through an
 * XML transfer definition (`definitionXMLTransfer: { shortCut }`). The schema
 * gives each mutation a default; when the argument is omitted, Money uses it.
 *
 * This module:
 *  - keeps the per-mutation defaults from the schema (MUTATION_DEFINITION_DEFAULTS),
 *  - adds an optional `definitionShortcut` parameter to the input schema of
 *    every create/update tool (withDefinitionShortcut, called by defineTool()),
 *    so the tool handlers stay untouched,
 *  - puts the requested shortcut into `definitionXMLTransfer` only when the
 *    caller asked for one (applyDefinitionTransfer); without the parameter the
 *    request is byte-for-byte what it was before — except where the year must be
 *    named: updates of year-scoped codebooks (#11) and of documents (#67), and
 *    create_* of year-scoped codebooks with `year` (#50), always send
 *    `definitionXMLTransfer: { shortCut, year }` (the requested shortcut, else
 *    the schema default from MUTATION_DEFINITION_DEFAULTS),
 *  - compares the defaults with the definitions that exist in an agenda
 *    (compareDefinitionDefaults, fetchAllDefinitions).
 *
 * The idea of a per-tool `definitionShortcut` parameter is adapted from
 * hlebtkachenko/moneys3-mcp, MIT.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
  Kind,
  parse,
  print,
  type ArgumentNode,
  type DefinitionNode,
  type SelectionNode,
  type VariableDefinitionNode,
} from "graphql";
import { z } from "zod";
import type { MoneyS3Client } from "../graphql/client.js";
import { LIST_XML_TRANSFER_DEFINITIONS } from "../graphql/queries/codebooks.js";

// ---------------------------------------------------------------------------
// Defaults from the schema
// ---------------------------------------------------------------------------

/**
 * Default XML transfer definition of every mutation that accepts
 * `definitionXMLTransfer`, keyed by the mutation field name.
 *
 * Taken from `type Mutation` in docs/schema.graphql (production schema
 * introspected 2026-12-12, newer than 26.900). Delete mutations do
 * not take a definition. Keep in sync when the schema is regenerated — the
 * test suite checks this map against the schema whenever it parses.
 */
export const MUTATION_DEFINITION_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  createCashVoucher: "_PD",
  updateCashVoucher: "_PD",
  createBankStatement: "_BD",
  updateBankStatement: "_BD",
  createLiability: "_PH+ZV",
  updateLiability: "_PH+ZV",
  createReceivable: "_PH+ZV",
  updateReceivable: "_PH+ZV",
  createInternalDocument: "_ID",
  updateInternalDocument: "_ID",
  createOperation: "_CIN",
  updateOperation: "_CIN",
  createVatClassification: "_CLNDPH",
  updateVatClassification: "_CLNDPH",
  createVatAccountingAcc: "_ZAUCDPH",
  updateVatAccountingAcc: "_ZAUCDPH",
  createVatAccountingTr: "_ZAUCDPH",
  updateVatAccountingTr: "_ZAUCDPH",
  createAccountAssignmentAcc: "_PREDK",
  updateAccountAssignmentAcc: "_PREDK",
  createAccountAssignmentTr: "_PREDK",
  updateAccountAssignmentTr: "_PREDK",
  createAccountChart: "_UCOSN+POH",
  updateAccountChart: "_UCOSN+POH",
  createAccountMovement: "_UCOSN+POH",
  updateAccountMovement: "_UCOSN+POH",
  createCentre: "_STR",
  updateCentre: "_STR",
  createBankAccountCashBox: "_BU+POKL",
  updateBankAccountCashBox: "_BU+POKL",
  createParameter: "_PAR",
  updateParameter: "_PAR",
  createJobOrder: "_ZAK",
  updateJobOrder: "_ZAK",
  createCompany: "_ADR",
  updateCompany: "_ADR",
  createIssuedInvoice: "_FP+FV",
  updateIssuedInvoice: "_FP+FV",
  createReceivedInvoice: "_FP+FV",
  updateReceivedInvoice: "_FP+FV",
  createIssuedOrder: "_O+P+N",
  updateIssuedOrder: "_O+P+N",
  createReceivedOrder: "_O+P+N",
  updateReceivedOrder: "_O+P+N",
  createIssuedOffer: "_O+P+N",
  updateIssuedOffer: "_O+P+N",
  createReceivedOffer: "_O+P+N",
  updateReceivedOffer: "_O+P+N",
  createIssuedInquiry: "_O+P+N",
  updateIssuedInquiry: "_O+P+N",
  createReceivedInquiry: "_O+P+N",
  updateReceivedInquiry: "_O+P+N",
  createArticle: "_KK",
  updateArticle: "_KK",
  createWarehouseStock: "_ZAS",
  updateWarehouseStock: "_ZAS",
  createStockTakingDocument: "_INVD",
  updateStockTakingDocument: "_INVD",
  createReceivedSlip: "_S",
  updateReceivedSlip: "_S",
  createIssuedSlip: "_S",
  updateIssuedSlip: "_S",
  createSaleSlip: "_S",
  updateSaleSlip: "_S",
  createTransferNote: "_S",
  updateTransferNote: "_S",
  createReceivedDeliveryNote: "_S",
  updateReceivedDeliveryNote: "_S",
  createIssuedDeliveryNote: "_S",
  updateIssuedDeliveryNote: "_S",
  createWage: "_MZDY",
  updateWage: "_MZDY",
});

/** Name of the tool parameter and of the injected GraphQL variable. */
export const DEFINITION_SHORTCUT_PARAM = "definitionShortcut";
const DEFINITION_ARGUMENT = "definitionXMLTransfer";
const DEFINITION_INPUT_TYPE = "DefinitionXMLTransferRefInput";

/** `create_issued_invoice` → `createIssuedInvoice`. */
export function toolNameToMutationField(toolName: string): string {
  return toolName.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/** Default definition for a tool, or undefined when the tool writes nothing with a definition. */
export function defaultDefinitionForTool(toolName: string): string | undefined {
  if (!/^(create|update)_/.test(toolName)) return undefined;
  return MUTATION_DEFINITION_DEFAULTS[toolNameToMutationField(toolName)];
}

/** Zod schema of the `definitionShortcut` tool parameter. */
export function definitionShortcutSchema(defaultShortcut: string) {
  return z
    .string()
    .trim()
    .min(1)
    .max(50)
    .optional()
    .describe(
      `Zkratka XML definice přenosu, přes kterou Money záznam importuje. ` +
        `Výchozí „${defaultShortcut}“ (podle schématu API). Vyplňte jen tehdy, když agenda ` +
        `výchozí definici nemá nebo má být použita jiná — seznam vrátí list_xml_transfer_definitions. ` +
        `Neexistující zkratku odmítne Money při importu.`,
    );
}

// ---------------------------------------------------------------------------
// Request context: tool parameter → mutation
// ---------------------------------------------------------------------------

interface DefinitionContext {
  /** Mutation field the shortcut belongs to. */
  mutationField: string;
  /** Requested shortcut; undefined = use the schema default (send nothing). */
  shortcut: string | undefined;
}

const definitionContext = new AsyncLocalStorage<DefinitionContext>();

/** Run `fn` with a requested definition shortcut for `mutationField` (used by defineTool and tests). */
export function runWithDefinitionShortcut<T>(
  mutationField: string,
  shortcut: string | undefined,
  fn: () => T,
): T {
  return definitionContext.run({ mutationField, shortcut }, fn);
}

/**
 * The shortcut the current tool call asked for, for `mutationField`, or
 * undefined when the caller wants the schema default. Throws when the calling
 * tool belongs to a different mutation: a requested definition is never
 * silently replaced by the default.
 */
export function requestedDefinitionShortcut(mutationField: string): string | undefined {
  const ctx = definitionContext.getStore();
  if (!ctx || ctx.shortcut === undefined) return undefined;
  if (ctx.mutationField !== mutationField) {
    throw new Error(
      `Definici XML přenosu nelze použít: nástroj pro ${ctx.mutationField} volá mutaci ${mutationField}.`,
    );
  }
  if (!(mutationField in MUTATION_DEFINITION_DEFAULTS)) {
    throw new Error(`Mutace ${mutationField} nepřijímá definici XML přenosu.`);
  }
  return ctx.shortcut;
}

/** Does the top-level `mutationField` of the document already pass `definitionXMLTransfer`? */
export function passesDefinitionTransfer(mutation: string, mutationField: string): boolean {
  return parse(mutation).definitions.some(
    (def) =>
      def.kind === Kind.OPERATION_DEFINITION &&
      def.operation === "mutation" &&
      def.selectionSet.selections.some(
        (sel) =>
          sel.kind === Kind.FIELD &&
          sel.name.value === mutationField &&
          (sel.arguments ?? []).some((a) => a.name.value === DEFINITION_ARGUMENT),
      ),
  );
}

/**
 * Add `definitionXMLTransfer: $definitionXMLTransfer` to the top-level
 * `mutationField` of a mutation document (and declare the variable).
 * Throws when the field is missing or already passes a definition.
 */
export function injectDefinitionTransfer(mutation: string, mutationField: string): string {
  const doc = parse(mutation);
  let injected = false;

  const definitions: DefinitionNode[] = doc.definitions.map((def) => {
    if (def.kind !== Kind.OPERATION_DEFINITION || def.operation !== "mutation") return def;

    const selections: SelectionNode[] = def.selectionSet.selections.map((sel) => {
      if (sel.kind !== Kind.FIELD || sel.name.value !== mutationField) return sel;
      if (sel.arguments?.some((a) => a.name.value === DEFINITION_ARGUMENT)) {
        throw new Error(`Mutace ${mutationField} už definici XML přenosu předává.`);
      }
      injected = true;
      const argument: ArgumentNode = {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: DEFINITION_ARGUMENT },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: DEFINITION_ARGUMENT } },
      };
      return { ...sel, arguments: [...(sel.arguments ?? []), argument] };
    });
    if (!injected) return def;

    if (def.variableDefinitions?.some((v) => v.variable.name.value === DEFINITION_ARGUMENT)) {
      throw new Error(`Proměnná $${DEFINITION_ARGUMENT} už v mutaci ${mutationField} existuje.`);
    }
    const variable: VariableDefinitionNode = {
      kind: Kind.VARIABLE_DEFINITION,
      variable: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: DEFINITION_ARGUMENT } },
      type: {
        kind: Kind.NON_NULL_TYPE,
        type: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: DEFINITION_INPUT_TYPE } },
      },
    };
    return {
      ...def,
      variableDefinitions: [...(def.variableDefinitions ?? []), variable],
      selectionSet: { ...def.selectionSet, selections },
    };
  });

  if (!injected) {
    throw new Error(`Mutace ${mutationField} nebyla v dokumentu nalezena.`);
  }
  return print({ ...doc, definitions });
}

/**
 * Called by executeMutationWithCheck(): when the current tool call asked for
 * a definition shortcut for this mutation, return the request with that
 * shortcut in `definitionXMLTransfer`; otherwise return the inputs unchanged.
 *
 * Documents that already pass `$definitionXMLTransfer` (year-scoped codebook
 * updates, #11) keep their variable and only get the requested `shortCut`; its
 * other fields (`year`) stay. All other documents get the argument injected.
 */
export function applyDefinitionTransfer(
  mutation: string,
  variables: Record<string, unknown>,
  mutationField: string,
): { mutation: string; variables: Record<string, unknown> } {
  const shortcut = requestedDefinitionShortcut(mutationField);
  if (shortcut === undefined) {
    return { mutation, variables };
  }
  if (passesDefinitionTransfer(mutation, mutationField)) {
    const current = variables[DEFINITION_ARGUMENT];
    const base = current && typeof current === "object" ? (current as Record<string, unknown>) : {};
    return { mutation, variables: { ...variables, [DEFINITION_ARGUMENT]: { ...base, shortCut: shortcut } } };
  }
  return {
    mutation: injectDefinitionTransfer(mutation, mutationField),
    variables: { ...variables, [DEFINITION_ARGUMENT]: { shortCut: shortcut } },
  };
}

/**
 * Create of a codebook kept per accounting year (centres, operations, VAT
 * accounting, bank accounts / cash boxes, job orders, #50): their input types
 * have no `year`, the target year goes in `definitionXMLTransfer.year` (the
 * same way as the year-scoped updates, #11). The create_* tools always pass
 * the year their key was checked in (#69); without `year` the request is
 * unchanged (Money picks the year). With it, the document gets
 * `$definitionXMLTransfer` = `{ shortCut: <schema default>, year }`;
 * applyDefinitionTransfer() later replaces the shortCut with a requested
 * `definitionShortcut` and keeps the year. Document create_* with a
 * `documentNumber` but without `year` and dates use it too (#70): the number
 * is checked in the agenda's current accounting year, which is then written.
 */
export function withCreateYear(
  mutation: string,
  variables: Record<string, unknown>,
  mutationField: string,
  year: number | undefined,
): { mutation: string; variables: Record<string, unknown> } {
  if (year === undefined) return { mutation, variables };
  const shortCut = MUTATION_DEFINITION_DEFAULTS[mutationField];
  if (shortCut === undefined || !mutationField.startsWith("create")) {
    throw new Error(`Mutace ${mutationField} nepřijímá rok v definici XML přenosu.`);
  }
  return {
    mutation: injectDefinitionTransfer(mutation, mutationField),
    variables: { ...variables, [DEFINITION_ARGUMENT]: { shortCut, year } },
  };
}

// ---------------------------------------------------------------------------
// Tool registration (used by defineTool() in helpers/tool.ts)
// ---------------------------------------------------------------------------

type RawShape = Readonly<Record<string, z.core.$ZodType>>;
type AnyHandler = (params: Record<string, unknown>, extra: unknown) => unknown;

/** The parts of a tool registration that the definition parameter changes. */
export interface ToolRegistrationParts<Shape, Handler> {
  description: string;
  inputSchema: Shape;
  handler: Handler;
}

function describeDefault(description: string, defaultShortcut: string): string {
  return `${description} XML definice přenosu: výchozí „${defaultShortcut}“ (změna parametrem ${DEFINITION_SHORTCUT_PARAM}).`;
}

/**
 * For a create/update tool whose mutation accepts an XML transfer definition:
 * add the optional `definitionShortcut` parameter to its input schema, name the
 * default in its description and wrap the handler so the parameter reaches
 * executeMutationWithCheck() (it is removed from the params the handler sees).
 * Every other tool is returned unchanged. Called only by defineTool() — there
 * is no second registration path.
 */
export function withDefinitionShortcut<Shape extends RawShape, Handler>(
  name: string,
  description: string,
  inputSchema: Shape,
  handler: Handler,
): ToolRegistrationParts<Shape, Handler> {
  const defaultShortcut = defaultDefinitionForTool(name);
  if (defaultShortcut === undefined) return { description, inputSchema, handler };
  if (DEFINITION_SHORTCUT_PARAM in inputSchema) {
    throw new Error(`Nástroj ${name}: parametr ${DEFINITION_SHORTCUT_PARAM} je vyhrazený.`);
  }

  const mutationField = toolNameToMutationField(name);
  const inner = handler as unknown as AnyHandler;
  const wrapped: AnyHandler = (params, extra) => {
    const { [DEFINITION_SHORTCUT_PARAM]: shortcut, ...rest } = params ?? {};
    return runWithDefinitionShortcut(
      mutationField,
      typeof shortcut === "string" ? shortcut : undefined,
      () => inner(rest, extra),
    );
  };
  return {
    description: describeDefault(description, defaultShortcut),
    inputSchema: { ...inputSchema, [DEFINITION_SHORTCUT_PARAM]: definitionShortcutSchema(defaultShortcut) },
    handler: wrapped as unknown as Handler,
  };
}

// ---------------------------------------------------------------------------
// Comparison of the defaults with an agenda
// ---------------------------------------------------------------------------

export interface XmlTransferDefinition {
  id: number;
  type: "IMPORT" | "EXPORT";
  shortCut: string | null;
  description: string | null;
  isCsw: boolean;
  systemDefinition: string;
  note: string | null;
}

export type DefinitionCheckStatus = "OK" | "MISSING" | "EXPORT_ONLY";

export interface DefinitionCheckRow {
  shortCut: string;
  status: DefinitionCheckStatus;
  /** Description of the matching import definition in the agenda. */
  agendaDescription?: string;
  /** Mutations that use this shortcut by default. */
  mutations: string[];
}

export interface DefinitionCheckReport {
  ok: boolean;
  definitionsInAgenda: number;
  checkedDefaults: number;
  missing: string[];
  rows: DefinitionCheckRow[];
}

const normalize = (s: string): string => s.trim().toUpperCase();

/**
 * Compare the schema default of every mutation with the definitions of an
 * agenda. A default is OK only when an IMPORT definition with that shortcut
 * exists (shortcuts compared case-insensitively).
 */
export function compareDefinitionDefaults(
  definitions: readonly XmlTransferDefinition[],
  defaults: Readonly<Record<string, string>> = MUTATION_DEFINITION_DEFAULTS,
): DefinitionCheckReport {
  const imports = new Map<string, XmlTransferDefinition>();
  const exports = new Set<string>();
  for (const d of definitions) {
    if (!d.shortCut) continue;
    const key = normalize(d.shortCut);
    if (d.type === "IMPORT") {
      if (!imports.has(key)) imports.set(key, d);
    } else {
      exports.add(key);
    }
  }

  const byShortcut = new Map<string, string[]>();
  for (const [mutation, shortCut] of Object.entries(defaults)) {
    const list = byShortcut.get(shortCut) ?? [];
    list.push(mutation);
    byShortcut.set(shortCut, list);
  }

  const rows: DefinitionCheckRow[] = [...byShortcut.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([shortCut, mutations]) => {
      const match = imports.get(normalize(shortCut));
      const status: DefinitionCheckStatus = match
        ? "OK"
        : exports.has(normalize(shortCut))
          ? "EXPORT_ONLY"
          : "MISSING";
      const row: DefinitionCheckRow = { shortCut, status, mutations };
      if (match?.description) row.agendaDescription = match.description;
      return row;
    });

  const missing = rows.filter((r) => r.status !== "OK").map((r) => r.shortCut);
  return {
    ok: missing.length === 0,
    definitionsInAgenda: definitions.length,
    checkedDefaults: rows.length,
    missing,
    rows,
  };
}

interface DefinitionsPage {
  definitionXMLTransfers: {
    totalCount: number;
    pageInfo: { hasNextPage: boolean };
    items: XmlTransferDefinition[] | null;
  };
}

/** Page size and hard page cap for fetchAllDefinitions (agendas hold tens of definitions). */
const FETCH_PAGE_SIZE = 50;
const FETCH_MAX_PAGES = 40;

/** Load every XML transfer definition of the active agenda (bounded). */
export async function fetchAllDefinitions(
  client: Pick<MoneyS3Client, "query">,
): Promise<XmlTransferDefinition[]> {
  const all: XmlTransferDefinition[] = [];
  for (let page = 0; page < FETCH_MAX_PAGES; page++) {
    const result = await client.query<DefinitionsPage>(LIST_XML_TRANSFER_DEFINITIONS, {
      skip: page * FETCH_PAGE_SIZE,
      take: FETCH_PAGE_SIZE,
      order: [{ id: "ASC" }],
    });
    const segment = result.definitionXMLTransfers;
    all.push(...(segment.items ?? []).filter((d): d is XmlTransferDefinition => d !== null));
    if (!segment.pageInfo.hasNextPage) return all;
  }
  throw new Error(
    `Agenda má víc než ${FETCH_PAGE_SIZE * FETCH_MAX_PAGES} definic XML přenosu, kontrola byla přerušena.`,
  );
}
