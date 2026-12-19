import { z } from "zod";
import { DELETED_RECORDS_NOTE, includeDeletedField, withoutDeleted } from "../helpers/deleted-records.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import {
  DETAIL_ITEMS_TRUNCATED_HINT,
  DOCUMENT_BY_ID_HINT,
  documentByIdYearField,
  fetchDocumentById,
} from "../helpers/document-detail.js";
import type { MoneyS3Client } from "../graphql/client.js";

import { toPaginationArgs } from "../helpers/pagination.js";
import {
  dateRangeFilter,
  eqFilter,
  partnerIcoFilter,
  buildWhere,
  buildOrder,
  DOCUMENT_TIE_BREAKERS,
} from "../helpers/filters.js";
import {
  toolError,
  toolListResponse,
  withErrorHandler,
} from "../helpers/response.js";
import { executeDocumentCreate } from "../helpers/document-number-check.js";
import {
  CREATE_NUMBER_CHECK_ISSUED_INVOICE,
  CREATE_NUMBER_CHECK_RECEIVED_INVOICE,
} from "../graphql/queries/create-lookups.js";
import {
  accountAssignmentShortCutField,
  buildShortCutRef,
  checkAssignmentHasVatClassification,
  numericalSeriePrefixField,
  paymentAccountShortCutField,
  vatClassificationShortCutField,
} from "../helpers/document-fields.js";
import { executeGuardedUpdate, keyedLookup } from "../helpers/update-guard.js";
import { invoiceBlocks } from "../helpers/replaced-blocks.js";
import {
  buildCurrencyRef,
  exchangeRateCheckForUpdate,
  exchangeRateWithoutCurrency,
  type RateParams,
} from "../helpers/exchange-rate.js";
import { LOOKUP_ISSUED_INVOICES, LOOKUP_RECEIVED_INVOICES } from "../graphql/queries/lookups.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  type CollectionResponse,
  deleteYearField,
} from "../helpers/types.js";
import {
  LIST_ISSUED_INVOICES,
  GET_ISSUED_INVOICE,
  LIST_RECEIVED_INVOICES,
  GET_RECEIVED_INVOICE,
} from "../graphql/queries/invoices.js";
import {
  CREATE_ISSUED_INVOICE,
  UPDATE_ISSUED_INVOICE,
  DELETE_ISSUED_INVOICE,
  CREATE_RECEIVED_INVOICE,
  UPDATE_RECEIVED_INVOICE,
  DELETE_RECEIVED_INVOICE,
} from "../graphql/mutations/invoices.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import {
  LOOKUP_DELETE_ISSUED_INVOICE,
  LOOKUP_DELETE_RECEIVED_INVOICE,
} from "../graphql/queries/delete-lookups.js";

// ---------------------------------------------------------------------------
// Shared Zod schemas (invoice-specific)
// ---------------------------------------------------------------------------

const priceTypeEnum = z.enum(["WITHOUT_VAT", "WITH_VAT", "ONLY_BASE", "ONLY_VAT"]);

// Item fields shared by create and update. vatRate/priceType are added per
// variant: create may default them, update must not (items are replaced as a
// whole, so a default would silently overwrite e.g. a 12 % / with-VAT item).
const invoiceItemBaseSchema = z.object({
  description: z.string().describe("Popis položky"),
  amount: z.number().describe("Počet jednotek"),
  unitPriceHc: z.number().describe("Jednotková cena v domácí měně"),
  unitPrice: z
    .number()
    .optional()
    .describe("Jednotková cena v měně dokladu (pro cizí měnu)"),
  amountUnit: z.string().optional().describe("Měrná jednotka (ks, hod, ...)"),
  discountPercentage: z.number().optional().describe("Sleva na položce v %"),
  catalogue: z.string().optional().describe("Katalogové číslo"),
  note: z.string().optional().describe("Poznámka k položce"),
  sequence: z
    .number()
    .int()
    .optional()
    .describe("Pořadí položky (automaticky pokud neuvedeno)"),
  barCode: z.string().optional().describe("Čárový kód"),
  shortCut: z.string().optional().describe("Zkratka skladové zásoby"),
  isDeposit: z.boolean().optional().describe("Zálohová položka"),
  isTaxed: z.boolean().optional().describe("Záloha byla zdaněna"),
  isInverse: z.boolean().optional().describe("Storno zaúčtování zálohy"),
  accountAssignmentShortCut: z
    .string()
    .optional()
    .describe("Zkratka předkontace"),
  vatClassificationShortCut: z
    .string()
    .optional()
    .describe("Zkratka členění DPH"),
  centreShortCut: z.string().optional().describe("Zkratka střediska"),
  jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
  operationShortCut: z.string().optional().describe("Zkratka činnosti"),
});

