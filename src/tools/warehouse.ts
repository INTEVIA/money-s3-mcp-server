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
  dateRangeFilter,
  eqFilter,
  containsFilter,
} from "../helpers/filters.js";
import {
  toolSuccess,
  toolError,
  toolListResponse,
  withErrorHandler,
} from "../helpers/response.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import { executeGuardedUpdate, keyedLookup, q, resolveSingleId } from "../helpers/update-guard.js";
import {
  LOOKUP_ARTICLES,
  LOOKUP_STOCK_TAKING_DOCUMENTS,
  LOOKUP_WAREHOUSES,
  LOOKUP_WAREHOUSE_STOCKS,
  IN_STORE_DOCUMENT_LOOKUPS,
} from "../graphql/queries/lookups.js";
import {
  paginationFields,
  cleanInput,
  type CollectionResponse,
} from "../helpers/types.js";

// ── Sale prices (prodejní ceny zásoby) ───────────────────────────────────────

const salePriceDefinitionSchema = z.object({
  priceLevelShortCut: z
    .string()
    .optional()
    .describe("Zkratka cenové hladiny (viz list_price_levels). Bez zadání = výchozí prodejní cena zásoby."),
  price: z.number().nonnegative().describe("Prodejní cena za hlavní měrnou jednotku"),
  isWithVat: z.boolean().default(false).describe("true = cena je včetně DPH, false = bez DPH (výchozí)"),
  limit: z
    .number()
    .nonnegative()
    .optional()
    .describe("Množstevní limit (od kolika MJ cena platí). Bez zadání = bez limitu."),
  currencyCode: z.string().optional().describe("Kód měny cenové hladiny (např. EUR). Bez zadání = domácí měna."),
  roundingSystem: z
    .enum(["UNDEFINED", "HUNDREDTHS", "TENTHS", "UNITS", "DOZENS", "HUNDREDS", "THOUSANDS", "TENS_OF_THOUSANDS"])
    .default("HUNDREDTHS")
    .describe("Řád zaokrouhlení prodejní ceny (výchozí HUNDREDTHS = na haléře)"),
  roundingMode: z
    .enum(["MATHEMATICALLY", "UP", "DOWN"])
    .default("MATHEMATICALLY")
    .describe("Způsob zaokrouhlení (výchozí MATHEMATICALLY)"),
});

const salePriceFields = {
  salePrices: z
    .array(salePriceDefinitionSchema)
    .min(1)
    .optional()
    .describe(
      "Prodejní ceny zásoby – jedna položka = jedna cenová hladina s pevnou cenou (způsob výpočtu CUSTOM). " +
        "Ověř výsledek přes get_warehouse_stock (definitionSalePrices).",
    ),
  salePricesOverrate: z
    .boolean()
    .optional()
    .describe("true = přepsat stávající definice prodejních cen zásoby zadanými (jinak rozhoduje výchozí chování Money)"),
};

type SalePriceDefinition = z.infer<typeof salePriceDefinitionSchema>;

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

const stockItemSchema = z.object({
  description: z.string().describe("Popis položky"),
  unitOfMeasure: z.number().optional().describe("Počet měrných jednotek (množství)"),
  unitPriceHc: z.number().optional().describe("Jednotková cena v domácí měně"),
  unitPrice: z.number().optional().describe("Jednotková cena"),
  vatRate: z.number().optional().describe("Sazba DPH (%)"),
  priceType: z.enum(["WITHOUT_VAT", "WITH_VAT"]).optional().describe("Typ ceny"),
  warehouseCode: z.string().optional().describe("Kód skladu pro položku"),
  articleGuid: z.string().optional().describe("GUID artiklu pro položku"),
  note: z.string().optional().describe("Poznámka k položce"),
  purchasePrice: z.number().optional().describe("Nákupní cena"),
  weight: z.number().optional().describe("Hmotnost"),
});

type StockItemParams = z.infer<typeof stockItemSchema>;

