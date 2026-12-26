/**
 * Unknown keys in write arguments (#46, user decisions 15 and 16).
 *
 * Zod objects strip unknown keys by default, so a typo (`discount` instead of
 * `discountPercentage`, `bogusTop`) used to vanish silently and the write went
 * through without it — e.g. an invoice without the discount, with a different
 * total. Every create_/update_ tool therefore refuses unknown keys at every
 * level of its arguments (top level, nested objects, objects in lists): the
 * call fails in input validation and nothing is sent to Money S3.
 *
 * Keys the corresponding read tool (get_*, or list_* where the entity has no
 * get_*) returns at the same level are handled so that a record or its items
 * read by get_* can be passed to a write without losing data (#50, decision 16):
 *
 *  - Read-only fields — no counterpart in the mutation's input type (`id`,
 *    computed totals, `lastChange`, `__typename`, …; derived from the schema in
 *    write-inputs.generated.ts) — are dropped silently.
 *  - References are mapped onto their parameter: `centre { shortCut }` →
 *    `centreShortCut`, `warehouse { code }` → `warehouseCode`, `article { guid }`
 *    → `articleGuid`, `accountAssignment { accountAssignmentAcc { shortCut } }` →
 *    `accountAssignmentShortCut`, … (derived from the parameter names). The
 *    other fields of the referenced record (its name, description, id) are not
 *    written. A reference and its parameter with different values → refused.
 *  - A field that differs from a parameter only in case (`shortcut` of
 *    get_article → `shortCut`, #51) is mapped onto the parameter the same way.
 *  - Flattened data (#57): nested read paths written through flat parameters
 *    (`partnerAddress.businessAddress.name` of invoices → `partnerAddress.name`,
 *    `partnerAddress.company.guid` → `partnerAddress.guid`, `businessAddress` of
 *    get_company → `name` / `street` / …, `partnerAddress…name` of documents →
 *    `partnerName`) are mapped too; the rest of such an object is walked field
 *    by field. A document's `email` / `phoneNumber` go into the `partnerAddress`
 *    parameter (RELOCATED_FIELDS).
 *  - A field the input type writes by another path than its name
 *    (WRITTEN_THROUGH: `exchangeRate` → `currency.exchangeRate`, `email` →
 *    `partnerAddress.email`, `userField1` → `userFields`, …) is writable data,
 *    never read-only: without a parameter it is handled as below.
 *  - An empty value (null, [], an object of nulls) is dropped: a null from get_*
 *    means "not filled in", and a parameter given as null counts as not given
 *    (#53) — the write leaves that field alone.
 *  - Anything else — a writable field the tool has no parameter for (a non-empty
 *    `vatRateSummary`, `numericalSerie`, an item's `plu`, …):
 *     - create_*: refused with a hint (dropping it would lose data). The
 *       record's own identifier (`guid`) is dropped instead — a copy is a new
 *       record and must not be paired with the original (#54).
 *     - update_* (#54, decision 17): the update cannot change it, so it is
 *       compared with the stored record (the update guard reads the record
 *       anyway): the same value → left out silently, a different value → the
 *       update is refused („nejde přes update_* změnit"), nothing is sent. The
 *       parse records such fields (UnchangeableField) on the parsed arguments,
 *       defineTool() hands them to executeGuardedUpdate() via AsyncLocalStorage.
 *
 * A key is handled only at the level where the read tool returns it: the top
 * level of the arguments matches the top-level fields of the record, `items[]`
 * the fields of its `items { … }` selection, a nested object the fields
 * selected under the same name. A key returned only at another level is
 * refused as unknown — `discountPercentage` (returned only inside items) at the
 * top level of create_issued_invoice, or the header's `variableSymbol` in an
 * item. A key that is a parameter at its level is validated as before.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
  Kind,
  parse,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from "graphql";
import { z } from "zod";
import {
  defOf,
  hookRun,
  isInnerWrapper,
  kindOf,
  maxLengthOf,
  pipeTarget,
  rebuild,
  shapeOf,
  withPipeTarget,
  type ParsePayload,
  type RawShape,
  type Schema,
} from "./zod-tree.js";
import {
  LIST_ACCOUNT_ASSIGNMENT_ACCS,
  LIST_ACCOUNT_ASSIGNMENT_TRS,
  LIST_ACCOUNT_MOVEMENTS,
  LIST_VAT_ACCOUNTING_ACCS,
  LIST_VAT_ACCOUNTING_TRS,
} from "../graphql/queries/accounting.js";
import { GET_JOB_ORDER } from "../graphql/queries/agenda.js";
import {
  LIST_ACCOUNT_CHARTS,
  LIST_BANK_ACCOUNT_CASH_BOXES,
  LIST_CENTRES,
  LIST_OPERATIONS,
  LIST_PARAMETERS,
  LIST_VAT_CLASSIFICATIONS,
} from "../graphql/queries/codebooks.js";
import { GET_COMPANY } from "../graphql/queries/companies.js";
import {
  GET_BANK_STATEMENT,
  GET_CASH_VOUCHER,
  GET_INTERNAL_DOCUMENT,
  GET_LIABILITY,
  GET_RECEIVABLE,
} from "../graphql/queries/documents.js";
import { GET_ISSUED_INVOICE, GET_RECEIVED_INVOICE } from "../graphql/queries/invoices.js";
import {
  GET_ISSUED_INQUIRY,
  GET_ISSUED_OFFER,
  GET_ISSUED_ORDER,
  GET_RECEIVED_INQUIRY,
  GET_RECEIVED_OFFER,
  GET_RECEIVED_ORDER,
} from "../graphql/queries/orders.js";
import {
  GET_ARTICLE,
  GET_ISSUED_DELIVERY_NOTE,
  GET_ISSUED_SLIP,
  GET_RECEIVED_DELIVERY_NOTE,
  GET_RECEIVED_SLIP,
  GET_SALE_SLIP,
  GET_STOCK_TAKING_DOCUMENT,
  GET_TRANSFER_NOTE,
  GET_WAREHOUSE_STOCK,
} from "../graphql/queries/warehouse.js";
import { toolNameToMutationField } from "./definition-xml-transfer.js";
import { INPUT_TYPE_FIELDS, MUTATION_INPUT_TYPES } from "./write-inputs.generated.js";

/** The read tool whose output may be copied into a write tool's arguments. */
export interface WriteReadSource {
  /** Name of the read tool (get_*, or list_* when the entity has no get_*). */
  tool: string;
  /** The query document that tool sends. */
  query: string;
  /**
   * Input parameter of the record level → the read field it corresponds to,
   * where the names differ (warehouse documents write `items` but get_* returns
   * them as `stockItems`). The parameter's objects then ignore what the read
   * returns under that field.
   */
  fields?: Readonly<Record<string, string>>;
}

/** Warehouse documents: `items[]` of the write = `stockItems` of get_*. */
const STOCK_ITEMS = { items: "stockItems" } as const;

/**
 * Entity (tool name without create_/update_) → its read tool. `null` = the API
 * has no read of the entity (wages), nothing is ignored. Every create_/update_
 * tool must have an entry; defineTool() throws for one that has none.
 */
export const WRITE_READ_SOURCES: Readonly<Record<string, WriteReadSource | null>> = {
  account_assignment_acc: { tool: "list_account_assignments_acc", query: LIST_ACCOUNT_ASSIGNMENT_ACCS },
  account_assignment_tr: { tool: "list_account_assignments_tr", query: LIST_ACCOUNT_ASSIGNMENT_TRS },
  account_chart: { tool: "list_account_charts", query: LIST_ACCOUNT_CHARTS },
  account_movement: { tool: "list_account_movements", query: LIST_ACCOUNT_MOVEMENTS },
  article: { tool: "get_article", query: GET_ARTICLE },
  bank_account_cash_box: { tool: "list_bank_account_cash_boxes", query: LIST_BANK_ACCOUNT_CASH_BOXES },
  bank_statement: { tool: "get_bank_statement", query: GET_BANK_STATEMENT },
  cash_voucher: { tool: "get_cash_voucher", query: GET_CASH_VOUCHER },
  centre: { tool: "list_centres", query: LIST_CENTRES },
  company: { tool: "get_company", query: GET_COMPANY },
  internal_document: { tool: "get_internal_document", query: GET_INTERNAL_DOCUMENT },
  issued_delivery_note: { tool: "get_issued_delivery_note", query: GET_ISSUED_DELIVERY_NOTE, fields: STOCK_ITEMS },
  issued_inquiry: { tool: "get_issued_inquiry", query: GET_ISSUED_INQUIRY },
  issued_invoice: { tool: "get_issued_invoice", query: GET_ISSUED_INVOICE },
  issued_offer: { tool: "get_issued_offer", query: GET_ISSUED_OFFER },
  issued_order: { tool: "get_issued_order", query: GET_ISSUED_ORDER },
  issued_slip: { tool: "get_issued_slip", query: GET_ISSUED_SLIP, fields: STOCK_ITEMS },
  job_order: { tool: "get_job_order", query: GET_JOB_ORDER },
  liability: { tool: "get_liability", query: GET_LIABILITY },
  operation: { tool: "list_operations", query: LIST_OPERATIONS },
  parameter: { tool: "list_parameters", query: LIST_PARAMETERS },
  receivable: { tool: "get_receivable", query: GET_RECEIVABLE },
  received_delivery_note: { tool: "get_received_delivery_note", query: GET_RECEIVED_DELIVERY_NOTE, fields: STOCK_ITEMS },
  received_inquiry: { tool: "get_received_inquiry", query: GET_RECEIVED_INQUIRY },
  received_invoice: { tool: "get_received_invoice", query: GET_RECEIVED_INVOICE },
  received_offer: { tool: "get_received_offer", query: GET_RECEIVED_OFFER },
  received_order: { tool: "get_received_order", query: GET_RECEIVED_ORDER },
  received_slip: { tool: "get_received_slip", query: GET_RECEIVED_SLIP, fields: STOCK_ITEMS },
  sale_slip: { tool: "get_sale_slip", query: GET_SALE_SLIP, fields: STOCK_ITEMS },
  stock_taking_document: { tool: "get_stock_taking_document", query: GET_STOCK_TAKING_DOCUMENT },
  transfer_note: { tool: "get_transfer_note", query: GET_TRANSFER_NOTE, fields: STOCK_ITEMS },
  vat_accounting_acc: { tool: "list_vat_accounting_accs", query: LIST_VAT_ACCOUNTING_ACCS },
  vat_accounting_tr: { tool: "list_vat_accounting_trs", query: LIST_VAT_ACCOUNTING_TRS },
  vat_classification: { tool: "list_vat_classifications", query: LIST_VAT_CLASSIFICATIONS },
  wage: null,
  warehouse_stock: {
    tool: "get_warehouse_stock",
    query: GET_WAREHOUSE_STOCK,
    fields: { salePrices: "definitionSalePrices" },
  },
};