/** Item of a new invoice — VAT rate and price type fall back to 21 % without VAT. */
const invoiceItemCreateSchema = invoiceItemBaseSchema.extend({
  vatRate: z.number().default(21).describe("Sazba DPH v % (výchozí 21)"),
  priceType: priceTypeEnum.default("WITHOUT_VAT").describe("Typ ceny (výchozí WITHOUT_VAT)"),
});

/**
 * Item of an updated invoice — replaces the existing items, so VAT rate and
 * price type are mandatory (no Zod `.default()` in update schemas).
 */
const invoiceItemUpdateSchema = invoiceItemBaseSchema.extend({
  vatRate: z
    .number()
    .describe("Sazba DPH v % (povinné – položky se při úpravě nahrazují celé, uveď sazbu i u nezměněných položek)"),
  priceType: priceTypeEnum.describe(
    "Typ ceny (povinné – WITHOUT_VAT = bez DPH, WITH_VAT = s DPH, ONLY_BASE = jen základ, ONLY_VAT = jen DPH)",
  ),
});

type InvoiceItemParams = z.infer<typeof invoiceItemCreateSchema> | z.infer<typeof invoiceItemUpdateSchema>;

/** `items` of an update tool — replaced as a whole, so at least one complete item (#17). */
const invoiceUpdateItemsField = z
  .array(invoiceItemUpdateSchema)
  .min(
    1,
    "Úprava položek vyžaduje alespoň 1 položku – smazání všech položek nástroj nepodporuje. Když měníš jen hlavičku, items vynech (stávající položky se zachovají).",
  )
  .optional()
  .describe(
    "Položky faktury – NAHRADÍ všechny existující položky. Pošli kompletní položky včetně sazby DPH (vatRate), " +
      "typu ceny (priceType), slevy, střediska, zakázky, činnosti, předkontace, členění DPH a ceny v cizí měně; " +
      "co nepošleš (včetně údajů, které nástroj nenabízí, např. vazba na skladovou zásobu, kód přenesené " +
      "daňové povinnosti, zvláštní režim DPH, sériová čísla), se ztratí. Min. 1 položka – smazání všech položek " +
      "nástroj nepodporuje. Když měníš jen hlavičku, items vůbec neuváděj: Money by bez nich položky smazalo, proto server " +
      "stávající položky (u faktury bez položek souhrn DPH) pošle zpět beze změny a po zápisu je ověří. Faktura se skladovou " +
      "položkou: Money její položky při opravě nemění a z hlavičky převezme jen popis a texty před a za položkami (vydaná) / " +
      "popis a poznámku (přijatá) – items i ostatní údaje se odmítnou. Faktura s položkami, které nejde přenést (odpočet " +
      "zálohy, Intrastat, zálohové položky), se bez items upravit nedá – update se odmítne.",
  );

const partnerAddressSchema = z
  .object({
    name: z.string().optional().describe("Název firmy"),
    street: z.string().optional().describe("Ulice"),
    municipality: z.string().optional().describe("Město/obec"),
    postalCode: z.string().optional().describe("PSČ"),
    countryName: z.string().optional().describe("Název země"),
    identificationNumber: z.string().optional().describe("IČO"),
    vatIdentificationNumber: z.string().optional().describe("DIČ"),
    email: z.string().optional().describe("E-mail"),
    phoneNumber: z.string().optional().describe("Telefon"),
    guid: z
      .string()
      .optional()
      .describe("GUID existující adresy z adresáře"),
  })
  .optional()
  .describe("Adresa obchodního partnera");