function buildStockItemInput(item: StockItemParams): Record<string, unknown> {
  const input: Record<string, unknown> = { description: item.description };
  if (item.unitOfMeasure !== undefined) input.unitOfMeasure = item.unitOfMeasure;
  if (item.unitPriceHc !== undefined) input.unitPriceHc = item.unitPriceHc;
  if (item.unitPrice !== undefined) input.unitPrice = item.unitPrice;
  if (item.vatRate !== undefined) input.vatRate = item.vatRate;
  if (item.priceType !== undefined) input.priceType = item.priceType;
  if (item.note !== undefined) input.note = item.note;
  if (item.purchasePrice !== undefined) input.purchasePrice = item.purchasePrice;
  if (item.weight !== undefined) input.weight = item.weight;
  if (item.warehouseCode !== undefined) input.warehouse = { code: item.warehouseCode };
  if (item.articleGuid !== undefined) input.article = { guid: item.articleGuid };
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
  year: z.number().int().optional().describe("Účetní rok"),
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
  numericalSeriePrefix: z.string().optional().describe("Prefix číselné řady"),
  centreShortCut: z.string().optional().describe("Zkratka střediska"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti"),
  currencyCode: z.string().optional().describe("Kód měny (např. EUR)"),
  partnerIdentificationNumber: z.string().optional().describe("IČO partnera"),
  partnerName: z.string().optional().describe("Název partnera"),
  transferWarehouseCode: z.string().optional().describe("Kód cílového skladu (pro převodky)"),
  items: z.array(stockItemSchema).min(1).describe("Položky dokladu (min. 1)"),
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

const inStoreDocumentUpdateSchema = z.object({
  documentNumber: z.string().describe("Číslo dokladu (identifikátor pro aktualizaci)"),
  description: z.string().optional().describe("Popis dokladu"),
  dateOfIssue: z.string().optional().describe("Datum vystavení (YYYY-MM-DD)"),
  note: z.string().optional().describe("Poznámka"),
  // UpdateInStoreDocument.items is `[StockItemInput]!` — the API rejects an
  // update without the items field, so the tool requires the full item list.
  items: z
    .array(stockItemSchema)
    .min(1)
    .describe("Kompletní seznam položek dokladu (povinné — Money API je při aktualizaci vyžaduje, min. 1)"),
});

type InStoreDocumentUpdateParams = z.infer<typeof inStoreDocumentUpdateSchema>;

function buildInStoreDocumentUpdateInput(params: InStoreDocumentUpdateParams): Record<string, unknown> {
  const input: Record<string, unknown> = {
    documentNumber: params.documentNumber,
  };
  if (params.description !== undefined) input.description = params.description;
  if (params.dateOfIssue !== undefined) input.dateOfIssue = params.dateOfIssue;
  if (params.note !== undefined) input.note = params.note;
  // Optional only for the guard's key-only comparison; the schema requires it.
  if (params.items !== undefined) input.items = params.items.map(buildStockItemInput);
  return input;
}

// ── In-store document delete schema ────────────────────────────────────────

const inStoreDocumentDeleteSchema = {
  id: z.number().int().describe("ID dokladu ke smazání"),
  year: z.number().int().optional().describe("Účetní rok"),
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
    withErrorHandler(async (params: { id: number; year?: number }) => {
      const input = cleanInput({ id: params.id, year: params.year });
      return executeMutationWithCheck(client, cfg.deleteMutation, { [cfg.varName]: input }, cfg.deleteMutationKey);
    }),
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
      const order = buildOrder(params.sortBy, params.sortDirection);

      const result = await client.query<CollectionResponse>(LIST_ARTICLES, { skip, take, where, order });

      return toolListResponse(result.articles.items, result.articles.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_article",
    "Zobrazí detail artiklu (skladové karty) podle ID. Vrací kompletní informace včetně měrné jednotky, DPH, EAN.",
    { id: z.number().int().describe("ID artiklu") },
    withErrorHandler(async (params) => {
      const result = await client.query<CollectionResponse>(GET_ARTICLE, { where: { id: { eq: params.id } } });
      if (!result.articles.items.length) {
        return toolError(`Artikl s ID ${params.id} nebyl nalezen.`);
      }
      return toolSuccess(result.articles.items[0]);
    }),
  );

  defineTool(
    server,
    "create_article",
    "Vytvoří nový artikl (skladovou kartu). Zadej popis, zkratku, měrnou jednotku a další vlastnosti.",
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
      return executeMutationWithCheck(client, CREATE_ARTICLE, { article }, "createArticle");
    }),
  );

  defineTool(
    server,
    "update_article",
    "Aktualizuje existující artikl (skladovou kartu). Zadej GUID artiklu a pole k aktualizaci.",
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
      }),
    ),
  );

  defineTool(
    server,
    "delete_article",
    "Smaže artikl (skladovou kartu) podle ID.",
    { id: z.number().int().describe("ID artiklu ke smazání") },
    withErrorHandler(async (params) => {
      return executeMutationWithCheck(client, DELETE_ARTICLE, { article: { id: params.id } }, "deleteArticle");
    }),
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
      const order = buildOrder(params.sortBy, params.sortDirection);

      const result = await client.query<CollectionResponse>(LIST_WAREHOUSE_STOCKS, { skip, take, where, order });

      return toolListResponse(result.warehouseStocks.items, result.warehouseStocks.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_warehouse_stock",
    "Zobrazí detail skladové zásoby podle ID. Vrací kompletní informace včetně množství, cen, skladu, artiklu.",
    { id: z.number().int().describe("ID skladové zásoby") },
    withErrorHandler(async (params) => {
      const result = await client.query<CollectionResponse>(GET_WAREHOUSE_STOCK, { where: { id: { eq: params.id } } });
      if (!result.warehouseStocks.items.length) {
        return toolError(`Skladová zásoba s ID ${params.id} nebyla nalezena.`);
      }
      return toolSuccess(result.warehouseStocks.items[0]);
    }),
  );

  defineTool(
    server,
    "create_warehouse_stock",
    "Vytvoří novou skladovou zásobu. Zadej artikl (guid), sklad (kód) a další vlastnosti.",
    {
      articleGuid: z.string().describe("GUID artiklu"),
      warehouseCode: z.string().describe("Kód skladu"),
      note: z.string().optional().describe("Poznámka"),
      purchaseVatRate: z.number().optional().describe("Sazba DPH pro nákup (%)"),
      salesVatRate: z.number().optional().describe("Sazba DPH pro prodej (%)"),
      lastPurchasePrice: z.number().optional().describe("Poslední nákupní cena"),
      ...salePriceFields,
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
      return executeMutationWithCheck(client, CREATE_WAREHOUSE_STOCK, { warehouseStock }, "createWarehouseStock");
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
      const order = buildOrder(params.sortBy, params.sortDirection);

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
      const order = buildOrder(params.sortBy, params.sortDirection);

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
      return executeMutationWithCheck(client, CREATE_RECEIVED_SLIP, { receivedSlip }, "createReceivedSlip");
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
      const order = buildOrder(params.sortBy, params.sortDirection);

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
      return executeMutationWithCheck(client, CREATE_ISSUED_SLIP, { issuedSlip }, "createIssuedSlip");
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
      const order = buildOrder(params.sortBy, params.sortDirection);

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
      return executeMutationWithCheck(client, CREATE_SALE_SLIP, { saleSlip }, "createSaleSlip");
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
      const order = buildOrder(params.sortBy, params.sortDirection);

      const result = await client.query<CollectionResponse>(LIST_TRANSFER_NOTES, { skip, take, where, order });

      return toolListResponse(result.transferNotes.items, result.transferNotes.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "create_transfer_note",
    "Vytvoří převodku (skladový převod mezi sklady). Zadej datum, cílový sklad a položky.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const transferNote = buildInStoreDocumentInput(params);
      return executeMutationWithCheck(client, CREATE_TRANSFER_NOTE, { transferNote }, "createTransferNote");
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
      const order = buildOrder(params.sortBy, params.sortDirection);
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
      const order = buildOrder(params.sortBy, params.sortDirection);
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
      year: z.number().int().optional().describe("Účetní rok"),
      sortBy: z.enum(["dateOfStockTaking", "stockTakingNumber"]).default("dateOfStockTaking").describe("Řazení podle"),
      sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({ year: eqFilter(params.year) });
      const order = buildOrder(params.sortBy, params.sortDirection);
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
      ...salePriceFields,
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
    "Smaže skladovou zásobu podle ID.",
    { id: z.number().int().describe("ID skladové zásoby ke smazání") },
    withErrorHandler(async (params) => {
      return executeMutationWithCheck(client, DELETE_WAREHOUSE_STOCK, { warehouseStock: { id: params.id } }, "deleteWarehouseStock");
    }),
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
      const order = buildOrder(params.sortBy, params.sortDirection);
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
      year: z.number().int().optional().describe("Účetní rok"),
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
      const order = buildOrder(params.sortBy, params.sortDirection);
      const result = await client.query<CollectionResponse>(LIST_STOCK_TAKING_DOCUMENTS, { skip, take, where, order });
      return toolListResponse(result.stockTakingDocuments.items, result.stockTakingDocuments.totalCount, params.page, params.pageSize);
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
      const order = buildOrder(params.sortBy, params.sortDirection);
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
    },
  ];

  for (const cfg of inStoreDocTypes) {
    registerInStoreDocumentUpdateTool(
      server,
      client,
      `update_${cfg.typeName}`,
      `Aktualizuje existující doklad (${cfg.czNameGenitive}). Identifikace přes číslo dokladu; před zápisem se doklad načte a neexistující nebo nejednoznačné číslo se odmítne. Vždy pošli kompletní seznam položek beze změny těch, které měnit nechceš (načti je předem) — jinak se změní množství nebo ceny.`,
      cfg,
    );

    registerInStoreDocumentDeleteTool(
      server,
      client,
      `delete_${cfg.typeName}`,
      `Smaže doklad (${cfg.czNameGenitive}) podle ID.`,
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
      return executeMutationWithCheck(client, CREATE_RECEIVED_DELIVERY_NOTE, { receivedDeliveryNote }, "createReceivedDeliveryNote");
    }),
  );

  defineTool(
    server,
    "create_issued_delivery_note",
    "Vytvoří vydaný dodací list. Zadej datum, položky s artiklem, množstvím a cenou.",
    inStoreDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const issuedDeliveryNote = buildInStoreDocumentInput(params);
      return executeMutationWithCheck(client, CREATE_ISSUED_DELIVERY_NOTE, { issuedDeliveryNote }, "createIssuedDeliveryNote");
    }),
  );

  // ── Stock Taking Document CRUD (Inventurní doklady) ───────────────────────

  defineTool(
    server,
    "create_stock_taking_document",
    "Vytvoří inventurní doklad. Zadej ID inventury a číslo inventurního dokladu.",
    {
      stockTakingDocumentId: z.number().int().describe("Číslo (ID) inventurního dokladu"),
      stockTakingId: z.number().int().describe("ID inventury"),
      description: z.string().optional().describe("Popis"),
      checkedByEmployee: z.string().optional().describe("Zaměstnanec provádějící kontrolu"),
      note: z.string().optional().describe("Poznámka"),
    },
    withErrorHandler(async (params) => {
      const stockTakingDocument = cleanInput({
        stockTakingDocumentId: params.stockTakingDocumentId,
        stockTakingId: params.stockTakingId,
        description: params.description,
        checkedByEmployee: params.checkedByEmployee,
        note: params.note,
      });
      return executeMutationWithCheck(client, CREATE_STOCK_TAKING_DOCUMENT, { stockTakingDocument }, "createStockTakingDocument");
    }),
  );

  defineTool(
    server,
    "update_stock_taking_document",
    "Aktualizuje inventurní doklad. Zadej ID inventury a číslo inventurního dokladu.",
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
      }),
    ),
  );

  defineTool(
    server,
    "delete_stock_taking_document",
    "Smaže inventurní doklad podle ID.",
    {
      id: z.number().int().describe("ID inventurního dokladu ke smazání"),
      year: z.number().int().optional().describe("Účetní rok"),
    },
    withErrorHandler(async (params) => {
      const stockTakingDocument = cleanInput({ id: params.id, year: params.year });
      return executeMutationWithCheck(client, DELETE_STOCK_TAKING_DOCUMENT, { stockTakingDocument }, "deleteStockTakingDocument");
    }),
  );
}
