/**
 * MCP tool definitions for warehouse domain:
 * articles, warehouse stocks, warehouses, and in-store documents.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import {
  LIST_ARTICLES,
  GET_ARTICLE,
  LIST_WAREHOUSE_STOCKS,
  GET_WAREHOUSE_STOCK,
  LIST_WAREHOUSES,
  LIST_RECEIVED_SLIPS,
  LIST_ISSUED_SLIPS,
  LIST_SALE_SLIPS,
  LIST_TRANSFER_NOTES,
  LIST_RECEIVED_DELIVERY_NOTES,
  LIST_ISSUED_DELIVERY_NOTES,
  LIST_STOCK_TAKINGS,
  LIST_PRODUCTION_NOTES,
  LIST_STOCK_TAKING_DOCUMENTS,
  LIST_STOCK_TAKING_TYPES,
  GET_RECEIVED_SLIP,
  GET_ISSUED_SLIP,
  GET_SALE_SLIP,
  GET_TRANSFER_NOTE,
  GET_RECEIVED_DELIVERY_NOTE,
  GET_ISSUED_DELIVERY_NOTE,
  GET_STOCK_TAKING_DOCUMENT,
} from "../graphql/queries/warehouse.js";
import {
  CREATE_ARTICLE,
  UPDATE_ARTICLE,
  DELETE_ARTICLE,
  CREATE_WAREHOUSE_STOCK,
  UPDATE_WAREHOUSE_STOCK,
  DELETE_WAREHOUSE_STOCK,
  CREATE_RECEIVED_SLIP,
  CREATE_ISSUED_SLIP,
  CREATE_SALE_SLIP,
  CREATE_TRANSFER_NOTE,
  UPDATE_RECEIVED_SLIP,
  UPDATE_ISSUED_SLIP,
  UPDATE_SALE_SLIP,
  UPDATE_TRANSFER_NOTE,
  UPDATE_RECEIVED_DELIVERY_NOTE,
  UPDATE_ISSUED_DELIVERY_NOTE,
  DELETE_RECEIVED_SLIP,
  DELETE_ISSUED_SLIP,
  DELETE_SALE_SLIP,
  DELETE_TRANSFER_NOTE,
  DELETE_RECEIVED_DELIVERY_NOTE,
  DELETE_ISSUED_DELIVERY_NOTE,
  CREATE_RECEIVED_DELIVERY_NOTE,
  CREATE_ISSUED_DELIVERY_NOTE,
  CREATE_STOCK_TAKING_DOCUMENT,
  UPDATE_STOCK_TAKING_DOCUMENT,
  DELETE_STOCK_TAKING_DOCUMENT,
} from "../graphql/mutations/warehouse.js";
import { toPaginationArgs } from "../helpers/pagination.js";
import {
  buildWhere,
  buildOrder,
  DOCUMENT_TIE_BREAKERS,
  dateRangeFilter,
  eqFilter,
  containsFilter,
} from "../helpers/filters.js";
import {
  toolError,
  toolListResponse,
  withErrorHandler,
} from "../helpers/response.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import {
  createKeyAdvice,
  createKeyNote,
  eqKey,
  executeDocumentCreate,
  executeKeyedCreate,
  givenKeyValue,
  CreateKeyRefusedError,
  type CreateKey,
} from "../helpers/document-number-check.js";
import { withCreateYear } from "../helpers/definition-xml-transfer.js";
import {
  CREATE_KEY_CHECK_ARTICLE,
  CREATE_KEY_CHECK_WAREHOUSE,
  CREATE_KEY_CHECK_WAREHOUSE_STOCK,
  CREATE_NUMBER_CHECK_ISSUED_DELIVERY_NOTE,
  CREATE_KEY_CHECK_STOCK_TAKING_DOCUMENT,
  CREATE_NUMBER_CHECK_ISSUED_SLIP,
  CREATE_NUMBER_CHECK_RECEIVED_DELIVERY_NOTE,
  CREATE_NUMBER_CHECK_RECEIVED_SLIP,
  CREATE_NUMBER_CHECK_SALE_SLIP,
  CREATE_NUMBER_CHECK_TRANSFER_NOTE,
} from "../graphql/queries/create-lookups.js";
import { numericalSeriePrefixField } from "../helpers/document-fields.js";
import { executeGuardedUpdate, keyedLookup, q, resolveSingleId } from "../helpers/update-guard.js";
import { unverifiedItemsBlock } from "../helpers/replaced-blocks.js";
import {
  LOOKUP_ARTICLES,
  LOOKUP_STOCK_TAKING_DOCUMENTS,
  LOOKUP_WAREHOUSES,
  LOOKUP_WAREHOUSE_STOCKS,
  IN_STORE_DOCUMENT_LOOKUPS,
} from "../graphql/queries/lookups.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
  createYearField,
  deleteYearField,
} from "../helpers/types.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import {
  documentDetailDescription,
  documentDetailKeyFields,
  documentDetailWhere,
  fetchDocumentDetail,
  fetchRecordById,
  type DocumentDetailKeyParams,
} from "../helpers/document-detail.js";
import {
  LOOKUP_DELETE_ARTICLE,
  LOOKUP_DELETE_ISSUED_DELIVERY_NOTE,
  LOOKUP_DELETE_ISSUED_SLIP,
  LOOKUP_DELETE_RECEIVED_DELIVERY_NOTE,
  LOOKUP_DELETE_RECEIVED_SLIP,
  LOOKUP_DELETE_SALE_SLIP,
  LOOKUP_DELETE_STOCK_TAKING_DOCUMENT,
  LOOKUP_DELETE_TRANSFER_NOTE,
  LOOKUP_DELETE_WAREHOUSE_STOCK,
  type DeleteLookup,
} from "../graphql/queries/delete-lookups.js";

// ── Sale prices (prodejní ceny zásoby) ───────────────────────────────────────

const roundingSystemEnum = z.enum([
  "UNDEFINED", "HUNDREDTHS", "TENTHS", "UNITS", "DOZENS", "HUNDREDS", "THOUSANDS", "TENS_OF_THOUSANDS",
]);
const roundingModeEnum = z.enum(["MATHEMATICALLY", "UP", "DOWN"]);

const salePriceDefinitionBaseSchema = z.object({
  priceLevelShortCut: z
    .string()
    .optional()
    .describe("Zkratka cenové hladiny (viz list_price_levels). Bez zadání = výchozí prodejní cena zásoby."),
  price: z.number().nonnegative().describe("Prodejní cena za hlavní měrnou jednotku"),
  limit: z
    .number()
    .nonnegative()
    .optional()
    .describe("Množstevní limit (od kolika MJ cena platí). Bez zadání = bez limitu."),
  currencyCode: z.string().optional().describe("Kód měny cenové hladiny (např. EUR). Bez zadání = domácí měna."),
});

/** Sale price of a new warehouse stock — falls back to "without VAT, rounded to hundredths". */
const salePriceDefinitionCreateSchema = salePriceDefinitionBaseSchema.extend({
  isWithVat: z.boolean().default(false).describe("true = cena je včetně DPH, false = bez DPH (výchozí)"),
  roundingSystem: roundingSystemEnum
    .default("HUNDREDTHS")
    .describe("Řád zaokrouhlení prodejní ceny (výchozí HUNDREDTHS = na haléře)"),
  roundingMode: roundingModeEnum.default("MATHEMATICALLY").describe("Způsob zaokrouhlení (výchozí MATHEMATICALLY)"),
});