/** partnerAddress of create_*_invoice: what Money does with it (verified 2026-12-15, #76). */
const partnerAddressCreateSchema = partnerAddressSchema.describe(
  "Adresa obchodního partnera. Bez guid Money partnera s novým IČO samo založí i do adresáře; při IČO firmy, " +
    "která v adresáři už je, převezme název a adresu z adresáře (zadané hodnoty ignoruje).",
);

/** partnerAddress of update_*_invoice (#76): what Money does with a partial partner. */
const partnerAddressUpdateSchema = partnerAddressSchema.describe(
  "Úprava partnera dokladu. Money bere partnera jako celek: server doplní z uloženého dokladu IČO, DIČ a nezadané " +
    "části obchodní adresy (a adresu konečného příjemce) a po zápisu je ověří. Nové IČO nebo guid = jiný partner: " +
    "nic se nedoplňuje, pošli celého partnera (Money ho při shodě IČO vezme z adresáře). Partnera, který je firmou " +
    "z adresáře se stejným IČO, nejde na dokladu přejmenovat ani mu změnit adresu (Money převezme údaje z adresáře) – " +
    "úprava se odmítne. Doklad s kontaktní osobou nebo vlastní fakturační adresou partnera se s partnerAddress upravit nedá.",
);

// ---------------------------------------------------------------------------
// Helper: build CompanyInput from flat partner params
// ---------------------------------------------------------------------------

function buildPartnerAddress(
  partner?: z.infer<typeof partnerAddressSchema>,
): Record<string, unknown> | undefined {
  if (!partner) return undefined;

  const result: Record<string, unknown> = {};

  if (partner.guid !== undefined) {
    result.guid = partner.guid;
  }

  // Build businessAddress sub-object (AddressInput).
  const address: Record<string, unknown> = {};
  if (partner.name !== undefined) address.name = partner.name;
  if (partner.street !== undefined) address.street = partner.street;
  if (partner.municipality !== undefined)
    address.municipality = partner.municipality;
  if (partner.postalCode !== undefined) {
    address.municipalityPostalCode = { postalCode: partner.postalCode };
  }
  if (partner.countryName !== undefined) {
    address.countryName = partner.countryName;
  }
  if (Object.keys(address).length > 0) {
    result.businessAddress = address;
  }

  if (partner.identificationNumber !== undefined)
    result.identificationNumber = partner.identificationNumber;
  if (partner.vatIdentificationNumber !== undefined)
    result.vatIdentificationNumber = partner.vatIdentificationNumber;
  if (partner.email !== undefined) result.email = partner.email;
  if (partner.phoneNumber !== undefined)
    result.phoneNumber = partner.phoneNumber;

  return Object.keys(result).length > 0 ? result : undefined;
}

// ---------------------------------------------------------------------------
// Helper: build item input array from tool params
// ---------------------------------------------------------------------------

function buildItemInputs(
  items?: InvoiceItemParams[],
): Record<string, unknown>[] | undefined {
  // Invariant (#17): an empty array never reaches Money S3. Update schemas
  // enforce `.min(1)`; `[]` here still means "omit items", never "delete all".
  if (!items || items.length === 0) return undefined;

  return items.map((item) => {
    const input: Record<string, unknown> = {
      description: item.description,
      amount: item.amount,
      unitPriceHc: item.unitPriceHc,
      vatRate: item.vatRate,
      priceType: item.priceType,
    };

    if (item.unitPrice !== undefined) input.unitPrice = item.unitPrice;
    if (item.amountUnit !== undefined) input.amountUnit = item.amountUnit;
    if (item.discountPercentage !== undefined)
      input.discountPercentage = item.discountPercentage;
    if (item.catalogue !== undefined) input.catalogue = item.catalogue;
    if (item.note !== undefined) input.note = item.note;
    if (item.sequence !== undefined) input.sequence = item.sequence;
    if (item.barCode !== undefined) input.barCode = item.barCode;
    if (item.shortCut !== undefined) input.shortCut = item.shortCut;
    if (item.isDeposit !== undefined) input.isDeposit = item.isDeposit;
    if (item.isTaxed !== undefined) input.isTaxed = item.isTaxed;
    if (item.isInverse !== undefined) input.isInverse = item.isInverse;
    if (item.accountAssignmentShortCut !== undefined)
      input.accountAssignment = { shortCut: item.accountAssignmentShortCut };
    if (item.vatClassificationShortCut !== undefined)
      input.vatClassification = { shortCut: item.vatClassificationShortCut };
    if (item.centreShortCut !== undefined)
      input.centre = { shortCut: item.centreShortCut };
    if (item.jobOrderShortCut !== undefined)
      input.jobOrder = { shortCut: item.jobOrderShortCut };
    if (item.operationShortCut !== undefined)
      input.operation = { shortCut: item.operationShortCut };

    return input;
  });
}

