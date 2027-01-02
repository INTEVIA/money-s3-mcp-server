/**
 * MCP tool definitions for order domain:
 * orders, offers, and inquiries (received + issued).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import {
  LIST_RECEIVED_ORDERS,
  LIST_ISSUED_ORDERS,
  LIST_RECEIVED_OFFERS,
  LIST_ISSUED_OFFERS,
  LIST_RECEIVED_INQUIRIES,
  LIST_ISSUED_INQUIRIES,
  LIST_SERVICES,
  LIST_REPAIRS,
  GET_RECEIVED_ORDER,
  GET_ISSUED_ORDER,
  GET_RECEIVED_OFFER,
  GET_ISSUED_OFFER,
  GET_RECEIVED_INQUIRY,
  GET_ISSUED_INQUIRY,
} from "../graphql/queries/orders.js";
import {
  CREATE_RECEIVED_ORDER,
  UPDATE_RECEIVED_ORDER,
  DELETE_RECEIVED_ORDER,
  CREATE_ISSUED_ORDER,
  UPDATE_ISSUED_ORDER,
  DELETE_ISSUED_ORDER,
  CREATE_RECEIVED_OFFER,
  UPDATE_RECEIVED_OFFER,
  DELETE_RECEIVED_OFFER,
  CREATE_ISSUED_OFFER,
  UPDATE_ISSUED_OFFER,
  DELETE_ISSUED_OFFER,
  CREATE_RECEIVED_INQUIRY,
  UPDATE_RECEIVED_INQUIRY,
  DELETE_RECEIVED_INQUIRY,
  CREATE_ISSUED_INQUIRY,
  UPDATE_ISSUED_INQUIRY,
  DELETE_ISSUED_INQUIRY,
} from "../graphql/mutations/orders.js";
import { toPaginationArgs } from "../helpers/pagination.js";
import { buildWhere, buildOrder, dateRangeFilter, eqFilter, DOCUMENT_TIE_BREAKERS } from "../helpers/filters.js";
import { toolError, toolListResponse, withErrorHandler } from "../helpers/response.js";
import {
  companyIdsPartnerFilter,
  formatCompany,
  normalizeIco,
  normalizePartnerName,
  resolvePartnerIco,
  resolvePartnerName,
  COMPANY_SCAN_CACHE_TTL_MS,
  MAX_COMPANIES_PER_NAME,
  type PartnerCompany,
} from "../helpers/partner.js";
import { executeDocumentCreate } from "../helpers/document-number-check.js";
import {
  CREATE_NUMBER_CHECK_ISSUED_INQUIRY,
  CREATE_NUMBER_CHECK_ISSUED_OFFER,
  CREATE_NUMBER_CHECK_ISSUED_ORDER,
  CREATE_NUMBER_CHECK_RECEIVED_INQUIRY,
  CREATE_NUMBER_CHECK_RECEIVED_OFFER,
  CREATE_NUMBER_CHECK_RECEIVED_ORDER,
} from "../graphql/queries/create-lookups.js";
import { numericalSeriePrefixField } from "../helpers/document-fields.js";
import {
  buildCurrencyRef,
  exchangeRateCheckForUpdate,
  exchangeRateWithoutCurrency,
} from "../helpers/exchange-rate.js";
import { executeGuardedUpdate, q } from "../helpers/update-guard.js";
import { orderItemsBlock, partnerBlocks } from "../helpers/replaced-blocks.js";
import { ORDER_DOCUMENT_LOOKUPS } from "../graphql/queries/lookups.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
  deleteYearField,
} from "../helpers/types.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import {
  documentDetailDescription,
  documentDetailKeyFields,
  documentDetailWhere,
  fetchDocumentDetail,
  type DocumentDetailKeyParams,
} from "../helpers/document-detail.js";
import {
  LOOKUP_DELETE_ISSUED_INQUIRY,
  LOOKUP_DELETE_ISSUED_OFFER,
  LOOKUP_DELETE_ISSUED_ORDER,
  LOOKUP_DELETE_RECEIVED_INQUIRY,
  LOOKUP_DELETE_RECEIVED_OFFER,
  LOOKUP_DELETE_RECEIVED_ORDER,
} from "../graphql/queries/delete-lookups.js";

// ── Shared Zod schemas ─────────────────────────────────────────────────────

const orderPriceTypeEnum = z.enum(["WITHOUT_VAT", "WITH_VAT", "ONLY_BASE"]);

// Item fields shared by create and update; amount/unitPriceHc/vatRate/priceType
// are added per variant (optional on create, required on update).
const orderDocumentItemBaseSchema = z.object({
  description: z.string().describe("Popis položky"),
  unitPrice: z.number().optional().describe("Jednotková cena v měně dokladu"),
  discountPercentage: z.number().optional().describe("Sleva na položce (%)"),
  note: z.string().optional().describe("Poznámka k položce"),
  warehouseCode: z.string().optional().describe("Kód skladu pro položku"),
  articleGuid: z.string().optional().describe("GUID artiklu pro položku"),
  shortCut: z.string().optional().describe("Zkratka položky"),
  amountUnit: z.string().optional().describe("Měrná jednotka (např. ks, kg)"),
  dateOfSettleBy: z.string().optional().describe("Datum vyřízení do (YYYY-MM-DD)"),
  estimatedPurchasePrice: z.number().optional().describe("Předpokládaná nákupní cena"),
  centreShortCut: z.string().optional().describe("Zkratka střediska položky"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky položky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti položky"),
  priceLevelShortCut: z.string().optional().describe("Zkratka cenové hladiny položky (get_* ji vrací jako priceLevel.shortCut)"),
});

/** Item of a new document — quantity, price, VAT rate and price type may be left to Money S3. */
const orderDocumentItemCreateSchema = orderDocumentItemBaseSchema.extend({
  amount: z.number().optional().describe("Počet měrných jednotek (množství)"),
  unitPriceHc: z.number().optional().describe("Jednotková cena v domácí měně"),
  vatRate: z.number().optional().describe("Sazba DPH (%)"),
  priceType: orderPriceTypeEnum.optional().describe("Typ ceny"),
});