/**
 * Sale price sent by an update — no Zod `.default()`: a defaulted `isWithVat`
 * would silently flip an existing with-VAT price to without-VAT, a defaulted
 * rounding would silently reset it. All three are therefore mandatory
 * (`roundingSystem` / `roundingMode` are non-null in `DefinitionSalePriceInput`).
 */
const salePriceDefinitionUpdateSchema = salePriceDefinitionBaseSchema.extend({
  isWithVat: z.boolean().describe("Povinné: true = cena je včetně DPH, false = bez DPH"),
  roundingSystem: roundingSystemEnum.describe(
    "Povinné: řád zaokrouhlení prodejní ceny (HUNDREDTHS = na haléře, UNITS = na koruny, ...)",
  ),
  roundingMode: roundingModeEnum.describe("Povinné: způsob zaokrouhlení (MATHEMATICALLY, UP, DOWN)"),
});

const salePricesDescription =
  "Prodejní ceny zásoby – jedna položka = jedna cenová hladina s pevnou cenou (způsob výpočtu CUSTOM). " +
  "Ověř výsledek přes get_warehouse_stock (definitionSalePrices).";
const salePricesOverrateField = z
  .boolean()
  .optional()
  .describe("true = přepsat stávající definice prodejních cen zásoby zadanými (jinak rozhoduje výchozí chování Money)");

const salePriceCreateFields = {
  salePrices: z.array(salePriceDefinitionCreateSchema).min(1).optional().describe(salePricesDescription),
  salePricesOverrate: salePricesOverrateField,
};

const salePriceUpdateFields = {
  salePrices: z
    .array(salePriceDefinitionUpdateSchema)
    .min(1)
    .optional()
    .describe(salePricesDescription + " U každé ceny uveď isWithVat, roundingSystem a roundingMode."),
  salePricesOverrate: salePricesOverrateField,
};

type SalePriceDefinition =
  | z.infer<typeof salePriceDefinitionCreateSchema>
  | z.infer<typeof salePriceDefinitionUpdateSchema>;

/** Map simple MCP sale price params to Money S3 `DefinitionSalePriceInput[]`. */
function buildDefinitionSalePrices(
  salePrices: SalePriceDefinition[] | undefined,
): Record<string, unknown>[] | undefined {
  if (salePrices === undefined) return undefined;
  return salePrices.map((sp) =>
    cleanInput({
      priceLevel: sp.priceLevelShortCut !== undefined ? { shortCut: sp.priceLevelShortCut } : undefined,
      currency: sp.currencyCode !== undefined ? { code: sp.currencyCode } : undefined,
      isWithVat: sp.isWithVat,
      roundingSystem: sp.roundingSystem,
      roundingMode: sp.roundingMode,
      salePricesMethod: "CUSTOM",
      salePrices: [cleanInput({ price: sp.price, limit: sp.limit })],
    }),
  );
}

// ── Shared Zod schemas ─────────────────────────────────────────────────────

const stockPriceTypeEnum = z.enum(["WITHOUT_VAT", "WITH_VAT", "ONLY_BASE"]);