// ---------------------------------------------------------------------------
// Helper: build invoice input from flat params (shared by create + update)
// ---------------------------------------------------------------------------

/**
 * Build the invoice input. Issued invoices are paid to an account (payOn),
 * received ones from it (payFrom). `mode: "update"` never maps a numerical
 * series — sending `numericalSerie` with an update could renumber an existing
 * document.
 */
function buildInvoiceInput(
  params: Record<string, unknown>,
  paymentField: "payOn" | "payFrom",
  mode: "create" | "update",
): Record<string, unknown> {
  const input: Record<string, unknown> = {};

  // Simple scalar fields — !== undefined keeps 0 / false; "" never gets here on
  // update, the schema refuses it (#28)
  if (params.dateOfIssue !== undefined) input.dateOfIssue = params.dateOfIssue;
  if (params.dateOfTaxing !== undefined) input.dateOfTaxing = params.dateOfTaxing;
  if (params.dateOfMaturity !== undefined) input.dateOfMaturity = params.dateOfMaturity;
  if (params.documentNumber !== undefined) input.documentNumber = params.documentNumber;
  if (params.description !== undefined) input.description = params.description;
  if (params.variableSymbol !== undefined) input.variableSymbol = params.variableSymbol;
  if (params.specificSymbol !== undefined) input.specificSymbol = params.specificSymbol;
  if (params.pairingSymbol !== undefined) input.pairingSymbol = params.pairingSymbol;
  if (params.orderNumber !== undefined) input.orderNumber = params.orderNumber;
  if (params.invoiceType !== undefined) input.invoiceType = params.invoiceType;
  if (params.isCreditNote !== undefined) input.isCreditNote = params.isCreditNote;
  if (params.paymentMethod !== undefined) input.paymentMethod = params.paymentMethod;
  if (params.shippingMethod !== undefined) input.shippingMethod = params.shippingMethod;
  if (params.invoiceTextBeforePrices !== undefined)
    input.invoiceTextBeforePrices = params.invoiceTextBeforePrices;
  if (params.invoiceTextBehindPrices !== undefined)
    input.invoiceTextBehindPrices = params.invoiceTextBehindPrices;
  if (params.receivedDocumentNumber !== undefined)
    input.receivedDocumentNumber = params.receivedDocumentNumber;
  if (params.note !== undefined) input.note = params.note;

  // RefInput wrapping: single-field refs
  if (mode === "create" && params.numericalSeriePrefix !== undefined)
    input.numericalSerie = { prefix: params.numericalSeriePrefix };
  if (params.accountAssignmentShortCut !== undefined)
    input.accountAssignment = { shortCut: params.accountAssignmentShortCut };
  if (params.centreShortCut !== undefined)
    input.centre = { shortCut: params.centreShortCut };
  if (params.jobOrderShortCut !== undefined)
    input.jobOrder = { shortCut: params.jobOrderShortCut };
  if (params.operationShortCut !== undefined)
    input.operation = { shortCut: params.operationShortCut };
  if (params.vatClassificationShortCut !== undefined)
    input.vatClassification = { shortCut: params.vatClassificationShortCut };
  Object.assign(
    input,
    buildShortCutRef(paymentField, params.paymentAccountShortCut as string | undefined),
  );

  // Currency (composite ref)
  const currency = buildCurrencyRef(params as RateParams);
  if (currency) input.currency = currency;

  // Partner address
  const partnerAddr = buildPartnerAddress(
    params.partnerAddress as z.infer<typeof partnerAddressSchema>,
  );
  if (partnerAddr) input.partnerAddress = partnerAddr;

  // Items
  const itemInputs = buildItemInputs(
    params.items as InvoiceItemParams[] | undefined,
  );
  if (itemInputs) input.items = itemInputs;

  return input;
}