/**
 * Item sent by an update — items replace the existing ones, so a missing
 * quantity, price, VAT rate or price type would silently fall back to Money S3
 * defaults (#17). Same required set as invoice items.
 */
const orderDocumentItemUpdateSchema = orderDocumentItemBaseSchema.extend({
  amount: z
    .number()
    .describe("Počet měrných jednotek (povinné – položky se při úpravě nahrazují celé)"),
  unitPriceHc: z
    .number()
    .describe("Jednotková cena v domácí měně (povinné – položky se při úpravě nahrazují celé)"),
  vatRate: z
    .number()
    .describe("Sazba DPH v % (povinné – položky se při úpravě nahrazují celé, uveď sazbu i u nezměněných položek)"),
  priceType: orderPriceTypeEnum.describe(
    "Typ ceny (povinné – WITHOUT_VAT = bez DPH, WITH_VAT = s DPH, ONLY_BASE = jen základ)",
  ),
});

type OrderDocumentItemParams =
  | z.infer<typeof orderDocumentItemCreateSchema>
  | z.infer<typeof orderDocumentItemUpdateSchema>;

function buildOrderDocumentItemInput(item: OrderDocumentItemParams): Record<string, unknown> {
  const input: Record<string, unknown> = { description: item.description };
  if (item.amount !== undefined) input.amount = item.amount;
  if (item.unitPriceHc !== undefined) input.unitPriceHc = item.unitPriceHc;
  if (item.unitPrice !== undefined) input.unitPrice = item.unitPrice;
  if (item.vatRate !== undefined) input.vatRate = item.vatRate;
  if (item.priceType !== undefined) input.priceType = item.priceType;
  if (item.discountPercentage !== undefined) input.discountPercentage = item.discountPercentage;
  if (item.note !== undefined) input.note = item.note;
  if (item.shortCut !== undefined) input.shortCut = item.shortCut;
  if (item.amountUnit !== undefined) input.amountUnit = item.amountUnit;
  if (item.dateOfSettleBy !== undefined) input.dateOfSettleBy = item.dateOfSettleBy;
  if (item.estimatedPurchasePrice !== undefined) input.estimatedPurchasePrice = item.estimatedPurchasePrice;
  if (item.warehouseCode !== undefined) input.warehouse = { code: item.warehouseCode };
  if (item.articleGuid !== undefined) input.article = { guid: item.articleGuid };
  if (item.centreShortCut !== undefined) input.centre = { shortCut: item.centreShortCut };
  if (item.jobOrderShortCut !== undefined) input.jobOrder = { shortCut: item.jobOrderShortCut };
  if (item.operationShortCut !== undefined) input.operation = { shortCut: item.operationShortCut };
  if (item.priceLevelShortCut !== undefined) input.priceLevel = { shortCut: item.priceLevelShortCut };
  return input;
}