// Item fields shared by create and update; vatRate/priceType are added per
// variant (optional on create, required on update).
const stockItemBaseSchema = z.object({
  description: z.string().describe("Popis položky"),
  amount: z.number().optional().describe("Množství (počet měrných jednotek)"),
  unitPriceHc: z.number().optional().describe("Jednotková cena v domácí měně"),
  unitPrice: z.number().optional().describe("Jednotková cena"),
  discountPercentage: z.number().optional().describe("Sleva na položce (%)"),
  warehouseCode: z.string().optional().describe("Kód skladu pro položku"),
  articleGuid: z.string().optional().describe("GUID artiklu pro položku"),
  note: z.string().optional().describe("Poznámka k položce"),
  purchasePrice: z.number().optional().describe("Nákupní cena"),
  weight: z.number().optional().describe("Hmotnost"),
  centreShortCut: z.string().optional().describe("Zkratka střediska položky"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky položky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti položky"),
  priceLevelShortCut: z.string().optional().describe("Zkratka cenové hladiny položky (get_* ji vrací jako priceLevel.shortCut)"),
});

/**
 * The deprecated alias `unitOfMeasure` was removed (#41). The Zod object strips
 * unknown keys, so without this check an old caller would silently lose the
 * quantity; instead the call is refused with a clear hint to use `amount`.
 */
function rejectRemovedUnitOfMeasure<T extends z.ZodType>(item: T) {
  return z.preprocess((value, ctx) => {
    if (value !== null && typeof value === "object" && "unitOfMeasure" in value) {
      ctx.addIssue({
        code: "custom",
        path: ["unitOfMeasure"],
        message: "Parametr unitOfMeasure byl odebrán – množství položky zadej v parametru amount.",
      });
    }
    return value;
  }, item);
}

/** Item of a new in-store document — VAT rate / price type may be left to Money S3. */
const stockItemCreateSchema = stockItemBaseSchema.extend({
  vatRate: z.number().optional().describe("Sazba DPH (%)"),
  priceType: stockPriceTypeEnum.optional().describe("Typ ceny"),
});

type StockItemParams = z.infer<typeof stockItemCreateSchema>;

function buildStockItemInput(item: StockItemParams): Record<string, unknown> {
  const input: Record<string, unknown> = { description: item.description };
  // `StockItemInput.unitOfMeasure` is deprecated in Money S3; only `amount` is sent (#21).
  if (item.amount !== undefined) input.amount = item.amount;
  if (item.unitPriceHc !== undefined) input.unitPriceHc = item.unitPriceHc;
  if (item.unitPrice !== undefined) input.unitPrice = item.unitPrice;
  if (item.vatRate !== undefined) input.vatRate = item.vatRate;
  if (item.priceType !== undefined) input.priceType = item.priceType;
  if (item.note !== undefined) input.note = item.note;
  if (item.purchasePrice !== undefined) input.purchasePrice = item.purchasePrice;
  if (item.weight !== undefined) input.weight = item.weight;
  if (item.warehouseCode !== undefined) input.warehouse = { code: item.warehouseCode };
  if (item.articleGuid !== undefined) input.article = { guid: item.articleGuid };
  if (item.discountPercentage !== undefined) input.discountPercentage = item.discountPercentage;
  if (item.centreShortCut !== undefined) input.centre = { shortCut: item.centreShortCut };
  if (item.jobOrderShortCut !== undefined) input.jobOrder = { shortCut: item.jobOrderShortCut };
  if (item.operationShortCut !== undefined) input.operation = { shortCut: item.operationShortCut };
  if (item.priceLevelShortCut !== undefined) input.priceLevel = { shortCut: item.priceLevelShortCut };
  return input;
}

// ── In-store document filter/input schemas ──────────────────────────────────

const inStoreDocumentFilterSchema = {
  ...paginationFields,
  dateFrom: z.string().optional().describe("Datum vystavení od (YYYY-MM-DD)"),
  dateTo: z.string().optional().describe("Datum vystavení do (YYYY-MM-DD)"),
  documentNumber: z.string().optional().describe("Číslo dokladu (přesná shoda)"),
  variableSymbol: z.string().optional().describe("Variabilní symbol (přesná shoda)"),
  description: z.string().optional().describe("Popis dokladu (přesná shoda)"),
  partnerIco: z.string().optional().describe("IČO partnera (přesná shoda)"),
  year: yearSchema.optional().describe("Účetní rok"),
  sortBy: z.enum(["dateOfIssue", "documentNumber", "dateOfStockMovement"]).default("dateOfIssue").describe("Řazení podle"),
  sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
};

function buildInStoreDocumentWhere(params: {
  dateFrom?: string; dateTo?: string; documentNumber?: string;
  variableSymbol?: string; description?: string; partnerIco?: string; year?: number;
}): Record<string, unknown> | undefined {
  return buildWhere({
    dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
    documentNumber: eqFilter(params.documentNumber),
    variableSymbol: eqFilter(params.variableSymbol),
    description: eqFilter(params.description),
    year: eqFilter(params.year),
    partnerAddress: params.partnerIco
      ? { identificationNumber: eqFilter(params.partnerIco) }
      : undefined,
  });
}

const inStoreDocumentInputSchema = z.object({
  documentNumber: z.string().optional().describe("Číslo dokladu"),
  description: z.string().optional().describe("Popis dokladu"),
  dateOfIssue: z.string().describe("Datum vystavení (YYYY-MM-DD)"),
  dateOfStockMovement: z.string().optional().describe("Datum skladového pohybu (YYYY-MM-DD)"),
  note: z.string().optional().describe("Poznámka"),
  variableSymbol: z.string().optional().describe("Variabilní symbol"),
  orderNumber: z.string().optional().describe("Číslo objednávky"),
  numericalSeriePrefix: numericalSeriePrefixField,
  centreShortCut: z.string().optional().describe("Zkratka střediska"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti"),
  currencyCode: z.string().optional().describe("Kód měny (např. EUR)"),
  partnerIdentificationNumber: z.string().optional().describe("IČO partnera"),
  partnerName: z.string().optional().describe("Název partnera"),
  transferWarehouseCode: z.string().optional().describe("Kód cílového skladu (pro převodky)"),
  items: z.array(rejectRemovedUnitOfMeasure(stockItemCreateSchema)).min(1).describe("Položky dokladu (min. 1)"),
});

type InStoreDocumentInputParams = z.infer<typeof inStoreDocumentInputSchema>;

function buildInStoreDocumentInput(params: InStoreDocumentInputParams): Record<string, unknown> {
  const input: Record<string, unknown> = {
    dateOfIssue: params.dateOfIssue,
    items: params.items.map(buildStockItemInput),
  };
  if (params.documentNumber !== undefined) input.documentNumber = params.documentNumber;
  if (params.description !== undefined) input.description = params.description;
  if (params.dateOfStockMovement !== undefined) input.dateOfStockMovement = params.dateOfStockMovement;
  if (params.note !== undefined) input.note = params.note;
  if (params.variableSymbol !== undefined) input.variableSymbol = params.variableSymbol;
  if (params.orderNumber !== undefined) input.orderNumber = params.orderNumber;
  if (params.numericalSeriePrefix !== undefined) input.numericalSerie = { prefix: params.numericalSeriePrefix };
  if (params.centreShortCut !== undefined) input.centre = { shortCut: params.centreShortCut };
  if (params.jobOrderShortCut !== undefined) input.jobOrder = { shortCut: params.jobOrderShortCut };
  if (params.operationShortCut !== undefined) input.operation = { shortCut: params.operationShortCut };
  if (params.currencyCode !== undefined) input.currency = { code: params.currencyCode };
  if (params.transferWarehouseCode !== undefined) input.transferWarehouse = { code: params.transferWarehouseCode };
  if (params.partnerIdentificationNumber !== undefined || params.partnerName !== undefined) {
    input.partnerAddress = cleanInput({
      identificationNumber: params.partnerIdentificationNumber,
      businessAddress: params.partnerName !== undefined ? { name: params.partnerName } : undefined,
    });
  }
  return input;
}

// ── In-store document update schema ────────────────────────────────────────
// Deliberately has no numericalSeriePrefix and its builder never sends
// `numericalSerie` — that could renumber an existing document.

// Money S3 changes only a few header fields when a stock document is updated and
// never its items or stock movements (verified 2026-12-17, TEST agenda 019,
// received slip MCPT24PR1, #24 — as the Seyfor XML manual says): `items: []` and
// a changed item list were both accepted with "Při opravě dokladu došlo
// k aktualizaci pouze vybraných údajů na hlavičce dokladu"; of the header only
// `description` and `documentTitle` changed — note, dateOfIssue,
// dateOfStockMovement, textBeforePrices / textBehindPrices, variableSymbol,
// orderNumber, receivedDocumentNumber, pairingSymbol, documentType and the
// partner stayed. The tool therefore offers only those two fields and sends
// `items: []` (UpdateInStoreDocument.items is non-null). A get_* copy carrying
// other fields is compared with the stored document (#54): equal → left out,
// different → refused.

const inStoreDocumentUpdateSchema = z.object({
  documentNumber: z.string().describe("Číslo dokladu (identifikátor pro aktualizaci)"),
  description: z.string().optional().describe("Popis dokladu"),
  documentTitle: z.string().optional().describe("Nadpis dokladu"),
});

type InStoreDocumentUpdateParams = z.infer<typeof inStoreDocumentUpdateSchema>;

function buildInStoreDocumentUpdateInput(params: InStoreDocumentUpdateParams): Record<string, unknown> {
  const input: Record<string, unknown> = {
    documentNumber: params.documentNumber,
    // Required by the schema; Money ignores items of a stock document update anyway.
    items: [],
  };
  if (params.description !== undefined) input.description = params.description;
  if (params.documentTitle !== undefined) input.documentTitle = params.documentTitle;
  return input;
}

/** Description of every in-store document update_* (#24). */
export const IN_STORE_UPDATE_NOTE =
  " Money S3 u skladového dokladu při opravě mění jen popis (description) a nadpis (documentTitle) — položky, " +
  "skladové pohyby, data, symboly, texty, poznámku ani partnera ne (ověřeno). Ostatní údaje i položky uprav přímo " +
  "v Money, nebo doklad smaž a založ znovu.";

// ── In-store document delete schema ────────────────────────────────────────

const inStoreDocumentDeleteSchema = {
  id: idSchema.describe("ID dokladu ke smazání"),
  year: deleteYearField,
};

// ── Helpers: register update/delete for in-store document types ────────────

interface InStoreDocTypeConfig {
  typeName: string;
  /** Collection root used for the read-before-write lookup. */
  root: keyof typeof IN_STORE_DOCUMENT_LOOKUPS;
  varName: string;
  updateMutation: string;
  deleteMutation: string;
  updateMutationKey: string;
  deleteMutationKey: string;
  czNameGenitive: string;
  /** Czech entity name for delete messages, e.g. "Příjemka". */
  czName: string;
  /** Read-before-delete lookup (#16). */
  deleteLookup: DeleteLookup;
  /** Detail query of get_<typeName> (#20). */
  getQuery: string;
}

function registerInStoreDocumentGetTool(
  server: McpServer,
  client: MoneyS3Client,
  cfg: InStoreDocTypeConfig,
): void {
  defineTool(
    server,
    `get_${cfg.typeName}`,
    `Vrátí detail ${cfg.czNameGenitive} včetně položek (stockItems). ${documentDetailDescription()} ` +
      `Položky skladového dokladu update_${cfg.typeName} nemění (Money je při opravě ignoruje). ` +
      "Nákupní cenu položek (purchasePrice) Money API nevrací.",
    documentDetailKeyFields,
    withErrorHandler(async (params: DocumentDetailKeyParams) => {
      const key = documentDetailWhere(params);
      if ("error" in key) return toolError(key.error);
      return fetchDocumentDetail(client, {
        query: cfg.getQuery,
        root: cfg.root,
        where: key.where,
        label: key.label,
        czName: cfg.czName.charAt(0).toLowerCase() + cfg.czName.slice(1),
      });
    }),
  );
}

function registerInStoreDocumentUpdateTool(
  server: McpServer,
  client: MoneyS3Client,
  toolName: string,
  description: string,
  cfg: InStoreDocTypeConfig,
): void {
  defineTool(
    server,
    toolName,
    description,
    inStoreDocumentUpdateSchema.shape,
    withErrorHandler(async (params: InStoreDocumentUpdateParams) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber"],
        documentYear: true,
        buildVariables: (p) => ({ [cfg.varName]: buildInStoreDocumentUpdateInput(p) }),
        lookup: () => ({
          query: IN_STORE_DOCUMENT_LOOKUPS[cfg.root],
          root: cfg.root,
          where: { documentNumber: { eq: params.documentNumber } },
          label: `číslo dokladu ${q(params.documentNumber)}`,
          mode: "unique",
        }),
        mutation: cfg.updateMutation,
        mutationKey: cfg.updateMutationKey,
      }),
    ),
  );
}