/** Entity of a write tool: `create_issued_invoice` → `issued_invoice`. */
export function writeEntity(toolName: string): string {
  return toolName.replace(/^(create|update)_/, "");
}

/**
 * The fields a read query returns for one record, as a tree: field name
 * (response key) → the fields selected under it (empty for a scalar). For a
 * collection query (`root { items { … } totalCount }`) the record is the
 * `items` selection; the collection root itself is not a record field.
 * Fragments and repeated selections of one field are merged.
 */
export type ReadTree = ReadonlyMap<string, ReadTree>;

const EMPTY_TREE: ReadTree = new Map();

export function recordFieldTree(query: string): ReadTree {
  const document = parse(query);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  }
  const collect = (selectionSet: SelectionSetNode | undefined, into: Map<string, ReadTree>): void => {
    for (const selection of selectionSet?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        const name = selection.alias?.value ?? selection.name.value;
        let child = into.get(name) as Map<string, ReadTree> | undefined;
        if (!child) {
          child = new Map();
          into.set(name, child);
        }
        collect(selection.selectionSet, child);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        collect(selection.selectionSet, into);
      } else {
        collect(fragments.get(selection.name.value)?.selectionSet, into);
      }
    }
  };
  const record = new Map<string, ReadTree>();
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    for (const root of definition.selectionSet.selections) {
      if (root.kind !== Kind.FIELD) continue;
      const items = root.selectionSet?.selections.find(
        (s) => s.kind === Kind.FIELD && s.name.value === "items",
      );
      collect(items?.kind === Kind.FIELD ? items.selectionSet : root.selectionSet, record);
    }
  }
  return record;
}

/** The subtree of `tree` at `path` (list indices are skipped); empty when the read does not return it. */
export function readTreeAt(tree: ReadTree, path: ReadonlyArray<string | number>): ReadTree {
  let node = tree;
  for (const part of path) {
    if (typeof part === "number") continue;
    node = node.get(part) ?? EMPTY_TREE;
  }
  return node;
}

const treeCache = new Map<string, ReadTree>();

/**
 * What the read tool of a write tool returns (see WRITE_READ_SOURCES), as a
 * tree; empty for an entity without a read tool. Throws for a create_/update_
 * tool without an entry, so a new write tool cannot ship without the decision.
 */
export function readTreeForWriteTool(toolName: string): ReadTree {
  const entity = writeEntity(toolName);
  if (!Object.prototype.hasOwnProperty.call(WRITE_READ_SOURCES, entity)) {
    throw new Error(
      `Nástroj "${toolName}": chybí záznam "${entity}" ve WRITE_READ_SOURCES (helpers/unknown-keys.ts) — ` +
        "uveď čtecí nástroj, jehož výstup lze do zápisu kopírovat, nebo null.",
    );
  }
  const source = WRITE_READ_SOURCES[entity];
  if (!source) return EMPTY_TREE;
  let tree = treeCache.get(entity);
  if (!tree) {
    const record = new Map(recordFieldTree(source.query));
    for (const [param, field] of Object.entries(source.fields ?? {})) {
      const read = record.get(field);
      if (!read) throw new Error(`WRITE_READ_SOURCES.${entity}.fields: ${source.tool} nevrací pole "${field}".`);
      record.set(param, read);
    }
    tree = record;
    treeCache.set(entity, tree);
  }
  return tree;
}

/**
 * Input object type of a write tool at one level of its arguments (`path`,
 * list indices skipped): the mutation's record input type at the top level, the
 * type of the field of the same name below (`fields` of WRITE_READ_SOURCES maps
 * differing top-level names, `salePrices` → `definitionSalePrices`). Undefined
 * when the schema has no such input object.
 */
export function inputTypeAt(toolName: string, path: ReadonlyArray<string | number> = []): string | undefined {
  let type: string | undefined = MUTATION_INPUT_TYPES[toolNameToMutationField(toolName)];
  const fields = WRITE_READ_SOURCES[writeEntity(toolName)]?.fields ?? {};
  let top = true;
  for (const part of path) {
    if (typeof part === "number") continue;
    const of: Readonly<Record<string, string>> = type ? (INPUT_TYPE_FIELDS[type] ?? {}) : {};
    type = of[part] || (top && fields[part] ? of[fields[part]] : undefined) || undefined;
    top = false;
  }
  return type;
}

/** Field names (lower-cased) of an input object type; undefined for an unknown type. */
function inputFieldNames(type: string | undefined): ReadonlySet<string> | undefined {
  const fields = type ? INPUT_TYPE_FIELDS[type] : undefined;
  return fields ? new Set(Object.keys(fields).map((f) => f.toLowerCase())) : undefined;
}

/**
 * Read-only keys of a write tool at one level (`path`, e.g. `[]` for the top
 * level, `["items", 0]` for an item): what its read tool returns at that same
 * level and the mutation's input type has no field for (compared ignoring case,
 * so `shortcut` of get_article is not read-only — ArticleInput has `shortCut`),
 * plus `__typename`. They are dropped silently, whatever their value. A key the
 * read returns only at another level is not handled there (refused as unknown);
 * keys that are parameters at the level are validated anyway.
 */
export function ignoredKeysForWriteTool(
  toolName: string,
  path: ReadonlyArray<string | number> = [],
): ReadonlySet<string> {
  return readOnlyKeys(readTreeAt(readTreeForWriteTool(toolName), path), inputTypeAt(toolName, path));
}

/**
 * Read keys without a same-named input field are read-only — unless the input
 * type writes them by another path (WRITTEN_THROUGH, #57): `exchangeRate` of a
 * document goes into `currency.exchangeRate`, a document's `email` into
 * `partnerAddress.email`. Those are writable data, never dropped silently.
 */
function readOnlyKeys(read: ReadTree, inputType: string | undefined): ReadonlySet<string> {
  const keys = new Set<string>(["__typename"]);
  const input = inputFieldNames(inputType);
  // Without a known input type nothing can be shown to be read-only.
  if (!input) return keys;
  const through = writtenThroughAt(read, inputType);
  for (const key of read.keys()) if (!input.has(key.toLowerCase()) && !through.has(key)) keys.add(key);
  return keys;
}

/**
 * A field get_* returns that the mutation's input type writes by another path
 * than its name (#57): `read` is the path in the read at the level, `input` the
 * path in the level's input type. Applies only where both exist.
 */
export interface WrittenThrough {
  read: readonly string[];
  input: readonly string[];
  /**
   * create_*: values left out instead of refused — the domestic-currency rate
   * 0 / 1 of a get_* copy in CZK means „no foreign rate" (as for invoices, #55).
   */
  dropOnCreate?: ReadonlySet<unknown>;
}

const DOMESTIC_RATES: ReadonlySet<unknown> = new Set([0, 1]);

/**
 * Read fields written by another path (#57). Fields with a parameter are
 * mapped onto it (EXTRA_REFERENCES / RELOCATED_FIELDS); here they are listed
 * so that a level without such a parameter compares (update_*) or refuses
 * (create_*) them instead of dropping them as read-only. A regression test
 * walks every read-only key against the nested input types, so a new case
 * cannot slip through unnoticed.
 */