const orderDocumentFilterSchema = {
  ...paginationFields,
  dateFrom: z.string().optional().describe("Datum vystavení od (YYYY-MM-DD)"),
  dateTo: z.string().optional().describe("Datum vystavení do (YYYY-MM-DD)"),
  documentNumber: z.string().optional().describe("Číslo dokladu (přesná shoda)"),
  variableSymbol: z.string().optional().describe("Variabilní symbol (přesná shoda)"),
  description: z.string().optional().describe("Popis dokladu (přesná shoda)"),
  partnerIco: z.string().optional().describe("IČO partnera (přesná shoda, mezery se ignorují; IČO kratší než 8 číslic se při nenalezení zkusí i s doplněnými úvodními nulami). Najde firmu v adresáři a vrátí doklady navázané na ni; doklady s partnerem bez vazby na adresář nenajde."),
  partnerName: z.string().optional().describe(`Část názvu partnera (bez ohledu na velikost písmen a diakritiku). Hledá ve firmách z adresáře a vrátí doklady navázané na nalezené firmy (nejvýše ${MAX_COMPANIES_PER_NAME}; použité firmy jsou v odpovědi v partnerCompanies). Partnera zapsaného jen na dokladu (bez vazby na adresář) nenajde. Tečky, čárky a mezery se sjednotí („s.r.o.“ = „s. r. o.“). Adresář se čte celý a server si ho na ${COMPANY_SCAN_CACHE_TTL_MS / 1000} s pamatuje (pro relaci a agendu), takže další stránky (page 2, 3…) ho nečtou znovu — firma založená či změněná v té chvíli jinde se projeví až po této době. Lze kombinovat s partnerIco (název se pak hledá jen mezi firmami s tím IČO).`),
  year: yearSchema.optional().describe("Účetní rok"),
  sortBy: z.enum(["dateOfIssue", "documentNumber", "dateOfSettleBy"]).default("dateOfIssue").describe("Řazení podle"),
  sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
};

type OrderDocumentFilterParams = {
  dateFrom?: string; dateTo?: string; documentNumber?: string;
  variableSymbol?: string; description?: string; year?: number;
};

/**
 * Build the where object for IOrderDocumentFilterInput. The partner filter is
 * passed in already resolved (see resolveOrderPartnerFilter): this input type
 * has no partnerAddress.identificationNumber, only company.id and
 * businessAddress.name (#15).
 */
function buildOrderDocumentWhere(
  params: OrderDocumentFilterParams,
  partnerAddress?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return buildWhere({
    dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
    documentNumber: eqFilter(params.documentNumber),
    variableSymbol: eqFilter(params.variableSymbol),
    description: eqFilter(params.description),
    year: eqFilter(params.year),
    partnerAddress,
  });
}

type OrderDocumentListParams = OrderDocumentFilterParams & {
  partnerIco?: string;
  partnerName?: string;
  page: number;
  pageSize: number;
  sortBy: string;
  sortDirection: string;
};

/**
 * Register one list_* tool for an order document collection.
 *
 * The active agenda is read once at the start of the call and passed to both
 * the company lookups (partnerIco / partnerName → company IDs) and the document query via
 * RequestOptions.agendaGuid, so a concurrent switch_agenda cannot split them
 * across two agendas (company IDs are agenda-specific). An unknown IČO or a
 * partnerName matching no address-book company returns an empty list with a
 * Czech message and sends no document query. partnerName (part of the name,
 * #33) is resolved by scanning the address book (cached per client and agenda
 * for COMPANY_SCAN_CACHE_TTL_MS); with partnerIco the name is matched only
 * among the IČO companies.
 */