// ---------------------------------------------------------------------------
// Shared Zod field groups (reused across issued + received tools)
// ---------------------------------------------------------------------------

const invoiceTypeEnum = z
  .enum([
    "NORMAL",
    "ADVANCE",
    "PROFORMA",
    "TAX_DOCUMENT",
    "OLD_ADVANCE",
    "OLD_PROFORMA",
  ]);

const issuedInvoiceSortEnum = z
  .enum([
    "dateOfIssue",
    "documentNumber",
    "totalWithVatHc",
    "dateOfMaturity",
    "amountToPayHc",
    "id",
  ]);

const receivedInvoiceSortEnum = z
  .enum([
    "dateOfIssue",
    "documentNumber",
    "totalWithVatHc",
    "dateOfMaturity",
    "amountToPayHc",
    "id",
  ]);

// ===========================================================================
// Tool registration
// ===========================================================================

export function registerInvoiceTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // -------------------------------------------------------------------------
  // LIST ISSUED INVOICES
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_issued_invoices",
    "Vypíše vydané faktury s filtrováním dle data, firmy, čísla dokladu, variabilního symbolu. Podporuje stránkování a řazení." + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...paginationFields,
      dateFrom: z
        .string()
        .optional()
        .describe("Datum vystavení od (YYYY-MM-DD)"),
      dateTo: z
        .string()
        .optional()
        .describe("Datum vystavení do (YYYY-MM-DD)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      partnerIco: z
        .string()
        .optional()
        .describe("IČO obchodního partnera"),
      remainingAmountGt: z
        .number()
        .optional()
        .describe("Zbývá uhradit více než (Kč) — pro neuhrazené faktury zadejte 0"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: issuedInvoiceSortEnum
        .default("dateOfIssue")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("DESC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
        documentNumber: eqFilter(params.documentNumber),
        variableSymbol: eqFilter(params.variableSymbol),
        partnerAddress: params.partnerIco
          ? partnerIcoFilter(params.partnerIco)
          : undefined,
        remainingAmountToPayHc: params.remainingAmountGt !== undefined
          ? { gt: params.remainingAmountGt }
          : undefined,
        year: eqFilter(params.year),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_ISSUED_INVOICES,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.issuedInvoices.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.issuedInvoices.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // GET ISSUED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "get_issued_invoice",
    `Vrátí detail jedné vydané faktury podle ID včetně položek, úhrad, DPH souhrnu a adres. Úhrady (payments) uvádějí doklad úhrady (paymentDocumentType + paymentDocumentYear + paymentDocumentId), způsob úhrady (paymentMethod, např. CARD, PAYMENT_GATEWAY, REGISTERED_SALE_TRANSFER), částky v měně úhrady, faktury i domácí měně, kurzy, kurzový rozdíl a poznámku. ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID vydané faktury"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_ISSUED_INVOICE,
        root: "issuedInvoices",
        id: params.id,
        year: params.year,
        notFound: `Vydaná faktura s ID ${params.id} nebyla nalezena.`,
        czPluralDative: "vydaným fakturám",
        truncationHint: DETAIL_ITEMS_TRUNCATED_HINT,
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // CREATE ISSUED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "create_issued_invoice",
    "Vytvoří novou vydanou fakturu s položkami. Povinné je datum vystavení, zdanitelného plnění a splatnosti. Položky definují řádky faktury.",
    {
      dateOfIssue: z.string().describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfTaxing: z
        .string()
        .describe("Datum zdanitelného plnění (YYYY-MM-DD)"),
      dateOfMaturity: z.string().describe("Datum splatnosti (YYYY-MM-DD)"),
      numericalSeriePrefix: numericalSeriePrefixField,
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      description: z.string().optional().describe("Popis dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      pairingSymbol: z.string().optional().describe("Párovací symbol"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      invoiceType: invoiceTypeEnum
        .default("NORMAL")
        .describe("Typ faktury"),
      isCreditNote: z.boolean().optional().describe("Dobropis"),
      paymentMethod: z
        .string()
        .optional()
        .describe("Způsob úhrady (např. 'Příkazem')"),
      shippingMethod: z
        .string()
        .optional()
        .describe("Způsob dopravy"),
      currencyCode: z
        .string()
        .optional()
        .describe("Kód měny (např. 'EUR'). Pokud neuvedeno, použije se CZK."),
      exchangeRate: z
        .number()
        .optional()
        .describe("Kurz měny (pro cizí měnu) – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
      exchangeRateAmount: z
        .number()
        .optional()
        .describe("Počet jednotek měny pro kurz (např. 1 nebo 100) – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
      accountAssignmentShortCut: accountAssignmentShortCutField,
      centreShortCut: z.string().optional().describe("Zkratka střediska"),
      jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
      operationShortCut: z.string().optional().describe("Zkratka činnosti"),
      vatClassificationShortCut: vatClassificationShortCutField,
      paymentAccountShortCut: paymentAccountShortCutField,
      invoiceTextBeforePrices: z
        .string()
        .optional()
        .describe("Text před cenami na faktuře"),
      invoiceTextBehindPrices: z
        .string()
        .optional()
        .describe("Text za cenami na faktuře"),
      partnerAddress: partnerAddressCreateSchema,
      items: z
        .array(invoiceItemCreateSchema)
        .optional()
        .describe("Položky faktury"),
    },
    withErrorHandler(async (params) => {
      const invalid = checkAssignmentHasVatClassification(params) ?? exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);

      const input = buildInvoiceInput(params, "payOn", "create");

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_INVOICE, czName: "vydaná faktura" }, params, CREATE_ISSUED_INVOICE, { issuedInvoice: input }, "createIssuedInvoice");
    }),
  );

  // -------------------------------------------------------------------------
  // UPDATE ISSUED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "update_issued_invoice",
    "Aktualizuje existující vydanou fakturu. Identifikace přes GUID faktury. Předejte pouze pole, která chcete změnit. Položky (items) se NAHRAZUJÍ celé – uveď je jen při změně položek, a to kompletní; bez items server stávající položky zachová (odpověď je uvede v preserved).",
    {
      guid: z.string().describe("GUID vydané faktury k aktualizaci"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfTaxing: z
        .string()
        .optional()
        .describe("Datum zdanitelného plnění (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      description: z.string().optional().describe("Popis dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      pairingSymbol: z.string().optional().describe("Párovací symbol"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      invoiceType: invoiceTypeEnum
        .optional()
        .describe("Typ faktury"),
      isCreditNote: z.boolean().optional().describe("Dobropis"),
      paymentMethod: z.string().optional().describe("Způsob úhrady"),
      shippingMethod: z.string().optional().describe("Způsob dopravy"),
      currencyCode: z.string().optional().describe("Kód měny"),
      exchangeRate: z.number().optional().describe("Kurz měny – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým kurzem: shodný se vynechá, jiný se odmítne)"),
      exchangeRateAmount: z
        .number()
        .optional()
        .describe("Počet jednotek měny pro kurz – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým: shodný se vynechá, jiný se odmítne)"),
      accountAssignmentShortCut: accountAssignmentShortCutField,
      centreShortCut: z.string().optional().describe("Zkratka střediska"),
      jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
      operationShortCut: z.string().optional().describe("Zkratka činnosti"),
      vatClassificationShortCut: vatClassificationShortCutField,
      paymentAccountShortCut: paymentAccountShortCutField,
      invoiceTextBeforePrices: z
        .string()
        .optional()
        .describe("Text před cenami"),
      invoiceTextBehindPrices: z
        .string()
        .optional()
        .describe("Text za cenami"),
      partnerAddress: partnerAddressUpdateSchema,
      items: invoiceUpdateItemsField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["guid"],
        documentYear: true,
        storedCheck: exchangeRateCheckForUpdate(params),
        buildVariables: (params) => {
          const input = buildInvoiceInput(params, "payOn", "update");
          input.guid = params.guid;

          return { issuedInvoice: input };
        },
        lookup: () => keyedLookup({
          query: LOOKUP_ISSUED_INVOICES,
          root: "issuedInvoices",
          primary: [{ field: "guid", value: params.guid, label: "GUID" }],
          others: [{ field: "documentNumber", value: params.documentNumber, label: "číslo dokladu" }],
        }),
        mutation: UPDATE_ISSUED_INVOICE,
        mutationKey: "updateIssuedInvoice",
        replacedBlocks: { input: "issuedInvoice", blocks: invoiceBlocks("issued") },
        pairBy: ["documentNumber"],
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // DELETE ISSUED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "delete_issued_invoice",
    "Smaže vydanou fakturu podle jejího ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_issued_invoices)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ISSUED_INVOICE,
        entity: "Vydaná faktura",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ISSUED_INVOICE,
        mutationKey: "deleteIssuedInvoice",
        inputName: "issuedInvoice",
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // LIST RECEIVED INVOICES
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_received_invoices",
    "Vypíše přijaté faktury s filtrováním dle data, firmy, čísla dokladu, variabilního symbolu. Podporuje stránkování a řazení." + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...paginationFields,
      dateFrom: z
        .string()
        .optional()
        .describe("Datum vystavení od (YYYY-MM-DD)"),
      dateTo: z
        .string()
        .optional()
        .describe("Datum vystavení do (YYYY-MM-DD)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      receivedDocumentNumber: z
        .string()
        .optional()
        .describe("Číslo přijatého dokladu"),
      partnerIco: z
        .string()
        .optional()
        .describe("IČO obchodního partnera"),
      remainingAmountGt: z
        .number()
        .optional()
        .describe("Zbývá uhradit více než (Kč) — pro neuhrazené faktury zadejte 0"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: receivedInvoiceSortEnum
        .default("dateOfIssue")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("DESC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
        documentNumber: eqFilter(params.documentNumber),
        variableSymbol: eqFilter(params.variableSymbol),
        receivedDocumentNumber: eqFilter(params.receivedDocumentNumber),
        partnerAddress: params.partnerIco
          ? partnerIcoFilter(params.partnerIco)
          : undefined,
        remainingAmountToPayHc: params.remainingAmountGt !== undefined
          ? { gt: params.remainingAmountGt }
          : undefined,
        year: eqFilter(params.year),
      });
      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_RECEIVED_INVOICES,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.receivedInvoices.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.receivedInvoices.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // GET RECEIVED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "get_received_invoice",
    `Vrátí detail jedné přijaté faktury podle ID včetně položek, úhrad, DPH souhrnu a adres. Úhrady (payments) uvádějí doklad úhrady (paymentDocumentType + paymentDocumentYear + paymentDocumentId), způsob úhrady (paymentMethod), částky v měně úhrady, faktury i domácí měně, kurzy, kurzový rozdíl a poznámku. ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID přijaté faktury"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_RECEIVED_INVOICE,
        root: "receivedInvoices",
        id: params.id,
        year: params.year,
        notFound: `Přijatá faktura s ID ${params.id} nebyla nalezena.`,
        czPluralDative: "přijatým fakturám",
        truncationHint: DETAIL_ITEMS_TRUNCATED_HINT,
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // CREATE RECEIVED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "create_received_invoice",
    "Vytvoří novou přijatou fakturu s položkami. Povinné je datum vystavení, zdanitelného plnění a splatnosti.",
    {
      dateOfIssue: z.string().describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfTaxing: z
        .string()
        .describe("Datum zdanitelného plnění (YYYY-MM-DD)"),
      dateOfMaturity: z.string().describe("Datum splatnosti (YYYY-MM-DD)"),
      numericalSeriePrefix: numericalSeriePrefixField,
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      receivedDocumentNumber: z
        .string()
        .optional()
        .describe("Číslo přijatého dokladu (z dodavatele)"),
      description: z.string().optional().describe("Popis dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      pairingSymbol: z.string().optional().describe("Párovací symbol"),
      note: z.string().optional().describe("Poznámka"),
      invoiceType: invoiceTypeEnum
        .default("NORMAL")
        .describe("Typ faktury"),
      isCreditNote: z.boolean().optional().describe("Dobropis"),
      paymentMethod: z
        .string()
        .optional()
        .describe("Způsob úhrady"),
      currencyCode: z
        .string()
        .optional()
        .describe("Kód měny (např. 'EUR')"),
      exchangeRate: z
        .number()
        .optional()
        .describe("Kurz měny (pro cizí měnu) – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
      exchangeRateAmount: z
        .number()
        .optional()
        .describe("Počet jednotek měny pro kurz – zapisuje se jen spolu s currencyCode (bez něj se odmítne; hodnota 0 nebo 1 domácí měny se vynechá)"),
      accountAssignmentShortCut: accountAssignmentShortCutField,
      centreShortCut: z.string().optional().describe("Zkratka střediska"),
      jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
      operationShortCut: z.string().optional().describe("Zkratka činnosti"),
      vatClassificationShortCut: vatClassificationShortCutField,
      paymentAccountShortCut: paymentAccountShortCutField,
      partnerAddress: partnerAddressCreateSchema,
      items: z
        .array(invoiceItemCreateSchema)
        .optional()
        .describe("Položky faktury"),
    },
    withErrorHandler(async (params) => {
      const invalid = exchangeRateWithoutCurrency(params);
      if (invalid !== undefined) return toolError(invalid);

      const input = buildInvoiceInput(params, "payFrom", "create");

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVED_INVOICE, czName: "přijatá faktura" }, params, CREATE_RECEIVED_INVOICE, { receivedInvoice: input }, "createReceivedInvoice");
    }),
  );

  // -------------------------------------------------------------------------
  // UPDATE RECEIVED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "update_received_invoice",
    "Aktualizuje existující přijatou fakturu. Identifikace přes GUID faktury. Předejte pouze pole, která chcete změnit. Položky (items) se NAHRAZUJÍ celé – uveď je jen při změně položek, a to kompletní; bez items server stávající položky zachová (odpověď je uvede v preserved).",
    {
      guid: z.string().describe("GUID přijaté faktury k aktualizaci"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfTaxing: z
        .string()
        .optional()
        .describe("Datum zdanitelného plnění (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      receivedDocumentNumber: z
        .string()
        .optional()
        .describe("Číslo přijatého dokladu"),
      description: z.string().optional().describe("Popis dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      pairingSymbol: z.string().optional().describe("Párovací symbol"),
      note: z.string().optional().describe("Poznámka"),
      invoiceType: invoiceTypeEnum
        .optional()
        .describe("Typ faktury"),
      isCreditNote: z.boolean().optional().describe("Dobropis"),
      paymentMethod: z.string().optional().describe("Způsob úhrady"),
      currencyCode: z.string().optional().describe("Kód měny"),
      exchangeRate: z.number().optional().describe("Kurz měny – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým kurzem: shodný se vynechá, jiný se odmítne)"),
      exchangeRateAmount: z
        .number()
        .optional()
        .describe("Počet jednotek měny pro kurz – zapisuje se jen spolu s currencyCode (bez něj se porovná s uloženým: shodný se vynechá, jiný se odmítne)"),
      accountAssignmentShortCut: accountAssignmentShortCutField,
      centreShortCut: z.string().optional().describe("Zkratka střediska"),
      jobOrderShortCut: z.string().optional().describe("Zkratka zakázky"),
      operationShortCut: z.string().optional().describe("Zkratka činnosti"),
      vatClassificationShortCut: vatClassificationShortCutField,
      paymentAccountShortCut: paymentAccountShortCutField,
      partnerAddress: partnerAddressUpdateSchema,
      items: invoiceUpdateItemsField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["guid"],
        documentYear: true,
        storedCheck: exchangeRateCheckForUpdate(params),
        buildVariables: (params) => {
          const input = buildInvoiceInput(params, "payFrom", "update");
          input.guid = params.guid;

          return { receivedInvoice: input };
        },
        lookup: () => keyedLookup({
          query: LOOKUP_RECEIVED_INVOICES,
          root: "receivedInvoices",
          primary: [{ field: "guid", value: params.guid, label: "GUID" }],
          others: [{ field: "documentNumber", value: params.documentNumber, label: "číslo dokladu" }],
        }),
        mutation: UPDATE_RECEIVED_INVOICE,
        mutationKey: "updateReceivedInvoice",
        replacedBlocks: { input: "receivedInvoice", blocks: invoiceBlocks("received") },
        pairBy: ["documentNumber"],
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // DELETE RECEIVED INVOICE
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "delete_received_invoice",
    "Smaže přijatou fakturu podle jejího ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_received_invoices)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_RECEIVED_INVOICE,
        entity: "Přijatá faktura",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_RECEIVED_INVOICE,
        mutationKey: "deleteReceivedInvoice",
        inputName: "receivedInvoice",
      }),
    ),
  );
}