export const WRITTEN_THROUGH: ReadonlyArray<WrittenThrough> = [
  { read: ["exchangeRate"], input: ["currency", "exchangeRate"], dropOnCreate: DOMESTIC_RATES },
  { read: ["exchangeRateAmount"], input: ["currency", "exchangeRateAmount"], dropOnCreate: DOMESTIC_RATES },
  { read: ["email"], input: ["partnerAddress", "email"] },
  { read: ["phoneNumber"], input: ["partnerAddress", "phoneNumber"] },
  ...[1, 2, 3].map((n) => ({ read: [`userField${n}`], input: ["userFields"] })),
  // Addresses: IDocumentAddress.postalCode / country → AddressInput.municipalityPostalCode / countryName
  { read: ["postalCode"], input: ["municipalityPostalCode", "postalCode"] },
  { read: ["country"], input: ["countryName"] },
  // The address-book link of a document partner: partnerAddress.company.guid → CompanyInput.guid
  { read: ["company", "guid"], input: ["guid"] },
  // Partner address of cash / bank / internal documents, liabilities, receivables: read `address`, written as businessAddress
  { read: ["address"], input: ["businessAddress"] },
];

/** Is `path` a field of the read tree (a scalar or an object)? */
function hasReadPath(tree: ReadTree, path: readonly string[]): boolean {
  let node: ReadTree | undefined = tree;
  for (const part of path) {
    node = node?.get(part);
    if (!node) return false;
  }
  return true;
}

/** The input type at `path` below `inputType` (the last part may be a scalar: then ""), undefined when missing. */
function inputPathType(inputType: string | undefined, path: readonly string[]): string | undefined {
  let type = inputType;
  for (const part of path) {
    const fields: Readonly<Record<string, string>> | undefined = type ? INPUT_TYPE_FIELDS[type] : undefined;
    if (!fields || !(part in fields)) return undefined;
    type = fields[part];
  }
  return type;
}

/** Read key at a level → the WRITTEN_THROUGH entries that apply there. */
function writtenThroughAt(read: ReadTree, inputType: string | undefined): ReadonlyMap<string, WrittenThrough> {
  const out = new Map<string, WrittenThrough>();
  if (!inputType) return out;
  for (const entry of WRITTEN_THROUGH) {
    if (out.has(entry.read[0]) || !hasReadPath(read, entry.read)) continue;
    if (inputPathType(inputType, entry.input) === undefined) continue;
    out.set(entry.read[0], entry);
  }
  return out;
}

function formatPath(path: ReadonlyArray<string | number>): string {
  let out = "";
  for (const part of path) out += typeof part === "number" ? `[${part}]` : out ? `.${part}` : part;
  return out;
}

/** Levenshtein distance of two (lower-cased) names. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

/**
 * The parameter the agent most likely meant: a close spelling (`varibleSymbol`
 * → `variableSymbol`) or a name that contains the key (`discount` →
 * `discountPercentage`). Undefined when nothing is close.
 */
export function closestKnownKey(key: string, known: readonly string[]): string | undefined {
  const k = key.toLowerCase();
  let best: { name: string; score: number } | undefined;
  for (const name of known) {
    const n = name.toLowerCase();
    const distance = editDistance(k, n);
    const score =
      distance <= Math.max(2, Math.floor(k.length / 4))
        ? distance
        : k.length >= 3 && (n.startsWith(k) || k.startsWith(n))
          ? 100 + Math.abs(n.length - k.length)
          : k.length >= 4 && n.includes(k)
            ? 200 + n.length
            : Infinity;
    if (score < (best?.score ?? Infinity)) best = { name, score };
  }
  return best?.name;
}

/** How many allowed fields the message lists before it refers to inputSchema. */
const LISTED_KNOWN_KEYS = 15;

/** Message of a refused unknown key; `known` = the parameters at that level. */
export function unknownKeysMessage(
  keys: readonly string[],
  path: ReadonlyArray<string | number>,
  known: readonly string[],
): string {
  const where = formatPath(path);
  const qualify = (k: string): string => (where ? `${where}.${k}` : k);
  const names = keys.map(qualify);
  const hints = keys.flatMap((k) => {
    const near = closestKnownKey(k, known);
    return near ? [`${qualify(k)} → ${near}`] : [];
  });
  const listed = known.slice(0, LISTED_KNOWN_KEYS).join(", ");
  const rest = known.length - LISTED_KNOWN_KEYS;
  return (
    `${names.length === 1 ? "Neznámé pole" : "Neznámá pole"} ${names.join(", ")} — nic se neodeslalo. ` +
    `Zkontroluj název (překlep?)${hints.length > 0 ? `; nejspíš ${hints.join(", ")}` : ""}. ` +
    `Povolená pole${where ? ` v ${where}` : ""}: ${listed}` +
    (rest > 0 ? ` a ${rest} ${otherWord(rest)} (úplný seznam v inputSchema nástroje).` : ".")
  );
}

/** Czech plural after a number: „a 1 další", „a 2–4 další", „a 5 dalších". */
export function otherWord(count: number): string {
  return count >= 1 && count <= 4 ? "další" : "dalších";
}

/**
 * A reference from the read mapped onto a parameter of the same level:
 * `centreShortCut` ← `centre.shortCut`. `path[0]` is the key at the level.
 */
export interface ReadReference {
  param: string;
  path: readonly string[];
  /** A further field of the reference (`currency.exchangeRateAmount`), not its key. */
  field?: boolean;
}

/**
 * References the parameter names cannot express (the parameter is named after
 * its meaning, the input field after the API): `payOn` / `payFrom` of invoices
 * and liabilities are written through `paymentAccountShortCut`. Applied only
 * where the parameter exists and the read returns the field at that level.
 */
const EXTRA_REFERENCES: ReadonlyArray<ReadReference> = [
  { param: "paymentAccountShortCut", path: ["payOn", "shortCut"] },
  { param: "paymentAccountShortCut", path: ["payFrom", "shortCut"] },
  // #57: the partner's address-book link of invoices (partnerAddress.company.guid → partnerAddress.guid)
  { param: "guid", path: ["company", "guid"] },
  // #57: flattened addresses — the read nests them, the tool takes flat parameters
  // (partnerAddress.businessAddress.name of invoices → partnerAddress.name, businessAddress.street of get_company → street)
  { param: "name", path: ["businessAddress", "name"], field: true },
  { param: "street", path: ["businessAddress", "street"], field: true },
  { param: "municipality", path: ["businessAddress", "municipality"], field: true },
  { param: "postalCode", path: ["businessAddress", "postalCode"], field: true },
  { param: "countryName", path: ["businessAddress", "country"], field: true },
  { param: "countryName", path: ["businessAddress", "countryName"], field: true },
  // #57: partner of order, in-store and accounting documents (partnerName / partnerIco / partnerIdentificationNumber)
  { param: "partnerName", path: ["partnerAddress", "businessAddress", "name"], field: true },
  { param: "partnerName", path: ["partnerAddress", "address", "name"], field: true },
  { param: "partnerIdentificationNumber", path: ["partnerAddress", "identificationNumber"], field: true },
  { param: "partnerIco", path: ["partnerAddress", "identificationNumber"], field: true },
];

/**
 * Scalar fields of the record level written through a parameter of a nested
 * object of the tool (#57): the document's `email` / `phoneNumber` of
 * get_issued_invoice → `partnerAddress.email` / `partnerAddress.phoneNumber`.
 * Applied only where the level has that object parameter with that field.
 */
const RELOCATED_FIELDS: ReadonlyArray<{ key: string; to: readonly [string, string] }> = [
  { key: "email", to: ["partnerAddress", "email"] },
  { key: "phoneNumber", to: ["partnerAddress", "phoneNumber"] },
];

/** The object shape of a parameter (through optional / nullable / default / effects), undefined for a non-object. */
function objectShapeOf(schema: Schema | undefined): RawShape | undefined {
  let s = schema;
  while (s !== undefined) {
    if (isInnerWrapper(s)) s = defOf(s).innerType;
    else if (kindOf(s) === "pipe") s = pipeTarget(s);
    else break;
  }
  return s !== undefined && kindOf(s) === "object" ? shapeOf(s) : undefined;
}

/**
 * Fields of a referenced record that identify or describe it (the codebook
 * entry, the article, the warehouse). A write sends only the reference key, so
 * these stay with the referenced record and are not written: `centre.name`,
 * `article.description`, `warehouse.id`, …
 */
const REFERENCE_DESCRIPTION_FIELDS: ReadonlySet<string> = new Set([
  "id", "guid", "code", "shortCut", "shortcut", "name", "description",
]);

/**
 * The address-book link of a document partner as get_* of order and in-store
 * documents returns it (`partnerAddress.company { id }`); their input has no
 * field for it, an update_* cannot change it (#58).
 */
const ADDRESS_BOOK_LINK = "company";
const ADDRESS_BOOK_LINK_NOTE = "Vazbu dokladu na firmu z adresáře (company) přes update změnit nejde.";

/** `ShortCut` → `shortCut`. */
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * The read paths a parameter stands for: `centreShortCut` = `centre.shortCut`,
 * `warehouseCode` = `warehouse.code`, `numericalSeriePrefix` =
 * `numericalSerie.prefix`, `accountAssignmentShortCut` =
 * `accountAssignment.accountAssignmentAcc.shortCut` (and `…Tr…`; the leaf is
 * looked for one level deeper when the reference has no such direct field).
 * The prefix must be a read object at the level that is not a parameter itself.
 */