function registerOrderDocumentList(
  server: McpServer,
  client: MoneyS3Client,
  name: string,
  description: string,
  query: string,
  rootField: string,
): void {
  defineTool(
    server,
    name,
    description,
    orderDocumentFilterSchema,
    withErrorHandler(async (params: OrderDocumentListParams) => {
      const agendaGuid = client.getAgendaGuid();
      if (!agendaGuid) {
        return toolError("Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID.");
      }
      const { skip, take } = toPaginationArgs(params);

      const empty = (message: string, extra: Record<string, unknown> = {}) =>
        toolListResponse([], 0, params.page, params.pageSize, { ...extra, message });
      const notes: string[] = [];

      let companyIds: number[] | undefined;
      let icoLabel: string | undefined;
      if (params.partnerIco !== undefined) {
        const ico = normalizeIco(params.partnerIco);
        // A blank IČO must not silently widen the result to all documents.
        if (!ico) return toolError("Parametr partnerIco je prázdný. Zadej IČO partnera, nebo parametr vynech.");
        const resolved = await resolvePartnerIco(client, ico, { agendaGuid });
        if (!resolved.found) return empty(resolved.message);
        companyIds = resolved.companyIds;
        icoLabel = resolved.ico;
        if (resolved.note) notes.push(resolved.note);
      }

      let partnerCompanies: PartnerCompany[] | undefined;
      if (params.partnerName !== undefined) {
        const partnerName = params.partnerName.trim();
        // A name without letters ("", " . , ") would match every company.
        if (!normalizePartnerName(partnerName)) {
          return toolError("Parametr partnerName je prázdný. Zadej název partnera, nebo parametr vynech.");
        }
        // With partnerIco the name is matched only among the IČO companies, so
        // the MAX_COMPANIES_PER_NAME limit applies to the intersection.
        const resolved = await resolvePartnerName(
          client,
          partnerName,
          { agendaGuid },
          companyIds !== undefined ? { restrictToIds: new Set(companyIds), ico: icoLabel } : {},
        );
        if (!resolved.found) return empty(resolved.message);
        partnerCompanies = resolved.companies;
        companyIds = partnerCompanies.map((c) => c.id);
        if (partnerCompanies.length > 1) {
          notes.push(
            `partnerName „${partnerName}“ odpovídá ${partnerCompanies.length} firmám z adresáře, doklady jsou za všechny: ` +
              partnerCompanies.map(formatCompany).join("; ") + ".",
          );
        }
      }

      const partnerFilter = companyIds !== undefined ? companyIdsPartnerFilter(companyIds) : undefined;
      const extra: Record<string, unknown> = {};
      if (partnerCompanies !== undefined) extra.partnerCompanies = partnerCompanies;
      if (notes.length > 0) extra.message = notes.join(" ");

      const where = buildOrderDocumentWhere(params, partnerFilter);
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);
      const result = await client.query<CollectionResponse>(query, { skip, take, where, order }, { agendaGuid });
      return toolListResponse(
        result[rootField].items,
        result[rootField].totalCount,
        params.page,
        params.pageSize,
        Object.keys(extra).length > 0 ? extra : undefined,
      );
    }),
  );
}