function registerInStoreDocumentDeleteTool(
  server: McpServer,
  client: MoneyS3Client,
  toolName: string,
  description: string,
  cfg: InStoreDocTypeConfig,
): void {
  defineTool(
    server,
    toolName,
    description,
    inStoreDocumentDeleteSchema,
    withErrorHandler(async (params: { id: number; year?: number }) =>
      executeGuardedDelete(client, {
        lookup: cfg.deleteLookup,
        entity: cfg.czName,
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: cfg.deleteMutation,
        mutationKey: cfg.deleteMutationKey,
        inputName: cfg.varName,
      }),
    ),
  );
}

// ── Register all warehouse tools ────────────────────────────────────────────

export function registerWarehouseTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // ── Articles ────────────────────────────────────────────────────────────

  defineTool(
    server,
    "list_articles",
    "Vypíše skladové karty (artikly) s filtrováním dle názvu, kódu, čárového kódu. Použij pro vyhledání artiklu.",
    {
      ...paginationFields,
      description: z.string().optional().describe("Popis artiklu (obsahuje)"),
      shortcut: z.string().optional().describe("Zkratka artiklu (obsahuje)"),
      barCode: z.string().optional().describe("Čárový kód (přesná shoda)"),
      catalogue: z.string().optional().describe("Katalogové číslo (přesná shoda)"),
      plu: z.string().optional().describe("PLU kód (přesná shoda)"),
      sortBy: z.enum(["description", "shortcut", "lastChange"]).default("description").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({
        description: containsFilter(params.description),
        shortcut: containsFilter(params.shortcut),
        barCode: eqFilter(params.barCode),
        catalogue: eqFilter(params.catalogue),
        plu: eqFilter(params.plu),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(LIST_ARTICLES, { skip, take, where, order });

      return toolListResponse(result.articles.items, result.articles.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_article",
    "Zobrazí detail artiklu (skladové karty) podle ID. Vrací kompletní informace včetně měrné jednotky, DPH, EAN.",
    { id: idSchema.describe("ID artiklu") },
    withErrorHandler(async (params) =>
      fetchRecordById(client, {
        query: GET_ARTICLE,
        root: "articles",
        id: params.id,
        notFound: `Artikl s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "artiklům",
      }),
    ),
  );

  defineTool(
    server,
    "create_article",
    "Vytvoří nový artikl (skladovou kartu). Zadej popis, zkratku, měrnou jednotku a další vlastnosti." +
      createKeyNote("artikl se zadaným GUID, čárovým kódem, katalogem ani PLU", "update_article"),
    {
      description: z.string().describe("Popis artiklu"),
      shortCut: z.string().optional().describe("Zkratka artiklu"),
      note: z.string().optional().describe("Poznámka"),
      mainMeasureUnit: z.string().optional().describe("Hlavní měrná jednotka (např. ks, kg, m)"),
      barCode: z.string().optional().describe("Čárový kód"),
      catalogue: z.string().optional().describe("Katalogové číslo"),
      plu: z.string().optional().describe("PLU kód"),
      purchaseVatRate: z.number().optional().describe("Sazba DPH pro nákup (%)"),
      salesVatRate: z.number().optional().describe("Sazba DPH pro prodej (%)"),
      warranty: z.number().int().optional().describe("Délka záruky"),
      guid: z.string().optional().describe("GUID artiklu (volitelné)"),
    },
    withErrorHandler(async (params) => {
      const article = cleanInput({
        description: params.description,
        shortCut: params.shortCut,
        note: params.note,
        mainMeasureUnit: params.mainMeasureUnit,
        barCode: params.barCode,
        catalogue: params.catalogue,
        plu: params.plu,
        purchaseVatRate: params.purchaseVatRate,
        salesVatRate: params.salesVatRate,
        warranty: params.warranty,
        guid: params.guid,
      });
      // The keys update_article / the article XML import pair by: GUID, bar code, catalogue, PLU (#69).
      // Not the shortcut — it is not guaranteed unique, so an existing one must not refuse the create.
      // An empty (or white-space) value counts as not given; edge white space is refused (#71).
      const keys: CreateKey[] = [];
      const articleKey = (field: string, given: string | undefined, label: string, other: string): void => {
        const value = givenKeyValue(given);
        if (value === undefined) return;
        keys.push(eqKey(CREATE_KEY_CHECK_ARTICLE, field, value, `Artikl s ${label} ${q(value)}`, createKeyAdvice("update_article", other), { required: false }));
      };
      articleKey("guid", params.guid, "GUID", "jiný GUID (nebo ho vynech)");
      articleKey("barCode", params.barCode, "čárovým kódem", "jiný čárový kód");
      articleKey("catalogue", params.catalogue, "katalogovým číslem", "jiné katalogové číslo");
      articleKey("plu", params.plu, "PLU", "jiné PLU");
      return executeKeyedCreate(client, keys, { kind: "notYearly" }, () =>
        executeMutationWithCheck(client, CREATE_ARTICLE, { article }, "createArticle"),
      );
    }),
  );

  defineTool(
    server,
    "update_article",
    "Aktualizuje existující artikl (skladovou kartu). Zadej GUID artiklu a pole k aktualizaci. Money S3 páruje artikl podle katalogového čísla, čárového kódu nebo PLU (ne podle GUID) — server doplní uložené hodnoty; aspoň jedna z nich musí zůstat beze změny, artikl bez nich upravit nejde.",
    {
      guid: z.string().describe("GUID artiklu k aktualizaci"),
      description: z.string().optional().describe("Nový popis"),
      shortCut: z.string().optional().describe("Nová zkratka"),
      note: z.string().optional().describe("Nová poznámka"),
      mainMeasureUnit: z.string().optional().describe("Nová hlavní měrná jednotka"),
      barCode: z.string().optional().describe("Nový čárový kód"),
      catalogue: z.string().optional().describe("Nové katalogové číslo"),
      plu: z.string().optional().describe("Nový PLU kód"),
      purchaseVatRate: z.number().optional().describe("Nová sazba DPH pro nákup (%)"),
      salesVatRate: z.number().optional().describe("Nová sazba DPH pro prodej (%)"),
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["guid"],
        buildVariables: (params) => {
          const article = cleanInput({
            guid: params.guid,
            description: params.description,
            shortCut: params.shortCut,
            note: params.note,
            mainMeasureUnit: params.mainMeasureUnit,
            barCode: params.barCode,
            catalogue: params.catalogue,
            plu: params.plu,
            purchaseVatRate: params.purchaseVatRate,
            salesVatRate: params.salesVatRate,
          });

          return { article };
        },
        lookup: () => keyedLookup({
          query: LOOKUP_ARTICLES,
          root: "articles",
          primary: [{ field: "guid", value: params.guid, label: "GUID" }],
          others: [{ field: "barCode", value: params.barCode, label: "čárový kód" }, { field: "catalogue", value: params.catalogue, label: "katalog" }, { field: "plu", value: params.plu, label: "PLU" }],
        }),
        mutation: UPDATE_ARTICLE,
        mutationKey: "updateArticle",
        // Money pairs an article by catalogue, bar code or PLU — whichever matches —, never by
        // GUID or shortcut (verified 2026-12-17, agenda 019, #24): GUID alone → -20002.
        pairBy: ["catalogue", "barCode", "plu"],
        pairByMode: "any",
        pairByMissing:
          "Artikl nemá katalogové číslo, čárový kód ani PLU (nebo je úprava mění všechny) — Money S3 páruje úpravu " +
          "artiklu jen podle nich (podle GUID ani zkratky ne), takže by ho nenašlo. Nech aspoň jeden z nich beze změny, " +
          "případně artiklu doplň katalogové číslo přímo v Money.",
      }),
    ),
  );

  defineTool(
    server,
    "delete_article",
    "Smaže artikl (skladovou kartu) podle ID. Záznam se před smazáním načte a ověří; když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID artiklu ke smazání (zjistíš přes list_articles)"),
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ARTICLE,
        entity: "Artikl",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: false,
        mutation: DELETE_ARTICLE,
        mutationKey: "deleteArticle",
        inputName: "article",
      }),
    ),
  );

  // ── Warehouse Stocks ──────────────────────────────────────────────────

  defineTool(
    server,
    "list_warehouse_stocks",
    "Vypíše skladové zásoby s filtrováním dle popisu, zkratky, čárového kódu. Zobrazuje aktuální množství, ceny, sklad.",
    {
      ...paginationFields,
      description: z.string().optional().describe("Popis zásoby (přesná shoda)"),
      shortCut: z.string().optional().describe("Zkratka zásoby (přesná shoda)"),
      barCode: z.string().optional().describe("Čárový kód (přesná shoda)"),
      catalogue: z.string().optional().describe("Katalogové číslo (přesná shoda)"),
      plu: z.string().optional().describe("PLU kód (přesná shoda)"),
      sortBy: z.enum(["description", "shortCut"]).default("description").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({
        description: eqFilter(params.description),
        shortCut: eqFilter(params.shortCut),
        barCode: eqFilter(params.barCode),
        catalogue: eqFilter(params.catalogue),
        plu: eqFilter(params.plu),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut", "warehouse.id"]);

      const result = await client.query<CollectionResponse>(LIST_WAREHOUSE_STOCKS, { skip, take, where, order });

      return toolListResponse(result.warehouseStocks.items, result.warehouseStocks.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_warehouse_stock",
    "Zobrazí detail skladové zásoby podle ID. Vrací kompletní informace včetně množství, cen, skladu, artiklu.",
    { id: idSchema.describe("ID skladové zásoby") },
    withErrorHandler(async (params) =>
      fetchRecordById(client, {
        query: GET_WAREHOUSE_STOCK,
        root: "warehouseStocks",
        id: params.id,
        notFound: `Skladová zásoba s ID ${params.id} nebyla nalezena.`,
        czPluralDative: "skladovým zásobám",
      }),
    ),
  );

  defineTool(
    server,
    "create_warehouse_stock",
    "Vytvoří novou skladovou zásobu. Zadej artikl (guid), sklad (kód) a další vlastnosti." +
      createKeyNote("zásoba téhož artiklu na tomtéž skladu", "update_warehouse_stock"),
    {
      articleGuid: z.string().describe("GUID artiklu"),
      warehouseCode: z.string().describe("Kód skladu"),
      note: z.string().optional().describe("Poznámka"),
      purchaseVatRate: z.number().optional().describe("Sazba DPH pro nákup (%)"),
      salesVatRate: z.number().optional().describe("Sazba DPH pro prodej (%)"),
      lastPurchasePrice: z.number().optional().describe("Poslední nákupní cena"),
      ...salePriceCreateFields,
    },
    withErrorHandler(async (params) => {
      const warehouseStock = cleanInput({
        article: { guid: params.articleGuid },
        warehouse: { code: params.warehouseCode },
        note: params.note,
        purchaseVatRate: params.purchaseVatRate,
        salesVatRate: params.salesVatRate,
        lastPurchasePrice: params.lastPurchasePrice,
        definitionSalePrices: buildDefinitionSalePrices(params.salePrices),
        salePricesOverrate: params.salePricesOverrate,
      });
      // Key = article + warehouse (as update_warehouse_stock). IWarehouseStockFilterInput filters both
      // by numeric id only, so resolve them first; a missing article or warehouse has no stock (#69).
      const stockKey: CreateKey = {
        lookup: CREATE_KEY_CHECK_WAREHOUSE_STOCK,
        // Both references are required and must not be blank or padded with white space (#71).
        inputs: { articleGuid: params.articleGuid, warehouseCode: params.warehouseCode },
        where: async () => {
          const articleId = await singleIdOrNone(client, CREATE_KEY_CHECK_ARTICLE, { guid: { eq: params.articleGuid } }, `artikl GUID ${q(params.articleGuid)}`);
          const warehouseId = await singleIdOrNone(client, CREATE_KEY_CHECK_WAREHOUSE, { code: { eq: params.warehouseCode } }, `sklad ${q(params.warehouseCode)}`);
          if (articleId === undefined || warehouseId === undefined) return undefined;
          return { article: { id: { eq: articleId } }, warehouse: { id: { eq: warehouseId } } };
        },
        subject: `Zásoba artiklu GUID ${q(params.articleGuid)} na skladu ${q(params.warehouseCode)}`,
        advice: createKeyAdvice("update_warehouse_stock", "jiný artikl nebo sklad"),
      };
      return executeKeyedCreate(client, [stockKey], { kind: "notYearly" }, () =>
        executeMutationWithCheck(client, CREATE_WAREHOUSE_STOCK, { warehouseStock }, "createWarehouseStock"),
      );
    }),
  );

  // ── Warehouses (read-only list) ───────────────────────────────────────

  defineTool(
    server,
    "list_warehouses",
    "Vypíše seznam skladů. Použij pro zjištění dostupných skladů a jejich kódů.",
    {
      ...paginationFields,
      name: z.string().optional().describe("Název skladu (přesná shoda)"),
      code: z.string().optional().describe("Kód skladu (přesná shoda)"),
      sortBy: z.enum(["name", "code"]).default("name").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({
        name: eqFilter(params.name),
        code: eqFilter(params.code),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(LIST_WAREHOUSES, { skip, take, where, order });

      return toolListResponse(result.warehouses.items, result.warehouses.totalCount, params.page, params.pageSize);
    }),
  );

  // ── Received Slips (Příjemky) ─────────────────────────────────────────

  defineTool(
    server,
    "list_received_slips",
    "Vypíše příjemky (skladové příjmové doklady) s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_RECEIVED_SLIPS, { skip, take, where, order });

      return toolListResponse(result.receivedSlips.items, result.receivedSlips.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "create_received_slip",
    "Vytvoří příjemku (skladový příjmový doklad). Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const receivedSlip = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_SLIP, czName: "příjemka" }, params, CREATE_RECEIVED_SLIP, { receivedSlip }, "createReceivedSlip");
    }),
  );

  // ── Issued Slips (Výdejky) ────────────────────────────────────────────

  defineTool(
    server,
    "list_issued_slips",
    "Vypíše výdejky (skladové výdajové doklady) s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_ISSUED_SLIPS, { skip, take, where, order });

      return toolListResponse(result.issuedSlips.items, result.issuedSlips.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "create_issued_slip",
    "Vytvoří výdejku (skladový výdajový doklad). Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const issuedSlip = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_SLIP, czName: "výdejka" }, params, CREATE_ISSUED_SLIP, { issuedSlip }, "createIssuedSlip");
    }),
  );

  // ── Sale Slips (Prodejky) ─────────────────────────────────────────────

  defineTool(
    server,
    "list_sale_slips",
    "Vypíše prodejky (prodejní doklady) s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_SALE_SLIPS, { skip, take, where, order });

      return toolListResponse(result.saleSlips.items, result.saleSlips.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "create_sale_slip",
    "Vytvoří prodejku (prodejní doklad). Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const saleSlip = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_SALE_SLIP, czName: "prodejka" }, params, CREATE_SALE_SLIP, { saleSlip }, "createSaleSlip");
    }),
  );

  // ── Transfer Notes (Převodky) ─────────────────────────────────────────

  defineTool(
    server,
    "list_transfer_notes",
    "Vypíše převodky (skladové převodové doklady) s filtrováním dle data, čísla dokladu.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_TRANSFER_NOTES, { skip, take, where, order });

      return toolListResponse(result.transferNotes.items, result.transferNotes.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "create_transfer_note",
    "Vytvoří převodku (skladový převod mezi sklady). Zadej datum, cílový sklad (transferWarehouseCode, jiný než sklad položek) a položky.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      // Money refuses a transfer to the warehouse the stock is on (verified 2026-12-17, #78:
      // „[-30122] Zásobu … nelze převést na stejný sklad, na kterém se nachází!“) — say it before sending.
      if (params.transferWarehouseCode === undefined) {
        return toolError("Převodka potřebuje cílový sklad (transferWarehouseCode) — nic se do Money neodeslalo.");
      }
      const target = params.transferWarehouseCode.trim().toLowerCase();
      const same = params.items.filter((i) => i.warehouseCode !== undefined && i.warehouseCode.trim().toLowerCase() === target);
      if (same.length > 0) {
        return toolError(
          `Cílový sklad převodky (${params.transferWarehouseCode}) je stejný jako sklad položky ` +
            `${same.map((i) => `„${i.description}“`).join(", ")} — Money převod na stejný sklad odmítne ` +
            "([-30122]). Zadej jiný cílový sklad (list_warehouses). Nic se do Money neodeslalo.",
        );
      }
      const transferNote = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_TRANSFER_NOTE, czName: "převodka" }, params, CREATE_TRANSFER_NOTE, { transferNote }, "createTransferNote");
    }),
  );

  // ── Received Delivery Notes (Přijaté dodací listy) ──────────────────────

  defineTool(
    server,
    "list_received_delivery_notes",
    "Vypíše přijaté dodací listy s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(LIST_RECEIVED_DELIVERY_NOTES, { skip, take, where, order });
      return toolListResponse(result.receivedDeliveryNotes.items, result.receivedDeliveryNotes.totalCount, params.page, params.pageSize);
    }),
  );

  // ── Issued Delivery Notes (Vydané dodací listy) ─────────────────────────

  defineTool(
    server,
    "list_issued_delivery_notes",
    "Vypíše vydané dodací listy s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(LIST_ISSUED_DELIVERY_NOTES, { skip, take, where, order });
      return toolListResponse(result.issuedDeliveryNotes.items, result.issuedDeliveryNotes.totalCount, params.page, params.pageSize);
    }),
  );

  // ── Stock Takings (Inventury) ───────────────────────────────────────────

  defineTool(
    server,
    "list_stock_takings",
    "Vypíše inventury (skladové inventarizace) s filtrováním dle roku.",
    {
      ...paginationFields,
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: z.enum(["dateOfStockTaking", "stockTakingNumber"]).default("dateOfStockTaking").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({ year: eqFilter(params.year) });
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(LIST_STOCK_TAKINGS, { skip, take, where, order });
      return toolListResponse(result.stockTakings.items, result.stockTakings.totalCount, params.page, params.pageSize);
    }),
  );

  // ── Update / Delete Warehouse Stock ─────────────────────────────────────

  defineTool(
    server,
    "update_warehouse_stock",
    "Aktualizuje skladovou zásobu včetně prodejních cen. Identifikace přes artikl (guid) a sklad (kód nebo GUID).",
    {
      articleGuid: z.string().describe("GUID artiklu"),
      warehouseCode: z.string().optional().describe("Kód skladu"),
      warehouseGuid: z.string().optional().describe("GUID skladu (použij, pokud sklad nemá kód)"),
      note: z.string().optional().describe("Nová poznámka"),
      purchaseVatRate: z.number().optional().describe("Nová sazba DPH pro nákup (%)"),
      salesVatRate: z.number().optional().describe("Nová sazba DPH pro prodej (%)"),
      lastPurchasePrice: z.number().optional().describe("Nová poslední nákupní cena"),
      ...salePriceUpdateFields,
    },
    withErrorHandler(async (params) => {
      if (params.warehouseCode === undefined && params.warehouseGuid === undefined) {
        return toolError("Zadej sklad: warehouseCode nebo warehouseGuid.");
      }
      return executeGuardedUpdate(client, {
        params,
        keys: ["articleGuid", "warehouseCode", "warehouseGuid"],
        buildVariables: (p) => ({
          warehouseStock: cleanInput({
            article: { guid: p.articleGuid },
            warehouse: cleanInput({ code: p.warehouseCode, guid: p.warehouseGuid }),
            note: p.note,
            purchaseVatRate: p.purchaseVatRate,
            salesVatRate: p.salesVatRate,
            lastPurchasePrice: p.lastPurchasePrice,
            definitionSalePrices: buildDefinitionSalePrices(p.salePrices),
            salePricesOverrate: p.salePricesOverrate,
          }),
        }),
        // IWarehouseStockFilterInput filters article and warehouse by numeric id
        // only, so resolve both first, then check the stock itself.
        lookup: async (c) => {
          const articleId = await resolveSingleId(c, {
            query: LOOKUP_ARTICLES,
            root: "articles",
            where: { guid: { eq: params.articleGuid } },
            label: `artikl GUID ${q(params.articleGuid)}`,
          });
          // Code and GUID both identify the warehouse: each one given must match.
          const warehouseId = await resolveSingleId(c, keyedLookup({
            query: LOOKUP_WAREHOUSES,
            root: "warehouses",
            primary: [
              { field: "code", value: params.warehouseCode, label: "sklad" },
              { field: "guid", value: params.warehouseGuid, label: "sklad GUID" },
            ],
          }));
          return {
            query: LOOKUP_WAREHOUSE_STOCKS,
            root: "warehouseStocks",
            where: { article: { id: { eq: articleId } }, warehouse: { id: { eq: warehouseId } } },
            label: `artikl GUID ${q(params.articleGuid)} na skladu ${q(params.warehouseCode ?? params.warehouseGuid)}`,
            mode: "unique",
          };
        },
        mutation: UPDATE_WAREHOUSE_STOCK,
        mutationKey: "updateWarehouseStock",
      });
    }),
  );

  defineTool(
    server,
    "delete_warehouse_stock",
    "Smaže skladovou zásobu podle ID. Záznam se před smazáním načte a ověří; když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID skladové zásoby ke smazání (zjistíš přes list_warehouse_stocks)"),
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_WAREHOUSE_STOCK,
        entity: "Skladová zásoba",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: false,
        mutation: DELETE_WAREHOUSE_STOCK,
        mutationKey: "deleteWarehouseStock",
        inputName: "warehouseStock",
      }),
    ),
  );

  // ── Production Notes (Výrobní listy) ──────────────────────────────────────

  defineTool(
    server,
    "list_production_notes",
    "Vypíše výrobní listy s filtrováním dle data, čísla dokladu, partnera.",
    inStoreDocumentFilterSchema,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildInStoreDocumentWhere(params);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(LIST_PRODUCTION_NOTES, { skip, take, where, order });
      return toolListResponse(result.productionNotes.items, result.productionNotes.totalCount, params.page, params.pageSize);
    }),
  );

  // ── Stock Taking Documents (Inventurní doklady) ───────────────────────────

  defineTool(
    server,
    "list_stock_taking_documents",
    "Vypíše inventurní doklady s filtrováním dle roku, popisu nebo ID inventury.",
    {
      ...paginationFields,
      year: yearSchema.optional().describe("Účetní rok"),
      description: z.string().optional().describe("Popis inventurního dokladu (přesná shoda)"),
      stockTakingId: z.number().int().optional().describe("ID inventury"),
      sortBy: z.enum(["stockTakingDocumentId", "lastChangeDate"]).default("lastChangeDate").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({
        year: eqFilter(params.year),
        description: eqFilter(params.description),
        stockTakingId: eqFilter(params.stockTakingId),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(LIST_STOCK_TAKING_DOCUMENTS, { skip, take, where, order });
      return toolListResponse(result.stockTakingDocuments.items, result.stockTakingDocuments.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_stock_taking_document",
    "Vrátí detail jednoho inventurního dokladu včetně položek (spočítaná množství inventoryAmount). Doklad se dohledá podle ID inventury a čísla inventurního dokladu (stejný identifikátor jako update_stock_taking_document); neexistující nebo nejednoznačný doklad (stejný klíč v různých letech) odmítne – pak zadej year. Když odpověď obsahuje outputTruncated, položky jsou neúplné.",
    {
      stockTakingId: idSchema.describe("ID inventury"),
      stockTakingDocumentId: idSchema.describe("Číslo (ID) inventurního dokladu"),
      year: yearSchema.optional().describe("Účetní rok (nepovinné)"),
    },
    withErrorHandler(async (params) => {
      const where: Record<string, unknown> = {
        stockTakingId: { eq: params.stockTakingId },
        stockTakingDocumentId: { eq: params.stockTakingDocumentId },
      };
      if (params.year !== undefined) where.year = { eq: params.year };
      return fetchDocumentDetail(client, {
        query: GET_STOCK_TAKING_DOCUMENT,
        root: "stockTakingDocuments",
        where,
        label: `inventura ${params.stockTakingId}, inventurní doklad ${params.stockTakingDocumentId}` +
          (params.year !== undefined ? `, rok ${params.year}` : ""),
        czName: "inventurní doklad",
        acceptsId: false,
      });
    }),
  );

  // ── Stock Taking Types (Typy inventur) ────────────────────────────────────

  defineTool(
    server,
    "list_stock_taking_types",
    "Vypíše typy inventur.",
    {
      ...paginationFields,
      sortBy: z.enum(["name", "shortCut"]).default("name").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);
      const result = await client.query<CollectionResponse>(LIST_STOCK_TAKING_TYPES, { skip, take, order });
      return toolListResponse(result.stockTakingTypes.items, result.stockTakingTypes.totalCount, params.page, params.pageSize);
    }),
  );

  // ── In-store document Update / Delete tools (6 doc types) ─────────────────

  const inStoreDocTypes: InStoreDocTypeConfig[] = [
    {
      typeName: "received_slip",
      root: "receivedSlips",
      varName: "receivedSlip",
      updateMutation: UPDATE_RECEIVED_SLIP,
      deleteMutation: DELETE_RECEIVED_SLIP,
      updateMutationKey: "updateReceivedSlip",
      deleteMutationKey: "deleteReceivedSlip",
      czNameGenitive: "příjemky",
      czName: "Příjemka",
      deleteLookup: LOOKUP_DELETE_RECEIVED_SLIP,
      getQuery: GET_RECEIVED_SLIP,
    },
    {
      typeName: "issued_slip",
      root: "issuedSlips",
      varName: "issuedSlip",
      updateMutation: UPDATE_ISSUED_SLIP,
      deleteMutation: DELETE_ISSUED_SLIP,
      updateMutationKey: "updateIssuedSlip",
      deleteMutationKey: "deleteIssuedSlip",
      czNameGenitive: "výdejky",
      czName: "Výdejka",
      deleteLookup: LOOKUP_DELETE_ISSUED_SLIP,
      getQuery: GET_ISSUED_SLIP,
    },
    {
      typeName: "sale_slip",
      root: "saleSlips",
      varName: "saleSlip",
      updateMutation: UPDATE_SALE_SLIP,
      deleteMutation: DELETE_SALE_SLIP,
      updateMutationKey: "updateSaleSlip",
      deleteMutationKey: "deleteSaleSlip",
      czNameGenitive: "prodejky",
      czName: "Prodejka",
      deleteLookup: LOOKUP_DELETE_SALE_SLIP,
      getQuery: GET_SALE_SLIP,
    },
    {
      typeName: "transfer_note",
      root: "transferNotes",
      varName: "transferNote",
      updateMutation: UPDATE_TRANSFER_NOTE,
      deleteMutation: DELETE_TRANSFER_NOTE,
      updateMutationKey: "updateTransferNote",
      deleteMutationKey: "deleteTransferNote",
      czNameGenitive: "převodky",
      czName: "Převodka",
      deleteLookup: LOOKUP_DELETE_TRANSFER_NOTE,
      getQuery: GET_TRANSFER_NOTE,
    },
    {
      typeName: "received_delivery_note",
      root: "receivedDeliveryNotes",
      varName: "receivedDeliveryNote",
      updateMutation: UPDATE_RECEIVED_DELIVERY_NOTE,
      deleteMutation: DELETE_RECEIVED_DELIVERY_NOTE,
      updateMutationKey: "updateReceivedDeliveryNote",
      deleteMutationKey: "deleteReceivedDeliveryNote",
      czNameGenitive: "přijatého dodacího listu",
      czName: "Přijatý dodací list",
      deleteLookup: LOOKUP_DELETE_RECEIVED_DELIVERY_NOTE,
      getQuery: GET_RECEIVED_DELIVERY_NOTE,
    },
    {
      typeName: "issued_delivery_note",
      root: "issuedDeliveryNotes",
      varName: "issuedDeliveryNote",
      updateMutation: UPDATE_ISSUED_DELIVERY_NOTE,
      deleteMutation: DELETE_ISSUED_DELIVERY_NOTE,
      updateMutationKey: "updateIssuedDeliveryNote",
      deleteMutationKey: "deleteIssuedDeliveryNote",
      czNameGenitive: "vydaného dodacího listu",
      czName: "Vydaný dodací list",
      deleteLookup: LOOKUP_DELETE_ISSUED_DELIVERY_NOTE,
      getQuery: GET_ISSUED_DELIVERY_NOTE,
    },
  ];

  for (const cfg of inStoreDocTypes) {
    registerInStoreDocumentGetTool(server, client, cfg);

    registerInStoreDocumentUpdateTool(
      server,
      client,
      `update_${cfg.typeName}`,
      `Aktualizuje existující doklad (${cfg.czNameGenitive}). Identifikace přes číslo dokladu; před zápisem se doklad načte a neexistující nebo nejednoznačné číslo se odmítne.` + IN_STORE_UPDATE_NOTE,
      cfg,
    );

    registerInStoreDocumentDeleteTool(
      server,
      client,
      `delete_${cfg.typeName}`,
      `Smaže doklad (${cfg.czNameGenitive}) podle ID. Doklad se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného dokladu.`,
      cfg,
    );
  }

  // ── Create Delivery Notes (Dodací listy) ──────────────────────────────────

  defineTool(
    server,
    "create_received_delivery_note",
    "Vytvoří přijatý dodací list. Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const receivedDeliveryNote = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_DELIVERY_NOTE, czName: "přijatý dodací list" }, params, CREATE_RECEIVED_DELIVERY_NOTE, { receivedDeliveryNote }, "createReceivedDeliveryNote");
    }),
  );

  defineTool(
    server,
    "create_issued_delivery_note",
    "Vytvoří vydaný dodací list. Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const issuedDeliveryNote = buildInStoreDocumentInput(params);
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_DELIVERY_NOTE, czName: "vydaný dodací list" }, params, CREATE_ISSUED_DELIVERY_NOTE, { issuedDeliveryNote }, "createIssuedDeliveryNote");
    }),
  );

  // ── Stock Taking Document CRUD (Inventurní doklady) ───────────────────────

  defineTool(
    server,
    "create_stock_taking_document",
    "Vytvoří inventurní doklad. Zadej ID inventury a číslo inventurního dokladu." +
      createKeyNote("inventurní doklad s tímto číslem v té inventuře v cílovém účetním roce", "update_stock_taking_document"),
    {
      stockTakingDocumentId: z.number().int().describe("Číslo (ID) inventurního dokladu"),
      stockTakingId: z.number().int().describe("ID inventury"),
      description: z.string().optional().describe("Popis"),
      checkedByEmployee: z.string().optional().describe("Zaměstnanec provádějící kontrolu"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const stockTakingDocument = cleanInput({
        stockTakingDocumentId: params.stockTakingDocumentId,
        stockTakingId: params.stockTakingId,
        description: params.description,
        checkedByEmployee: params.checkedByEmployee,
        note: params.note,
      });
      // Key = stockTakingId + stockTakingDocumentId (as update_stock_taking_document, #68) in the target year.
      const key: CreateKey = {
        lookup: CREATE_KEY_CHECK_STOCK_TAKING_DOCUMENT,
        where: () => ({ stockTakingId: { eq: params.stockTakingId }, stockTakingDocumentId: { eq: params.stockTakingDocumentId } }),
        subject: `Inventurní doklad ${params.stockTakingDocumentId} v inventuře ${params.stockTakingId}`,
        advice: createKeyAdvice("update_stock_taking_document", "jiné číslo inventurního dokladu (stockTakingDocumentId), které v té inventuře ještě není"),
      };
      return executeKeyedCreate(client, [key], { kind: "agendaYear", year: params.year }, (year) => {
        // Written into the year that was checked (#69).
        const request = withCreateYear(CREATE_STOCK_TAKING_DOCUMENT, { stockTakingDocument }, "createStockTakingDocument", year);
        return executeMutationWithCheck(client, request.mutation, request.variables, "createStockTakingDocument");
      });
    }),
  );

  defineTool(
    server,
    "update_stock_taking_document",
    "Aktualizuje inventurní doklad. Zadej ID inventury a číslo inventurního dokladu. Doklad s položkami se odmítne: nástroj položky neposílá a Money by je při úpravě smazalo.",
    {
      stockTakingDocumentId: z.number().int().describe("Číslo (ID) inventurního dokladu"),
      stockTakingId: z.number().int().describe("ID inventury"),
      description: z.string().optional().describe("Nový popis"),
      checkedByEmployee: z.string().optional().describe("Nový zaměstnanec provádějící kontrolu"),
      note: z.string().optional().describe("Nová poznámka"),
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["stockTakingId", "stockTakingDocumentId"],
        documentYear: true,
        buildVariables: (params) => {
          const stockTakingDocument = cleanInput({
            stockTakingDocumentId: params.stockTakingDocumentId,
            stockTakingId: params.stockTakingId,
            description: params.description,
            checkedByEmployee: params.checkedByEmployee,
            note: params.note,
          });

          return { stockTakingDocument };
        },
        lookup: () => ({
          query: LOOKUP_STOCK_TAKING_DOCUMENTS,
          root: "stockTakingDocuments",
          where: { stockTakingId: { eq: params.stockTakingId }, stockTakingDocumentId: { eq: params.stockTakingDocumentId } },
          label: `inventura ${params.stockTakingId}, inventurní doklad ${params.stockTakingDocumentId}`,
          mode: "unique",
        }),
        mutation: UPDATE_STOCK_TAKING_DOCUMENT,
        mutationKey: "updateStockTakingDocument",
        replacedBlocks: { input: "stockTakingDocument", blocks: [unverifiedItemsBlock("items")] },
      }),
    ),
  );

  defineTool(
    server,
    "delete_stock_taking_document",
    "Smaže inventurní doklad podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_stock_taking_documents)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_STOCK_TAKING_DOCUMENT,
        entity: "Inventurní doklad",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_STOCK_TAKING_DOCUMENT,
        mutationKey: "deleteStockTakingDocument",
        inputName: "stockTakingDocument",
      }),
    ),
  );
}

/**
 * The id of the single record `where` finds (key check of create_warehouse_stock, #69):
 * undefined when there is none; several → CreateKeyRefusedError (a permanent refusal, no
 * „Zkus to znovu.“ — a retry finds the same records); a malformed answer → error, the check fails.
 */
async function singleIdOrNone(
  client: MoneyS3Client,
  lookup: { query: string; root: string },
  where: Record<string, unknown>,
  label: string,
): Promise<number | undefined> {
  const result = await client.query<CollectionResponse>(lookup.query, { where });
  const page = result?.[lookup.root];
  const items = page?.items ?? [];
  const totalCount = page?.totalCount ?? items.length;
  if (items.length === 0 && totalCount === 0) return undefined;
  if (totalCount > 1 || items.length > 1) {
    const found = Math.max(totalCount, items.length);
    throw new CreateKeyRefusedError(
      `${label.charAt(0).toUpperCase()}${label.slice(1)} není v agendě jednoznačný (nalezeno ${found}), ` +
        "zásobu nejde jednoznačně ověřit — nic se neodeslalo.",
    );
  }
  const id = items[0]?.id;
  if (items.length !== 1 || typeof id !== "number") {
    throw new Error(`${label}: neúplná odpověď (nalezeno ${totalCount}, načteno ${items.length})`);
  }
  return id;
}