function referencePaths(param: string, shape: RawShape, read: ReadTree): string[][] {
  const out: string[][] = [];
  for (let i = 1; i < param.length; i++) {
    const c = param.charAt(i);
    if (c < "A" || c > "Z") continue;
    const base = param.slice(0, i);
    const node = read.get(base);
    if (base in shape || !node || node.size === 0) continue;
    const leaf = lowerFirst(param.slice(i));
    if (node.has(leaf) && (node.get(leaf)?.size ?? 0) === 0) {
      out.push([base, leaf]);
      continue;
    }
    for (const [child, sub] of node) {
      if (sub.has(leaf) && (sub.get(leaf)?.size ?? 0) === 0) out.push([base, child, leaf]);
    }
  }
  return out;
}

/** How one level of a write tool's arguments treats the keys its read tool returns. */
export interface LevelRules {
  /** The write tool (for messages). */
  tool: string;
  /** Its read tool (for messages); undefined without one. */
  readTool: string | undefined;
  /** What the read returns at the level. */
  read: ReadTree;
  /** Read keys dropped whatever their value (no counterpart in the input type). */
  readOnly: ReadonlySet<string>;
  /** Read key → references it carries (mapped onto parameters). */
  references: ReadonlyMap<string, readonly ReadReference[]>;
  /** Read key → the parameter it differs from only in case (`shortcut` → `shortCut`). */
  aliases: ReadonlyMap<string, string>;
  /** Read key of a reference → its input type (undefined = unknown, then nothing of it counts as read-only). */
  referenceInputs: ReadonlyMap<string, string | undefined>;
  /** Read key at the level → the input path that writes it under another name (#57). */
  writtenThrough: ReadonlyMap<string, WrittenThrough>;
  /** Scalar read key → the parameter path of a nested object it is written through (`email` → `partnerAddress.email`, #57). */
  relocated: ReadonlyMap<string, readonly [string, string]>;
  /** Read key → parameters of the level that write its data in another form (`definitionSalePrices` → `salePrices`, #57). */
  writtenBy: ReadonlyMap<string, readonly string[]>;
  /** The level is (inside) an element of a list (`items[]`) of an update — replaced as a whole. */
  replacedList: boolean;
  /**
   * update_*: writable read keys without a parameter are compared with the
   * stored record instead of refused (decision 17, #54).
   */
  compareWithStored: boolean;
  /** Read keys dropped on create_* (the identifier `guid` of the record or of a list element, #54, #55). */
  createIdentifiers: ReadonlySet<string>;
  /** The top level of the arguments (collects the UnchangeableFields of all levels). */
  top: boolean;
}

/**
 * Identifiers of the record itself and of its list elements (contact persons,
 * branches, … wherever get_* returns a `guid` the input type can write): a
 * create_* from a get_* copy drops them — a new record, and its elements are
 * new too; sending the original's guid would pair them with the original (#54, #55).
 */
const RECORD_IDENTIFIER_FIELDS: readonly string[] = ["guid"];

/**
 * Identifiers of the record itself that update_* never writes (no parameter —
 * the record is found by its key: document number, shortcut, …). A get_* copy
 * carries them; they are compared with the record the key finds, equal → left
 * out, different → refused: the copy belongs to another record (#61).
 */
export const RECORD_IDENTITY_FIELDS: readonly string[] = ["id", "year", "guid"];

function buildLevelRules(
  shape: RawShape,
  read: ReadTree,
  inputType: string | undefined,
  context: WriteContext,
  inList: boolean,
  top = false,
  listElement = false,
): LevelRules {
  const inputFields = inputType ? INPUT_TYPE_FIELDS[inputType] : undefined;
  const references = new Map<string, ReadReference[]>();
  const add = (ref: ReadReference): void => {
    const list = references.get(ref.path[0]) ?? [];
    if (!list.some((r) => r.param === ref.param && r.path.join(".") === ref.path.join("."))) list.push(ref);
    references.set(ref.path[0], list);
  };
  for (const param of Object.keys(shape)) {
    for (const path of referencePaths(param, shape, read)) add({ param, path });
  }
  for (const ref of EXTRA_REFERENCES) {
    if (ref.param in shape && !(ref.path[0] in shape) && hasReadPath(read, ref.path)) add(ref);
  }
  // A field of a reference that is itself a parameter of the level:
  // `currency.exchangeRateAmount` of get_issued_invoice → `exchangeRateAmount`
  // (never a name / description, which belongs to the referenced record).
  for (const key of [...references.keys()]) {
    for (const [child, sub] of read.get(key) ?? EMPTY_TREE) {
      if (child in shape && sub.size === 0 && !REFERENCE_DESCRIPTION_FIELDS.has(child)) add({ param: child, path: [key, child], field: true });
    }
  }
  const aliases = new Map<string, string>();
  for (const key of read.keys()) {
    if (key in shape || references.has(key)) continue;
    const param = Object.keys(shape).find((p) => p !== key && p.toLowerCase() === key.toLowerCase());
    if (param) aliases.set(key, param);
  }
  const relocated = new Map<string, readonly [string, string]>();
  for (const { key, to } of RELOCATED_FIELDS) {
    if (key in shape || references.has(key) || aliases.has(key) || !read.has(key)) continue;
    if (objectShapeOf(shape[to[0]])?.[to[1]]) relocated.set(key, to);
  }
  const readOnly = new Set<string>();
  for (const key of readOnlyKeys(read, inputType)) {
    if (!(key in shape) && !references.has(key) && !aliases.has(key) && !relocated.has(key)) readOnly.add(key);
  }
  const writtenThrough = writtenThroughAt(read, inputType);
  const referenceInputs = new Map<string, string | undefined>();
  for (const key of references.keys()) {
    const through = writtenThrough.get(key);
    referenceInputs.set(key, inputFields?.[key] || (through ? inputPathType(inputType, through.input) : undefined) || undefined);
  }
  const writtenBy = new Map<string, string[]>();
  if (top) {
    for (const [param, field] of Object.entries(context.fields ?? {})) {
      if (param in shape && read.has(field) && field !== param) writtenBy.set(field, [...(writtenBy.get(field) ?? []), param]);
    }
  }
  const isCreate = context.tool.startsWith("create_");
  const createIdentifiers = new Set<string>();
  if (isCreate && (top || listElement)) {
    for (const key of RECORD_IDENTIFIER_FIELDS) {
      if (read.has(key) && !(key in shape) && !readOnly.has(key)) createIdentifiers.add(key);
    }
  }
  return {
    tool: context.tool,
    readTool: context.readTool,
    read,
    readOnly,
    references,
    aliases,
    referenceInputs,
    writtenThrough,
    relocated,
    writtenBy,
    replacedList: inList && context.tool.startsWith("update_"),
    compareWithStored: context.tool.startsWith("update_"),
    createIdentifiers,
    top,
  };
}

/** The rules of each strict level built by rejectUnknownKeys() (see KnownKeysObject). */
const LEVEL_RULES = new WeakMap<Schema, LevelRules | undefined>();

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** null, an empty list, or an object / list holding nothing but empty values (`__typename` aside). */
export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.every(isEmptyValue);
  if (isPlainObject(value)) return Object.entries(value).every(([k, v]) => k === "__typename" || isEmptyValue(v));
  return false;
}

const nullableCache = new WeakMap<Schema, boolean>();

/** Does the parameter's schema accept null itself? Otherwise null = "not given" (#53). */
function acceptsNull(schema: Schema): boolean {
  let accepts = nullableCache.get(schema);
  if (accepts === undefined) {
    accepts = z.safeParse(schema, null).success;
    nullableCache.set(schema, accepts);
  }
  return accepts;
}

const shown = (value: unknown): string => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

/**
 * How the value of a refused / compared field can be written after all (#57):
 * `params` = parameters of the tool that write the same data in another form
 * (`salePrices` for `definitionSalePrices`), `via` = the input path Money
 * writes it through when the tool has no parameter for it (`currency.exchangeRate`).
 */
export interface WriteHint {
  params?: readonly string[];
  via?: string;
  /** A sentence of its own when neither applies (the address-book link of a document partner, #58). */
  note?: string;
}

/** The sentence of a WriteHint (empty without one). */
function hintText(hint: WriteHint | undefined): string {
  if (hint?.params && hint.params.length > 0) return `Hodnotu zadej parametrem ${hint.params.join(" / ")}.`;
  if (hint?.via) return `Money ho zapisuje jako ${hint.via}, pro to ale nástroj nemá parametr.`;
  return hint?.note ?? "";
}

function notWritableMessage(rules: LevelRules, where: string, hint?: WriteHint): string {
  const source = rules.readTool ? `vrací ${rules.readTool}, ale ` : "";
  const form = hint?.params && hint.params.length > 0 ? "v této podobě " : "";
  const instead = hintText(hint);
  const lost = rules.replacedList
    ? " Položky se při úpravě nahrazují celé, takže tuto hodnotu nástroj v Money nezachová."
    : "";
  return (
    `Pole ${where} ${source}${rules.tool} ho ${form}nezapisuje — nic se neodeslalo.${instead ? ` ${instead}` : ""} ` +
    `Jinak pole vynech (pole jen ke čtení a prázdné hodnoty se vynechávají samy).${lost}`
  );
}

/**
 * A reference given as a scalar (`items[0].centre: "S1"`): get_* returns it
 * as an object and the tool writes it through its parameter — say so instead
 * of claiming the tool does not write it (#54).
 */