// Header fields shared by create and update (all optional; dateOfIssue and the
// numerical series are added per variant).
const orderDocumentHeaderFields = {
  description: z.string().optional().describe("Popis dokladu"),
  dateOfSettleBy: z.string().optional().describe("Datum vyřízení do (YYYY-MM-DD)"),
  dateOfSettled: z.string().optional().describe("Datum vyřízení (YYYY-MM-DD)"),
  dateOfSettleFirst: z.string().optional().describe("Datum zahájení vyřízení od (YYYY-MM-DD)"),
  note: z.string().optional().describe("Poznámka"),
  variableSymbol: z.string().optional().describe("Variabilní symbol"),
  receivedDocumentNumber: z.string().optional().describe("Číslo přijatého dokladu"),
  paymentMethod: z.string().optional().describe("Způsob platby"),
  shippingMethod: z.string().optional().describe("Způsob dopravy"),
  centreShortCut: z.string().optional().describe("Zkratka střediska"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti"),
  currencyCode: z.string().optional().describe("Kód měny (např. EUR)"),
  partnerIdentificationNumber: z.string().optional().describe("IČO partnera"),
  partnerName: z.string().optional().describe("Název partnera"),
};

const orderDocumentInputSchema = z.object({
  documentNumber: z.string().optional().describe("Číslo dokladu"),
  dateOfIssue: z.string().describe("Datum vystavení (YYYY-MM-DD)"),
  numericalSeriePrefix: numericalSeriePrefixField,
  ...orderDocumentHeaderFields,
  exchangeRate: z
    .number()
    .optional()
    .describe("Kurz měny (pro cizí měnu) – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
  exchangeRateAmount: z
    .number()
    .optional()
    .describe("Počet jednotek měny pro kurz (např. 1 nebo 100) – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
  items: z.array(orderDocumentItemCreateSchema).optional().describe("Položky dokladu"),
});

type OrderDocumentInputParams = z.infer<typeof orderDocumentInputSchema>;

/** Description of `items` on update tools — items are replaced as a whole (#17). */
const ORDER_UPDATE_ITEMS_DESCRIPTION =
  "Položky dokladu bez skladových položek – NAHRADÍ všechny existující položky (doklad se skladovou položkou položky při " +
  "opravě nemění, items se u něj odmítnou). Pošli kompletní položky včetně množství (amount), " +
  "ceny (unitPriceHc), sazby DPH (vatRate), typu ceny (priceType), slevy, střediska, zakázky, činnosti a cenové hladiny; " +
  "co nepošleš (včetně údajů, které nástroj nenabízí, např. zbývající množství, zvláštní režim DPH, " +
  "záruka, údaje dodavatele (PLU, katalog, čárový kód), sériová čísla nebo uživatelská pole), se ztratí. " +
  "Min. 1 položka – smazání všech položek nástroj nepodporuje. Bez items by Money stávající položky smazalo a jejich zachování " +
  "u objednávek, nabídek a poptávek zatím není ověřené: update dokladu s položkami bez items se odmítne – pošli kompletní položky. " +
  "Stávající položky načti předem přes get_* stejného dokladu (např. get_received_order); když get vrátí outputTruncated, položky nenahrazuj. " +
  "Odkazy z get_* (centre, jobOrder, operation, warehouse, article, priceLevel) se převedou na parametry samy; " +
  "údaje, které nástroj nenabízí, se odmítnou s chybou (nic se neodešle), prázdné (null) se vynechají.";

const UPDATE_ITEMS_MIN_MESSAGE =
  "Úprava položek vyžaduje alespoň 1 položku – smazání všech položek nástroj nepodporuje. Doklad bez položek uprav bez items.";

// Update inputs (UpdateIssuedOrder, ...) carry no id/year — Money S3 matches the
// existing document by its document number. A separate schema, not a derivation
// of the create schema (#17): nothing the agent does not want to change may be
// required (dateOfIssue is optional and only sent when given), items need the
// full price set, and there is deliberately no numerical series (it could
// renumber the document).
const orderDocumentUpdateSchema = z.object({
  documentNumber: z.string().describe("Číslo dokladu k aktualizaci (identifikátor)"),
  dateOfIssue: z.string().optional().describe("Datum vystavení (YYYY-MM-DD) – jen pokud ho chceš změnit"),
  ...orderDocumentHeaderFields,
  exchangeRate: z
    .number()
    .optional()
    .describe("Kurz měny – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým kurzem: shodný se vynechá, jiný se odmítne)"),
  exchangeRateAmount: z
    .number()
    .optional()
    .describe("Počet jednotek měny pro kurz – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým: shodný se vynechá, jiný se odmítne)"),
  items: z
    .array(orderDocumentItemUpdateSchema)
    .min(1, UPDATE_ITEMS_MIN_MESSAGE)
    .optional()
    .describe(ORDER_UPDATE_ITEMS_DESCRIPTION),
});

type OrderDocumentUpdateParams = z.infer<typeof orderDocumentUpdateSchema>;

/**
 * Build the order document input; only fields the agent sent are mapped (an
 * unsent dateOfIssue is not sent on update). `mode: "update"` never maps a
 * numerical series — sending `numericalSerie` with an update could renumber
 * the document.
 */
function buildOrderDocumentInput(
  params: OrderDocumentInputParams | OrderDocumentUpdateParams,
  mode: "create" | "update",
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (params.dateOfIssue !== undefined) input.dateOfIssue = params.dateOfIssue;
  if (params.documentNumber !== undefined) input.documentNumber = params.documentNumber;
  if (params.description !== undefined) input.description = params.description;
  if (params.dateOfSettleBy !== undefined) input.dateOfSettleBy = params.dateOfSettleBy;
  if (params.dateOfSettled !== undefined) input.dateOfSettled = params.dateOfSettled;
  if (params.dateOfSettleFirst !== undefined) input.dateOfSettleFirst = params.dateOfSettleFirst;
  if (params.note !== undefined) input.note = params.note;
  if (params.variableSymbol !== undefined) input.variableSymbol = params.variableSymbol;
  if (params.receivedDocumentNumber !== undefined) input.receivedDocumentNumber = params.receivedDocumentNumber;
  if (params.paymentMethod !== undefined) input.paymentMethod = params.paymentMethod;
  if (params.shippingMethod !== undefined) input.shippingMethod = params.shippingMethod;
  if (mode === "create" && "numericalSeriePrefix" in params && params.numericalSeriePrefix !== undefined) {
    input.numericalSerie = { prefix: params.numericalSeriePrefix };
  }
  if (params.centreShortCut !== undefined) input.centre = { shortCut: params.centreShortCut };
  if (params.jobOrderShortCut !== undefined) input.jobOrder = { shortCut: params.jobOrderShortCut };
  if (params.operationShortCut !== undefined) input.operation = { shortCut: params.operationShortCut };
  const currency = buildCurrencyRef(params);
  if (currency) input.currency = currency;
  if (params.partnerIdentificationNumber !== undefined || params.partnerName !== undefined) {
    input.partnerAddress = cleanInput({
      identificationNumber: params.partnerIdentificationNumber,
      businessAddress: params.partnerName !== undefined ? { name: params.partnerName } : undefined,
    });
  }
  if (params.items !== undefined) input.items = params.items.map(buildOrderDocumentItemInput);
  return input;
}

function buildOrderDocumentUpdateInput(params: OrderDocumentUpdateParams): Record<string, unknown> {
  return buildOrderDocumentInput(params, "update");
}

/** Register an update tool for an order document type (guarded: read before write). */
function registerOrderDocumentUpdateTool(
  server: McpServer,
  client: MoneyS3Client,
  cfg: { toolName: string; description: string; root: keyof typeof ORDER_DOCUMENT_LOOKUPS; varName: string; mutation: string; mutationKey: string },
): void {
  defineTool(
    server,
    cfg.toolName,
    cfg.description +
      " Změna partnera (partnerName / partnerIdentificationNumber): Money bere partnera jako celek – server doplní z dokladu " +
      "IČO, DIČ, adresu a adresu konečného příjemce (u objednávek zatím neověřeno v Money, po zápisu se kontroluje). " +
      "Nové IČO = jiný partner (nic se nedoplňuje); partnera z adresáře se stejným IČO nejde přejmenovat (odmítne se). " +
      "Doklad se SKLADOVOU položkou (sklad / artikl): Money při opravě položky nemění a z hlavičky převezme jen popis, " +
      "poznámku a texty před a za položkami (ověřeno) — položky i ostatní údaje se proto odmítnou, uprav je v Money.",
    orderDocumentUpdateSchema.shape,
    withErrorHandler(async (params: OrderDocumentUpdateParams) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber"],
        documentYear: true,
        storedCheck: exchangeRateCheckForUpdate(params),
        buildVariables: (p) => ({ [cfg.varName]: buildOrderDocumentUpdateInput(p) }),
        lookup: () => ({
          query: ORDER_DOCUMENT_LOOKUPS[cfg.root],
          root: cfg.root,
          where: { documentNumber: { eq: params.documentNumber } },
          label: `číslo dokladu ${q(params.documentNumber)}`,
          mode: "unique",
        }),
        mutation: cfg.mutation,
        mutationKey: cfg.mutationKey,
        replacedBlocks: { input: cfg.varName, blocks: [...partnerBlocks({ delivery: true }), orderItemsBlock("items")] },
      }),
    ),
  );
}

/**
 * Register a get_* tool returning one order document with all its items (#20).
 * update_* replaces the items as a whole, so the agent reads them here first.
 */
function registerOrderDocumentGet(
  server: McpServer,
  client: MoneyS3Client,
  cfg: { toolName: string; czName: string; czLead: string; query: string; root: string; updateTool: string },
): void {
  defineTool(
    server,
    cfg.toolName,
    `Vrátí detail ${cfg.czLead} včetně položek. ${documentDetailDescription(cfg.updateTool)}`,
    documentDetailKeyFields,
    withErrorHandler(async (params: DocumentDetailKeyParams) => {
      const key = documentDetailWhere(params);
      if ("error" in key) return toolError(key.error);
      return fetchDocumentDetail(client, { query: cfg.query, root: cfg.root, where: key.where, label: key.label, czName: cfg.czName });
    }),
  );
}

// ── Register all order tools ────────────────────────────────────────────────

export function registerOrderTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // ── Received Orders ──────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_received_orders", "Vypíše přijaté objednávky s filtrováním dle data, čísla dokladu, partnera.", LIST_RECEIVED_ORDERS, "receivedOrders");

  registerOrderDocumentGet(server, client, {
    toolName: "get_received_order",
    czName: "přijatá objednávka",
    czLead: "jedné přijaté objednávky",
    query: GET_RECEIVED_ORDER,
    root: "receivedOrders",
    updateTool: "update_received_order",
  });

  defineTool(
    server,
    "create_received_order",
    "Vytvoří přijatou objednávku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const receivedOrder = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_ORDER, czName: "přijatá objednávka" }, params, CREATE_RECEIVED_ORDER, { receivedOrder }, "createReceivedOrder");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_received_order",
    description: "Aktualizuje přijatou objednávku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_received_order. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "receivedOrders",
    varName: "receivedOrder",
    mutation: UPDATE_RECEIVED_ORDER,
    mutationKey: "updateReceivedOrder",
  });

  defineTool(
    server,
    "delete_received_order",
    "Smaže přijatou objednávku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_received_orders)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_RECEIVED_ORDER,
        entity: "Přijatá objednávka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_RECEIVED_ORDER,
        mutationKey: "deleteReceivedOrder",
        inputName: "receivedOrder",
      }),
    ),
  );

  // ── Issued Orders ─────────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_issued_orders", "Vypíše vydané objednávky s filtrováním dle data, čísla dokladu, partnera.", LIST_ISSUED_ORDERS, "issuedOrders");

  registerOrderDocumentGet(server, client, {
    toolName: "get_issued_order",
    czName: "vydaná objednávka",
    czLead: "jedné vydané objednávky",
    query: GET_ISSUED_ORDER,
    root: "issuedOrders",
    updateTool: "update_issued_order",
  });

  defineTool(
    server,
    "create_issued_order",
    "Vytvoří vydanou objednávku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const issuedOrder = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_ORDER, czName: "vydaná objednávka" }, params, CREATE_ISSUED_ORDER, { issuedOrder }, "createIssuedOrder");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_issued_order",
    description: "Aktualizuje vydanou objednávku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_issued_order. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "issuedOrders",
    varName: "issuedOrder",
    mutation: UPDATE_ISSUED_ORDER,
    mutationKey: "updateIssuedOrder",
  });

  defineTool(
    server,
    "delete_issued_order",
    "Smaže vydanou objednávku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_issued_orders)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ISSUED_ORDER,
        entity: "Vydaná objednávka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ISSUED_ORDER,
        mutationKey: "deleteIssuedOrder",
        inputName: "issuedOrder",
      }),
    ),
  );

  // ── Received Offers ───────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_received_offers", "Vypíše přijaté nabídky s filtrováním dle data, čísla dokladu, partnera.", LIST_RECEIVED_OFFERS, "receivedOffers");

  registerOrderDocumentGet(server, client, {
    toolName: "get_received_offer",
    czName: "přijatá nabídka",
    czLead: "jedné přijaté nabídky",
    query: GET_RECEIVED_OFFER,
    root: "receivedOffers",
    updateTool: "update_received_offer",
  });

  defineTool(
    server,
    "create_received_offer",
    "Vytvoří přijatou nabídku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const receivedOffer = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_OFFER, czName: "přijatá nabídka" }, params, CREATE_RECEIVED_OFFER, { receivedOffer }, "createReceivedOffer");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_received_offer",
    description: "Aktualizuje přijatou nabídku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_received_offer. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "receivedOffers",
    varName: "receivedOffer",
    mutation: UPDATE_RECEIVED_OFFER,
    mutationKey: "updateReceivedOffer",
  });

  defineTool(
    server,
    "delete_received_offer",
    "Smaže přijatou nabídku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_received_offers)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_RECEIVED_OFFER,
        entity: "Přijatá nabídka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_RECEIVED_OFFER,
        mutationKey: "deleteReceivedOffer",
        inputName: "receivedOffer",
      }),
    ),
  );

  // ── Issued Offers ─────────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_issued_offers", "Vypíše vydané nabídky s filtrováním dle data, čísla dokladu, partnera.", LIST_ISSUED_OFFERS, "issuedOffers");

  registerOrderDocumentGet(server, client, {
    toolName: "get_issued_offer",
    czName: "vydaná nabídka",
    czLead: "jedné vydané nabídky",
    query: GET_ISSUED_OFFER,
    root: "issuedOffers",
    updateTool: "update_issued_offer",
  });

  defineTool(
    server,
    "create_issued_offer",
    "Vytvoří vydanou nabídku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const issuedOffer = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_OFFER, czName: "vydaná nabídka" }, params, CREATE_ISSUED_OFFER, { issuedOffer }, "createIssuedOffer");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_issued_offer",
    description: "Aktualizuje vydanou nabídku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_issued_offer. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "issuedOffers",
    varName: "issuedOffer",
    mutation: UPDATE_ISSUED_OFFER,
    mutationKey: "updateIssuedOffer",
  });

  defineTool(
    server,
    "delete_issued_offer",
    "Smaže vydanou nabídku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_issued_offers)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ISSUED_OFFER,
        entity: "Vydaná nabídka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ISSUED_OFFER,
        mutationKey: "deleteIssuedOffer",
        inputName: "issuedOffer",
      }),
    ),
  );

  // ── Received Inquiries ────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_received_inquiries", "Vypíše přijaté poptávky s filtrováním dle data, čísla dokladu, partnera.", LIST_RECEIVED_INQUIRIES, "receivedInquiries");

  registerOrderDocumentGet(server, client, {
    toolName: "get_received_inquiry",
    czName: "přijatá poptávka",
    czLead: "jedné přijaté poptávky",
    query: GET_RECEIVED_INQUIRY,
    root: "receivedInquiries",
    updateTool: "update_received_inquiry",
  });

  defineTool(
    server,
    "create_received_inquiry",
    "Vytvoří přijatou poptávku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const receivedInquiry = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_INQUIRY, czName: "přijatá poptávka" }, params, CREATE_RECEIVED_INQUIRY, { receivedInquiry }, "createReceivedInquiry");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_received_inquiry",
    description: "Aktualizuje přijatou poptávku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_received_inquiry. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "receivedInquiries",
    varName: "receivedInquiry",
    mutation: UPDATE_RECEIVED_INQUIRY,
    mutationKey: "updateReceivedInquiry",
  });

  defineTool(
    server,
    "delete_received_inquiry",
    "Smaže přijatou poptávku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_received_inquiries)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_RECEIVED_INQUIRY,
        entity: "Přijatá poptávka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_RECEIVED_INQUIRY,
        mutationKey: "deleteReceivedInquiry",
        inputName: "receivedInquiry",
      }),
    ),
  );

  // ── Issued Inquiries ──────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_issued_inquiries", "Vypíše vydané poptávky s filtrováním dle data, čísla dokladu, partnera.", LIST_ISSUED_INQUIRIES, "issuedInquiries");

  registerOrderDocumentGet(server, client, {
    toolName: "get_issued_inquiry",
    czName: "vydaná poptávka",
    czLead: "jedné vydané poptávky",
    query: GET_ISSUED_INQUIRY,
    root: "issuedInquiries",
    updateTool: "update_issued_inquiry",
  });

  defineTool(
    server,
    "create_issued_inquiry",
    "Vytvoří vydanou poptávku. Zadej datum vystavení, položky a další údaje.",
    orderDocumentInputSchema.shape,
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);
      const issuedInquiry = buildOrderDocumentInput(params, "create");
      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_INQUIRY, czName: "vydaná poptávka" }, params, CREATE_ISSUED_INQUIRY, { issuedInquiry }, "createIssuedInquiry");
    }),
  );

  registerOrderDocumentUpdateTool(server, client, {
    toolName: "update_issued_inquiry",
    description: "Aktualizuje vydanou poptávku. Doklad se identifikuje číslem dokladu (documentNumber); zadej jen pole ke změně (datum vystavení jen když ho měníš). Položky (items) se NAHRAZUJÍ celé a doklad s položkami nejde upravit bez nich (Money by je smazalo) – pošli je vždy kompletní; stávající položky načti předem přes get_issued_inquiry. Před zápisem se doklad načte — neexistující nebo nejednoznačné číslo se odmítne a nic se neodešle.",
    root: "issuedInquiries",
    varName: "issuedInquiry",
    mutation: UPDATE_ISSUED_INQUIRY,
    mutationKey: "updateIssuedInquiry",
  });

  defineTool(
    server,
    "delete_issued_inquiry",
    "Smaže vydanou poptávku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_issued_inquiries)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ISSUED_INQUIRY,
        entity: "Vydaná poptávka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ISSUED_INQUIRY,
        mutationKey: "deleteIssuedInquiry",
        inputName: "issuedInquiry",
      }),
    ),
  );

  // ── Services (Servisní doklady) ─────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_services", "Vypíše servisní doklady s filtrováním dle data, čísla dokladu, partnera.", LIST_SERVICES, "services");

  // ── Repairs (Opravy) ────────────────────────────────────────────────────

  registerOrderDocumentList(server, client, "list_repairs", "Vypíše opravy s filtrováním dle data, čísla dokladu, partnera.", LIST_REPAIRS, "repairs");
}