function scalarReferenceMessage(rules: LevelRules, where: string, references: readonly ReadReference[]): string {
  const keys = references.filter((r) => !r.field);
  const params = [...new Set((keys.length > 0 ? keys : references).map((r) => r.param))];
  const nest = (parts: readonly string[]): string =>
    parts.length === 0 ? "…" : `{ ${parts[0]}: ${nest(parts.slice(1))} }`;
  const shape = keys.length > 0 ? ` (${keys.map((r) => nest(r.path.slice(1))).join(" / ")})` : "";
  const source = rules.readTool ? `, jak ho vrací ${rules.readTool}` : "";
  return (
    `Pole ${where} je odkaz na jiný záznam a zadává se parametrem ${params.join(" / ")}, ` +
    `nebo jako objekt${shape}${source} — ne jako samotná hodnota. Nic se neodeslalo.`
  );
}

interface Problem {
  path: Array<string | number>;
  message: string;
}

/**
 * A key from get_* that the update tool cannot write (no parameter), at its
 * full argument path: compared with the stored record before the update
 * (decision 17, #54) — the same value is left out, another value refused.
 */
export interface UnchangeableField {
  path: ReadonlyArray<string | number>;
  value: unknown;
  /** Inside an item of a list the update replaces as a whole (`items[]`). */
  replacedList: boolean;
  /** How the value can be changed after all (a parameter in another form, #57). */
  hint?: WriteHint;
  /** An identifier of the copied record (`id` / `year` / `guid` at the top level, #61). */
  identity?: boolean;
}

/** Where a parsed level keeps its UnchangeableFields (non-enumerable, never serialized). */
const UNCHANGEABLE = Symbol("unchangeableFields");

function markUnchangeable(value: unknown, fields: UnchangeableField[]): void {
  if (!isPlainObject(value) || fields.length === 0) return;
  Object.defineProperty(value, UNCHANGEABLE, { value: fields, enumerable: false, configurable: true, writable: true });
}


/** The UnchangeableFields of parsed write-tool arguments (empty when there are none). */
export function unchangeableFieldsOf(args: unknown): UnchangeableField[] {
  if (!isPlainObject(args)) return [];
  const fields = (args as Record<symbol, unknown>)[UNCHANGEABLE];
  return Array.isArray(fields) ? [...(fields as UnchangeableField[])] : [];
}

/** UnchangeableFields of the running update_* call (set by defineTool()). */
export interface UnchangeableContext {
  tool: string;
  fields: readonly UnchangeableField[];
  /** Set by executeGuardedUpdate() once the fields were compared with the stored record. */
  verified: boolean;
}

const unchangeableContext = new AsyncLocalStorage<UnchangeableContext>();

/** Run one update_* call with the UnchangeableFields of its arguments. */
export function runWithUnchangeableFields<T>(tool: string, fields: readonly UnchangeableField[], fn: () => T): T {
  return unchangeableContext.run({ tool, fields, verified: false }, fn);
}

/** The running call's UnchangeableFields (undefined outside an update_* call). */
export function currentUnchangeableFields(): UnchangeableContext | undefined {
  return unchangeableContext.getStore();
}

/** Message when a mutation would be sent without the comparison (a handler bypassing the update guard). */
export const UNCHANGEABLE_UNVERIFIED_MESSAGE =
  "Argumenty obsahují pole z get_*, která update nezapisuje, a nástroj je nemohl porovnat s uloženým záznamem — nic se neodeslalo. Tato pole vynech.";

/** Argument path of an UnchangeableField → the read field path (`items` of warehouse documents → `stockItems`). */
function readPathOf(tool: string, path: ReadonlyArray<string | number>): Array<string | number> {
  const fields = WRITE_READ_SOURCES[writeEntity(tool)]?.fields ?? {};
  const [first, ...rest] = path;
  return [typeof first === "string" && fields[first] ? fields[first] : first, ...rest];
}

function selectionOf(tree: ReadTree): string {
  return [...tree].map(([name, sub]) => (sub.size > 0 ? `${name} { ${selectionOf(sub)} }` : name)).join(" ");
}

/**
 * The lookup query of an update with the fields to compare added to the
 * record's selection (the whole subtree get_* returns under each field), so
 * the read before the write also returns the stored values (#54).
 */
export function withStoredFields(lookupQuery: string, tool: string, fields: readonly UnchangeableField[]): string {
  const read = readTreeForWriteTool(tool);
  const wanted = new Map<string, Map<string, unknown>>();
  for (const field of fields) {
    const argPath = field.path.filter((p): p is string => typeof p === "string");
    const readPath = readPathOf(tool, argPath).filter((p): p is string => typeof p === "string");
    let node = wanted;
    readPath.forEach((part, i) => {
      let child = node.get(part);
      if (!child) {
        child = new Map();
        node.set(part, child);
      }
      if (i === readPath.length - 1) mergeTree(child, readTreeAt(read, argPath));
      node = child as Map<string, Map<string, unknown>>;
    });
  }
  return withItemsSelection(lookupQuery, selectionOf(wanted as unknown as ReadTree));
}

/** A lookup query with `extra` (a GraphQL selection) added to the selection of its records (`items`). */
export function withItemsSelection(lookupQuery: string, extra: string): string {
  const document = parse(lookupQuery);
  const added = (parse(`{ ${extra} }`).definitions[0] as OperationDefinitionNode).selectionSet.selections;
  const operation = document.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  const root = operation?.selectionSet.selections.find((s): s is FieldNode => s.kind === Kind.FIELD);
  const items = root?.selectionSet?.selections.find(
    (s): s is FieldNode => s.kind === Kind.FIELD && s.name.value === "items",
  );
  if (!items?.selectionSet) throw new Error("withStoredFields: lookup query has no items selection");
  (items.selectionSet as { selections: readonly SelectionNode[] }).selections = [...items.selectionSet.selections, ...added];
  return print(document);
}

function mergeTree(into: Map<string, unknown>, tree: ReadTree): void {
  for (const [name, sub] of tree) {
    let child = into.get(name) as Map<string, unknown> | undefined;
    if (!child) {
      child = new Map();
      into.set(name, child);
    }
    mergeTree(child, sub);
  }
}

/** The value at a path below `node` (list indices positional). */
function valueAt(node: unknown, path: ReadonlyArray<string | number>): unknown {
  for (const part of path) {
    if (typeof part === "number") node = Array.isArray(node) ? node[part] : undefined;
    else node = isPlainObject(node) ? node[part] : undefined;
  }
  return node;
}

/** The stored value at an argument path of an UnchangeableField. */
function storedValueAt(tool: string, record: Record<string, unknown>, path: ReadonlyArray<string | number>): unknown {
  return valueAt(record, readPathOf(tool, path));
}

/**
 * Does the given value equal the stored one? Objects compare the fields given
 * (an empty value counts as not given, #53), lists element by element and of
 * the same length, numbers numerically, everything else exactly.
 */
export function matchesStored(given: unknown, stored: unknown): boolean {
  if (isEmptyValue(given)) return true;
  if (Array.isArray(given)) {
    return Array.isArray(stored) && stored.length === given.length && given.every((v, i) => matchesStored(v, stored[i]));
  }
  if (isPlainObject(given)) {
    return (
      isPlainObject(stored) &&
      Object.entries(given).every(([k, v]) => k === "__typename" || matchesStored(v, stored[k]))
    );
  }
  if (typeof given === "number" || typeof stored === "number") {
    return given !== "" && stored !== "" && stored !== null && Number(given) === Number(stored);
  }
  return given === stored;
}

/** Result of comparing the UnchangeableFields with the stored record. */
export interface UnchangeableCheck {
  /** Czech refusal when a field differs from the stored value; undefined = all equal. */
  error?: string;
  /** Equal fields inside items the update replaces (they are not sent; a warning for the agent). */
  replacedItemFields: string[];
}

/** The fields of one given element of a replaced list (`items[2]`), relative to the element. */
interface ListElementFields {
  index: number;
  fields: Array<{ field: UnchangeableField; rel: ReadonlyArray<string | number> }>;
}

/** Split an argument path at its first list index: `items[2].plu` → list `items`, index 2, rest `plu`. */
function splitAtListIndex(
  path: ReadonlyArray<string | number>,
): { list: ReadonlyArray<string | number>; index: number; rel: ReadonlyArray<string | number> } | undefined {
  const at = path.findIndex((p) => typeof p === "number");
  if (at <= 0) return undefined;
  return { list: path.slice(0, at), index: path[at] as number, rel: path.slice(at + 1) };
}

/**
 * Pair the given elements of a replaced list with the stored elements (#55).
 * Items of the Money S3 API carry no identifier (no id / guid on invoice,
 * order or stock items), so the pairing keeps the order: every given element
 * with fields to compare is paired with the next stored element (after the one
 * paired before) whose values of those fields are equal. A deleted or inserted
 * item in the middle, or a new item at the end, therefore does not shift the
 * comparison; elements without such fields (new items typed by hand) are not
 * compared at all. Returns the elements that found no stored counterpart.
 */
function pairListElements(stored: unknown, elements: readonly ListElementFields[]): ListElementFields[] {
  const storedList = Array.isArray(stored) ? stored : [];
  const unpaired: ListElementFields[] = [];
  let next = 0;
  for (const element of [...elements].sort((a, b) => a.index - b.index)) {
    let found = -1;
    for (let j = next; j < storedList.length; j++) {
      if (element.fields.every(({ field, rel }) => matchesStored(field.value, valueAt(storedList[j], rel)))) {
        found = j;
        break;
      }
    }
    if (found < 0) unpaired.push(element);
    else next = found + 1;
  }
  return unpaired;
}

/** Equal identifiers: numbers numerically, GUIDs and other strings ignoring case and surrounding spaces. */
function sameIdentity(given: unknown, stored: unknown): boolean {
  if (typeof given === "string" && typeof stored === "string") {
    return given.trim().toLowerCase() === stored.trim().toLowerCase();
  }
  return matchesStored(given, stored);
}

/**
 * The refusal when the identifiers of a get_* copy (id / year / guid, #61)
 * differ from the record the update's key found — the copy belongs to another
 * record (e.g. get_received_order of ID 42 sent with the document number of
 * another order): sending it would overwrite the header and every item of that
 * other record. Undefined when all identifiers match (they are then left out).
 */
function identityMismatch(
  tool: string,
  readTool: string,
  fields: readonly UnchangeableField[],
  record: Record<string, unknown> | undefined,
): string | undefined {
  const differing: string[] = [];
  const missing: string[] = [];
  for (const field of fields) {
    if (!field.identity) continue;
    const stored = record ? storedValueAt(tool, record, field.path) : undefined;
    if (sameIdentity(field.value, stored)) continue;
    // The stored record returned no value for the identifier (null / missing,
    // review of !59): it does not prove another record, it only cannot be compared.
    if (stored === undefined || stored === null) {
      missing.push(`${formatPath(field.path)} (zadáno ${shown(field.value)})`);
      continue;
    }
    differing.push(`${formatPath(field.path)} (záznam nalezený klíčem ${shown(stored)}, zadáno ${shown(field.value)})`);
  }
  if (differing.length === 0 && missing.length > 0) {
    return (
      `Záznam, který ${tool} podle klíče našel, nevrátil hodnotu identifikátoru ${missing.join(", ")} — ` +
      "nejde ověřit, že kopie patří k tomuto záznamu, proto se nic neodeslalo. " +
      `Identifikátory z ${readTool} (id, year, guid) vynech: ${tool} najde záznam podle klíče (číslo dokladu, zkratka, …) ` +
      "a identifikátory stejně nezapisuje."
    );
  }
  if (differing.length === 0) return undefined;
  const stored = (name: string): unknown => (record ? record[name] : undefined);
  const found = ["id", "year"]
    .filter((name) => stored(name) !== undefined && stored(name) !== null)
    .map((name) => `${name} ${shown(stored(name))}`)
    .join(", ");
  return (
    `Kopie patří k jinému záznamu – klíč se změnit nedá. Pole ${differing.join(", ")} ` +
    `se liší od záznamu, který ${tool} podle klíče našel` +
    `${found ? ` (${found})` : ""} — nic se neodeslalo. ` +
    `${tool} hledá záznam jen podle klíče (číslo dokladu, zkratka, …); identifikátory z ${readTool} (id, year, guid) ` +
    "nezapisuje, jen je porovná. Chceš-li upravit tento záznam, načti ho jeho vlastním " +
    `${readTool} a pošli jeho id/year/guid (nebo je vynech); klíč existujícího záznamu přes update změnit nejde.`
  );
}

/** Compare a call's UnchangeableFields with the stored record (decision 17, #54, #55). */
export function checkUnchangeableFields(
  tool: string,
  fields: readonly UnchangeableField[],
  record: Record<string, unknown> | undefined,
): UnchangeableCheck {
  const readTool = WRITE_READ_SOURCES[writeEntity(tool)]?.tool ?? "get_*";
  const identity = identityMismatch(tool, readTool, fields, record);
  if (identity) return { error: identity, replacedItemFields: [] };
  const differing: string[] = [];
  const hints = new Set<string>();
  const replacedItemFields: string[] = [];
  const lists = new Map<string, { list: ReadonlyArray<string | number>; elements: Map<number, ListElementFields> }>();
  for (const field of fields) {
    const split = field.replacedList ? splitAtListIndex(field.path) : undefined;
    if (split) {
      const key = formatPath(split.list);
      let entry = lists.get(key);
      if (!entry) {
        entry = { list: split.list, elements: new Map() };
        lists.set(key, entry);
      }
      let element = entry.elements.get(split.index);
      if (!element) {
        element = { index: split.index, fields: [] };
        entry.elements.set(split.index, element);
      }
      element.fields.push({ field, rel: split.rel });
      continue;
    }
    if (field.identity) continue; // compared by identityMismatch()
    const stored = record ? storedValueAt(tool, record, field.path) : undefined;
    if (matchesStored(field.value, stored)) continue;
    const hint = hintText(field.hint);
    if (hint) hints.add(`${formatPath(field.path)}: ${hint}`);
    differing.push(`${formatPath(field.path)} (uloženo ${shown(stored ?? null)}, zadáno ${shown(field.value)})`);
  }
  let inItems = false;
  for (const { list, elements } of lists.values()) {
    const stored = record ? storedValueAt(tool, record, list) : undefined;
    const unpaired = new Set(pairListElements(stored, [...elements.values()]));
    for (const element of [...elements.values()].sort((a, b) => a.index - b.index)) {
      const paths = element.fields.map(({ field }) => formatPath(field.path));
      if (!unpaired.has(element)) {
        replacedItemFields.push(...paths);
        continue;
      }
      inItems = true;
      // „uloženo" = the stored element at the same index (what the agent most likely copied),
      // not a paired one — an unpaired element has no stored counterpart
      for (const { field } of element.fields) {
        const hint = hintText(field.hint);
        if (hint) hints.add(`${formatPath(field.path)}: ${hint}`);
        const at = record ? storedValueAt(tool, record, field.path) : undefined;
        differing.push(
          `${formatPath(field.path)} (uloženo u položky na stejném indexu ${shown(at ?? null)}, zadáno ${shown(field.value)})`,
        );
      }
    }
  }
  if (differing.length === 0) return { replacedItemFields };
  return {
    replacedItemFields,
    error:
      `Pole ${differing.join(", ")} ${differing.length === 1 ? "nejde" : "nejdou"} ` +
      `přes ${tool} změnit — nic se neodeslalo. ${tool} ${differing.length === 1 ? "toto pole" : "tato pole"} nezapisuje; ` +
      `hodnotu shodnou s uloženým záznamem (jak ji vrací ${readTool}) nástroj vynechá sám. ` +
      (hints.size > 0 ? `${[...hints].join(" ")} ` : "") +
      "Pole vynech, nebo ho změň přímo v Money." +
      (inItems
        ? " Položky se porovnávají podle pořadí („uloženo“ u položky = uložená položka na stejném indexu, ne spárovaná); položky nemají v API " +
          "identifikátor, takže každá zadaná položka s těmito poli se hledá mezi dalšími uloženými položkami v pořadí — " +
          "smazaná nebo vložená položka ani nová položka bez těchto polí nevadí, přeházené pořadí ano."
        : ""),
  };
}

/** Warning for equal item fields left out of an update that replaces the items. */
export function replacedItemFieldsWarning(tool: string, paths: readonly string[]): string {
  const readTool = WRITE_READ_SOURCES[writeEntity(tool)]?.tool ?? "get_*";
  return (
    `Pole ${paths.join(", ")} se shodují s uloženými položkami a neodesílají se (${tool} je nezapisuje). ` +
    `Položky se při úpravě nahrazují celé, takže je Money u nových položek nemusí zachovat — po importu je ověř přes ${readTool}.`
  );
}

/**
 * A strict ZodObject that first applies the level's rules for the keys its
 * read tool returns (see the module comment): read-only and empty values are
 * dropped, references and case aliases become parameters, a writable field
 * without a parameter or a reference that contradicts its parameter is refused.
 * Still a ZodObject with `unknownKeys: "strict"`, so the JSON Schema in
 * tools/list keeps `additionalProperties: false`.
 *
 * Warning: ZodObject's `.extend()` / `.partial()` / `.pick()` / `.omit()` /
 * `.merge()` build a plain ZodObject — the result is no longer a
 * KnownKeysObject, so the keys returned by get_* are refused instead of
 * handled (it stays strict). Build the derived schema from the raw shape and
 * pass it through rejectUnknownKeys() again instead.
 */
/**
 * The strict levels built by rejectUnknownKeys(): `schema instanceof
 * KnownKeysObject` tells them (each has its LevelRules, see levelRulesOf()).
 * A level is a plain strict zod object; the level's rules for the keys its
 * read tool returns run before zod validates it (see the module comment):
 * read-only and empty values are dropped, references and case aliases become
 * parameters, a writable field without a parameter or a reference that
 * contradicts its parameter is refused. Still a strict object, so the JSON
 * Schema in tools/list keeps `additionalProperties: false`.
 *
 * zod 4 (#66) gives a nested schema neither its argument path nor a way to
 * change the data its parent validates, so the outermost level parsed
 * prepares the whole argument tree at once (prepareTree), with full paths;
 * the nested levels then only validate.
 *
 * Warning: `.extend()` / `.partial()` / `.pick()` / `.omit()` / `.merge()`
 * build a plain object — the result is no longer a KnownKeysObject, so the
 * keys returned by get_* are refused instead of handled (it stays strict).
 * Build the derived schema from the raw shape and pass it through
 * rejectUnknownKeys() again instead.
 */
export type KnownKeysObject = z.ZodObject & { readonly levelRules: LevelRules | undefined };
export const KnownKeysObject = {
  [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === "object" && value !== null && LEVEL_RULES.has(value as Schema);
  },
};

/** The rules of a level built by rejectUnknownKeys() (undefined for an object built without a read). */
export function levelRulesOf(schema: Schema): LevelRules | undefined {
  return LEVEL_RULES.get(schema);
}

/** Argument objects prepared by an outer level during its parse (nested levels skip them). */
const PREPARED = new WeakSet<object>();

interface TreeAccumulator {
  problems: Problem[];
  /** UnchangeableFields of the nested levels, outer before inner (the order zod 3 gathered them in). */
  nested: UnchangeableField[];
  /** Those of the outermost level (they come last). */
  own: UnchangeableField[];
  prepared: object[];
}

/**
 * The argument tree with every level's rules applied (a copy where something
 * changed, the arguments stay untouched). Walks wrappers, pipes, lists and
 * nested objects as the schema has them; a list over its maximum is left to
 * zod, which refuses it before any element (#65).
 */
function prepareTree(schema: Schema, value: unknown, path: Array<string | number>, acc: TreeAccumulator, outer: boolean): unknown {
  if (value === undefined || value === null) return value;
  if (isInnerWrapper(schema)) return prepareTree(defOf(schema).innerType as Schema, value, path, acc, outer);
  const kind = kindOf(schema);
  if (kind === "pipe") return prepareTree(pipeTarget(schema), value, path, acc, outer);
  if (kind === "array") {
    if (!Array.isArray(value)) return value;
    const max = maxLengthOf(schema);
    if (max !== null && value.length > max) return value;
    const element = defOf(schema).element as Schema;
    let changed = false;
    const out = value.map((v, i) => {
      const next = prepareTree(element, v, [...path, i], acc, false);
      if (next !== v) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (kind !== "object" || !isPlainObject(value)) return value;
  const shape = shapeOf(schema);
  const rules = LEVEL_RULES.get(schema);
  let level = value;
  if (rules) {
    const r = prepareLevel(rules, shape, value, path);
    for (const problem of r.problems) acc.problems.push({ path: [...path, ...problem.path], message: problem.message });
    (outer ? acc.own : acc.nested).push(...r.unchangeable);
    if (r.changed || r.problems.length > 0) level = r.kept;
  }
  let out = level;
  for (const key of Object.keys(shape)) {
    if (!(key in level)) continue;
    const next = prepareTree(shape[key], level[key], [...path, key], acc, false);
    if (next === level[key]) continue;
    if (out === level) out = { ...level };
    out[key] = next;
  }
  PREPARED.add(out);
  acc.prepared.push(out);
  return out;
}

/**
 * The parse of a level: the outermost level parsed prepares the whole tree,
 * adds the problems as issues (zod validates the rest too, so the agent sees
 * every problem at once) and attaches the UnchangeableFields to the parsed
 * arguments (read by unchangeableFieldsOf()).
 */
function knownKeysRun(schema: Schema) {
  return (payload: ParsePayload, ctx: unknown, run: (p: ParsePayload, c: unknown) => ParsePayload | Promise<ParsePayload>) => {
    const data = payload.value;
    if (!isPlainObject(data) || PREPARED.has(data)) return run(payload, ctx);
    const acc: TreeAccumulator = { problems: [], nested: [], own: [], prepared: [] };
    payload.value = prepareTree(schema, data, [], acc, true);
    for (const problem of acc.problems) payload.issues.push({ code: "custom", path: problem.path, message: problem.message, input: data });
    const finish = (result: ParsePayload): ParsePayload => {
      for (const o of acc.prepared) PREPARED.delete(o);
      if (result.issues.length === 0) markUnchangeable(result.value, [...acc.nested, ...acc.own]);
      return result;
    };
    let result: ParsePayload | Promise<ParsePayload>;
    try {
      result = run(payload, ctx);
    } catch (error) {
      for (const o of acc.prepared) PREPARED.delete(o);
      throw error;
    }
    return result instanceof Promise ? result.then(finish) : finish(result);
  };
}

/** What the rules of one level made of its data (problems with paths relative to the level). */
interface PreparedLevel {
  kept: Record<string, unknown>;
  changed: boolean;
  problems: Problem[];
  unchangeable: UnchangeableField[];
}

/**
 * Apply a level's rules to its data (see the module comment): read-only and
 * empty values are dropped, references and case aliases become parameters, a
 * writable field without a parameter or a reference that contradicts its
 * parameter is a problem. `path` is the level's full argument path (messages
 * and UnchangeableField paths name it).
 */
function prepareLevel(
  rules: LevelRules,
  shape: RawShape,
  data: Record<string, unknown>,
  path: ReadonlyArray<string | number>,
): PreparedLevel {

    const base = [...path];
    const where = (rel: ReadonlyArray<string | number>): string => formatPath([...base, ...rel]);
    const kept: Record<string, unknown> = {};
    const problems: Problem[] = [];
    const mapped = new Map<string, { value: unknown; from: string }>();
    const unchangeable: UnchangeableField[] = [];
    let changed = false;

    const map = (param: string, value: unknown, from: string): void => {
      const earlier = mapped.get(param);
      if (earlier && !sameValue(earlier.value, value)) {
        problems.push({
          path: [param],
          message:
            `Pole ${earlier.from} (${shown(earlier.value)}) a ${from} (${shown(value)}) se liší — nic se neodeslalo. ` +
            `Obě se zapisují jako ${where([param])}; ponech jen jedno.`,
        });
        return;
      }
      if (!earlier) mapped.set(param, { value, from });
    };

    for (const [key, value] of Object.entries(data)) {
      if (key in shape) {
        // A parameter given as null (an unfilled field of get_*) counts as not given (#53)
        if (value === null && !acceptsNull(shape[key])) {
          changed = true;
          continue;
        }
        kept[key] = value;
        continue;
      }
      if (key !== "__typename" && !rules.read.has(key)) {
        kept[key] = value; // not returned by the read here: refused as unknown (typo)
        continue;
      }
      changed = true;
      if (isEmptyValue(value)) continue;
      // update_*: the identifiers of the copied record (id / year / guid of
      // get_*) are compared with the record the key finds — a copy of another
      // record with a changed key must not overwrite this one (#61)
      if (
        rules.top &&
        rules.compareWithStored &&
        RECORD_IDENTITY_FIELDS.includes(key) &&
        !rules.references.has(key) &&
        !rules.aliases.has(key) &&
        !rules.relocated.has(key)
      ) {
        unchangeable.push({ path: [key], value, replacedList: false, identity: true });
        continue;
      }
      if (rules.readOnly.has(key) || rules.createIdentifiers.has(key)) continue;
      const references = rules.references.get(key);
      if (references) {
        mapReference(rules, key, value, references, where, map, problems, unchangeable, base);
        continue;
      }
      const alias = rules.aliases.get(key);
      if (alias) {
        map(alias, value, where([key]));
        continue;
      }
      const relocated = rules.relocated.get(key);
      if (relocated) {
        map(relocated.join("."), value, where([key]));
        continue;
      }
      const through = rules.writtenThrough.get(key);
      // create_*: the domestic rate 0 / 1 of a CZK copy means „no foreign rate" (#57)
      if (!rules.compareWithStored && through?.dropOnCreate?.has(value)) continue;
      const hint: WriteHint = { params: rules.writtenBy.get(key), via: through ? where(through.input) : undefined };
      if (rules.compareWithStored) {
        unchangeable.push({ path: [...base, key], value, replacedList: rules.replacedList, hint });
        continue;
      }
      problems.push({ path: [key], message: notWritableMessage(rules, where([key]), hint) });
    }

    for (const [param, { value, from }] of mapped) {
      if (param.includes(".")) {
        relocate(kept, param.split("."), value, from, where, problems);
        continue;
      }
      const given = kept[param];
      if (given === undefined) {
        kept[param] = value;
      } else if (!sameValue(given, value)) {
        problems.push({
          path: [param],
          message:
            `Pole ${from} (${shown(value)}) se liší od parametru ${where([param])} (${shown(given)}) — nic se neodeslalo. ` +
            "Zadej jen jedno z nich, nebo stejnou hodnotu.",
        });
      }
    }

    return { kept, changed, problems, unchangeable };
}

/**
 * A scalar of the record written through a field of a nested object
 * parameter (`email` → `partnerAddress.email`, #57): added to that object
 * (a copy, the arguments stay untouched); a different value given there is
 * refused. The nested level then validates it as its own parameter.
 */
function relocate(
  kept: Record<string, unknown>,
  [head, leaf]: string[],
  value: unknown,
  from: string,
  where: (rel: ReadonlyArray<string | number>) => string,
  problems: Problem[],
): void {
  const target = kept[head];
  if (target === undefined || target === null) {
    kept[head] = { [leaf]: value };
    return;
  }
  if (!isPlainObject(target)) return; // the parameter's own validation refuses it
  const given = target[leaf];
  if (given === undefined || given === null) {
    kept[head] = { ...target, [leaf]: value };
  } else if (!sameValue(given, value)) {
    problems.push({
      path: [head, leaf],
      message:
        `Pole ${from} (${shown(value)}) se liší od parametru ${where([head, leaf])} (${shown(given)}) — nic se neodeslalo. ` +
        "Obě se zapisují jako jedno pole; zadej jen jedno z nich, nebo stejnou hodnotu.",
    });
  }
}

function mapReference(
  rules: LevelRules,
  key: string,
  value: unknown,
  references: readonly ReadReference[],
  where: (rel: ReadonlyArray<string | number>) => string,
  map: (param: string, value: unknown, from: string) => void,
  problems: Problem[],
  unchangeable: UnchangeableField[],
  base: ReadonlyArray<string | number>,
): void {
  if (!isPlainObject(value)) {
    problems.push({ path: [key], message: scalarReferenceMessage(rules, where([key]), references) });
    return;
  }
  let found = false;
  for (const ref of references) {
    let leaf: unknown = value;
    for (const part of ref.path.slice(1)) leaf = isPlainObject(leaf) ? leaf[part] : undefined;
    if (leaf === null || leaf === undefined) continue;
    if (!ref.field) found = true;
    map(ref.param, leaf, where(ref.path));
  }
  const startsWith = (path: readonly string[], prefix: readonly string[]): boolean =>
    prefix.every((p, i) => path[i] === p);
  // The rest of the reference: its own fields (name, id, …) stay with the
  // referenced record; a nested object holding a mapped field (an address of
  // partnerAddress, #57) is walked field by field, so only what no parameter
  // writes is compared (update_*) or refused (create_*).
  // `inputRel` = the input path of `rel` (it differs where the read nests the
  // value under another name: `address` of accounting documents is written as
  // `businessAddress`), so hints name the path Money really writes (#58).
  const walk = (
    obj: Record<string, unknown>,
    rel: readonly string[],
    inputRel: readonly string[],
    inputType: string | undefined,
    read: ReadTree,
  ): void => {
    const inputNames = inputFieldNames(inputType);
    const through = writtenThroughAt(read, inputType);
    for (const [child, sub] of Object.entries(obj)) {
      const path = [...rel, child];
      if (child === "__typename" || isEmptyValue(sub)) continue;
      if (references.some((r) => r.path.length === path.length && startsWith(r.path, path))) continue; // mapped
      if (rel.length === 1 && REFERENCE_DESCRIPTION_FIELDS.has(child)) continue;
      // Only what get_* really returns at this level can be a read-only part
      // of the copy; anything else is a typo or data without a parameter
      // (postalCode of get_company's businessAddress, #57 review): refused.
      if (!read.has(child)) {
        problems.push({ path, message: unknownKeysMessage([child], [...base, ...rel], [...read.keys()]) });
        continue;
      }
      const childThrough = through.get(child);
      const inInput = inputNames?.has(child.toLowerCase()) ?? false;
      if (inputNames && !inInput && !childThrough) {
        // The address-book link of a document partner (`partnerAddress.company`
        // of order and in-store documents) has no input field: a create_*
        // copy drops it, an update_* compares it with the stored link — a
        // different company must not vanish silently (#58, decision 17).
        if (child === ADDRESS_BOOK_LINK && rules.compareWithStored) {
          unchangeable.push({
            path: [...base, ...path],
            value: sub,
            replacedList: rules.replacedList,
            hint: { note: ADDRESS_BOOK_LINK_NOTE },
          });
        }
        continue; // read-only part
      }
      const childInputRel = childThrough ? [...inputRel, ...childThrough.input] : [...inputRel, child];
      if (isPlainObject(sub) && references.some((r) => r.path.length > path.length && startsWith(r.path, path))) {
        const childType =
          (inputType ? INPUT_TYPE_FIELDS[inputType]?.[child] : undefined) ||
          (childThrough ? inputPathType(inputType, childThrough.input) : undefined) ||
          undefined;
        walk(sub, path, childInputRel, childType, read.get(child) ?? EMPTY_TREE);
        continue;
      }
      // The input path Money writes the value by (a field of the same name, or
      // written through another path); the tool just has no parameter for it.
      const hint: WriteHint = { via: childThrough || inInput ? where(childInputRel) : undefined };
      if (rules.compareWithStored) {
        unchangeable.push({ path: [...base, ...path], value: sub, replacedList: rules.replacedList, hint });
        continue;
      }
      problems.push({ path, message: notWritableMessage(rules, where(path), hint) });
    }
  };
  const keyThrough = rules.writtenThrough.get(key);
  walk(value, [key], keyThrough ? [...keyThrough.input] : [key], rules.referenceInputs.get(key), rules.read.get(key) ?? EMPTY_TREE);
  const keys = references.filter((r) => !r.field);
  if (!found && keys.length > 0) {
    problems.push({
      path: [key],
      message:
        `Pole ${where([key])} nemá vyplněný klíč (${keys.map((r) => r.path.slice(1).join(".")).join(" / ")}) — ` +
        // The parameter at its full path (`partnerAddress.guid`, not `guid`, #58)
        `nic se neodeslalo. Odkaz zadej parametrem ${[...new Set(keys.map((r) => where([r.param])))].join(" / ")}.`,
    });
  }
}

/** Equal values of a mapped reference and its parameter (scalars; strings compared exactly). */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** A strict level: unknown keys refused with the Czech list of the known ones, the level's rules registered. */
function knownKeysObject(shape: RawShape, source: Schema | undefined, rules: LevelRules | undefined): KnownKeysObject {
  const error = (issue: { code?: string; keys?: string[]; path?: PropertyKey[] }) =>
    issue.code === "unrecognized_keys"
      ? unknownKeysMessage(issue.keys ?? [], (issue.path ?? []) as Array<string | number>, Object.keys(shape))
      : undefined;
  const strict = z.never();
  const schema = (
    source ? rebuild(source, { shape, catchall: strict, error }) : z.strictObject(shape, { error })
  ) as unknown as KnownKeysObject;
  LEVEL_RULES.set(schema, rules);
  Object.defineProperty(schema, "levelRules", { get: () => LEVEL_RULES.get(schema), enumerable: false, configurable: true });
  hookRun(schema, knownKeysRun(schema));
  return schema;
}

/** The write tool a schema is built for, for the level rules. */
interface WriteContext {
  tool: string;
  readTool: string | undefined;
  /** WRITE_READ_SOURCES `fields`: top-level parameter → read / input field of another name. */
  fields?: Readonly<Record<string, string>>;
}

/**
 * `read` / `inputType` are what the read tool returns and what the mutation's
 * input type holds at the level of `schema`: the object at input path
 * `items[]` gets the `items` selection and the item input type, never those of
 * the top level or of another nested object.
 */
function strictDeep(
  schema: Schema,
  read: ReadTree,
  inputType: string | undefined,
  context: WriteContext,
  inList: boolean,
  top: boolean,
  listElement = false,
): Schema {
  const deeper = (s: Schema, list = inList, element = listElement): Schema =>
    strictDeep(s, read, inputType, context, list, top, element);
  const kind = kindOf(schema);
  if (kind === "object") {
    const shape = shapeOf(schema);
    const inputFields = inputType ? (INPUT_TYPE_FIELDS[inputType] ?? {}) : {};
    const fields = top ? (context.fields ?? {}) : {};
    const next: Record<string, Schema> = {};
    for (const [key, value] of Object.entries(shape)) {
      const childInput = inputFields[key] || (fields[key] ? inputFields[fields[key]] : "") || undefined;
      next[key] = strictDeep(value, read.get(key) ?? EMPTY_TREE, childInput, context, inList, false);
    }
    return knownKeysObject(next, schema, buildLevelRules(next, read, inputType, context, inList, top, listElement));
  }
  if (isInnerWrapper(schema)) return rebuild(schema, { innerType: deeper(defOf(schema).innerType as Schema) });
  // rebuild() keeps the list's cap (it refuses an oversized list before its elements, #65)
  if (kind === "array") return rebuild(schema, { element: deeper(defOf(schema).element as Schema, true, true) });
  if (kind === "pipe") return withPipeTarget(schema, deeper(pipeTarget(schema)));
  if (kind === "union") return rebuild(schema, { options: (defOf(schema).options as Schema[]).map((o) => deeper(o)) });
  return schema;
}

/**
 * The input schema of a write tool: the shape as a strict object, recursively
 * (every nested object, objects in lists, optional / nullable / default /
 * effects / union wrappers). At each level the keys the read tool returns
 * there are handled by the level's rules (see KnownKeysObject); `read` is what
 * the read tool returns (readTreeForWriteTool), `toolName` names the write
 * tool, whose mutation's input type tells read-only fields from writable ones.
 * Without `toolName` (tests) no input type is known: read keys are then
 * handled as references / aliases where they match a parameter and otherwise
 * refused when not empty.
 */
export function rejectUnknownKeys(shape: RawShape, read: ReadTree, toolName?: string): KnownKeysObject {
  const entity = toolName ? writeEntity(toolName) : undefined;
  const source = entity ? WRITE_READ_SOURCES[entity] : undefined;
  const context: WriteContext = {
    tool: toolName ?? "nástroj",
    readTool: source?.tool,
    fields: source?.fields,
  };
  const inputType = toolName ? MUTATION_INPUT_TYPES[toolNameToMutationField(toolName)] : undefined;
  return strictDeep(z.object(shape), read, inputType, context, false, true) as KnownKeysObject;
}
