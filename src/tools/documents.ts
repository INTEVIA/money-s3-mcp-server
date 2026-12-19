import { z } from "zod";
import { DELETED_RECORDS_NOTE, includeDeletedField, withoutDeleted } from "../helpers/deleted-records.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import { DOCUMENT_BY_ID_HINT, documentByIdYearField, fetchDocumentById } from "../helpers/document-detail.js";
import type { MoneyS3Client } from "../graphql/client.js";

import { toPaginationArgs } from "../helpers/pagination.js";
import {
  dateRangeFilter,
  dateTimeRangeFilter,
  DATE_OR_DATE_TIME_RE,
  isValidDateOrDateTime,
  eqFilter,
  buildWhere,
  buildOrder,
  DOCUMENT_TIE_BREAKERS,
} from "../helpers/filters.js";
import {
  toolListResponse,
  withErrorHandler,
} from "../helpers/response.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
  deleteYearField,
} from "../helpers/types.js";
import { executeDocumentCreate } from "../helpers/document-number-check.js";
import {
  CREATE_NUMBER_CHECK_BANK_STATEMENT,
  CREATE_NUMBER_CHECK_CASH_VOUCHER,
  CREATE_NUMBER_CHECK_INTERNAL_DOCUMENT,
  CREATE_NUMBER_CHECK_LIABILITY,
  CREATE_NUMBER_CHECK_RECEIVABLE,
} from "../graphql/queries/create-lookups.js";
import {
  accountAssignmentShortCutField,
  bankAccountShortCutField,
  buildPostingInput,
  buildShortCutRef,
  cashBoxShortCutField,
  dateOfTaxingField,
  numericalSeriePrefixField,
  paymentAccountShortCutField,
  vatClassificationShortCutField,
} from "../helpers/document-fields.js";
import { executeGuardedUpdate, keyedLookup, q } from "../helpers/update-guard.js";
import { bankStatementBlocks, cashVoucherBlocks, postedDocumentBlocks } from "../helpers/replaced-blocks.js";
import { LOOKUP_BANK_STATEMENTS, LOOKUP_CASH_VOUCHERS, LOOKUP_INTERNAL_DOCUMENTS, LOOKUP_LIABILITIES, LOOKUP_RECEIVABLES } from "../graphql/queries/lookups.js";
import {
  LIST_CASH_VOUCHERS,
  GET_CASH_VOUCHER,
  LIST_BANK_STATEMENTS,
  GET_BANK_STATEMENT,
  LIST_INTERNAL_DOCUMENTS,
  GET_INTERNAL_DOCUMENT,
  LIST_LIABILITIES,
  GET_LIABILITY,
  LIST_RECEIVABLES,
  GET_RECEIVABLE,
  LIST_REGISTERED_SALES,
} from "../graphql/queries/documents.js";
import {
  CREATE_CASH_VOUCHER,
  UPDATE_CASH_VOUCHER,
  DELETE_CASH_VOUCHER,
  CREATE_BANK_STATEMENT,
  UPDATE_BANK_STATEMENT,
  DELETE_BANK_STATEMENT,
  CREATE_INTERNAL_DOCUMENT,
  UPDATE_INTERNAL_DOCUMENT,
  DELETE_INTERNAL_DOCUMENT,
  CREATE_LIABILITY,
  UPDATE_LIABILITY,
  DELETE_LIABILITY,
  CREATE_RECEIVABLE,
  UPDATE_RECEIVABLE,
  DELETE_RECEIVABLE,
} from "../graphql/mutations/documents.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import {
  LOOKUP_DELETE_BANK_STATEMENT,
  LOOKUP_DELETE_CASH_VOUCHER,
  LOOKUP_DELETE_INTERNAL_DOCUMENT,
  LOOKUP_DELETE_LIABILITY,
  LOOKUP_DELETE_RECEIVABLE,
} from "../graphql/queries/delete-lookups.js";

// ---------------------------------------------------------------------------
// Shared Zod schemas for common document filter params
// ---------------------------------------------------------------------------

const documentFilterSchema = {
  ...paginationFields,
  dateFrom: z
    .string()
    .optional()
    .describe("Datum vystavení od (YYYY-MM-DD)"),
  dateTo: z
    .string()
    .optional()
    .describe("Datum vystavení do (YYYY-MM-DD)"),
  documentNumber: z
    .string()
    .optional()
    .describe("Číslo dokladu"),
  variableSymbol: z
    .string()
    .optional()
    .describe("Variabilní symbol"),
  year: yearSchema
    .optional()
    .describe("Účetní rok"),
};

/**
 * Date or ISO 8601 date-time with an offset — for DateTime filters (#43).
 * A bare date is widened to the whole Czech day by dateTimeRangeFilter();
 * a date-time without seconds gets ":00" there (RFC 3339 requires seconds).
 * A non-existent day (2026-02-30) or time (25:00) is refused before any
 * request by a round-trip check (isValidDateOrDateTime()).
 * A function, not a shared instance: a reused Zod instance becomes a JSON
 * Schema `$ref` in inputSchema, which clients (and the contract check) cannot
 * read as a plain string parameter.
 */
const DATE_OR_DATE_TIME_MESSAGE =
  "Očekává se existující datum YYYY-MM-DD nebo datum a čas ISO 8601 s časovou zónou (např. 2026-03-01T08:00:00+01:00)";
const dateOrDateTimeSchema = () => z
  .string()
  .regex(DATE_OR_DATE_TIME_RE, DATE_OR_DATE_TIME_MESSAGE)
  .refine(isValidDateOrDateTime, DATE_OR_DATE_TIME_MESSAGE);

const registeredSaleDocumentTypes = ["SALE_SLIP", "CASH_VOUCHER", "RECEIVABLE", "INTERNAL_DOCUMENT"] as const;
const registeredSaleStatuses = [
  "NOT_REGISTERED_SALE",
  "REGISTERED_SALE",
  "EXTERNAL_REGISTERED_SALE",
  "EXTERNAL_NOT_REGISTERED_SALE",
  "INTERNAL_NOT_REGISTERED_SALE",
] as const;
const registeredSaleCancels = ["WITHOUT_CANCEL", "CANCELED_REGISTERED_SALE", "CANCELING_REGISTERED_SALE"] as const;
const registeredSaleVersions = ["VERSION1", "VERSION2"] as const;

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerDocumentTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // =========================================================================
  // CASH VOUCHERS (Pokladní doklady)
  // =========================================================================

  defineTool(
    server,
    "list_cash_vouchers",
    "Vypíše pokladní doklady s filtrováním dle data, čísla dokladu, pokladny, variabilního symbolu" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...documentFilterSchema,
      cashBoxShortCut: z.string().optional().describe("Zkratka pokladny (přesná shoda, např. POKL)"),
      description: z.string().optional().describe("Popis dokladu (přesná shoda)"),
      sortBy: z
        .enum(["id", "documentNumber", "dateOfIssue", "totalWithVatHc", "year"])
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
        description: eqFilter(params.description),
        cashBox: params.cashBoxShortCut
          ? { shortCut: { eq: params.cashBoxShortCut } }
          : undefined,
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_CASH_VOUCHERS,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.cashVouchers.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.cashVouchers.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  defineTool(
    server,
    "get_cash_voucher",
    `Zobrazí detail pokladního dokladu podle ID. ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID pokladního dokladu"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_CASH_VOUCHER,
        root: "cashVouchers",
        id: params.id,
        year: params.year,
        notFound: `Pokladní doklad s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "pokladním dokladům",
      }),
    ),
  );

  defineTool(
    server,
    "create_cash_voucher",
    "Vytvoří nový pokladní doklad",
    {
      isExpense: z.boolean().describe("Výdaj (true) nebo příjem (false)"),
      documentNumber: z
        .string()
        .optional()
        .describe("Číslo dokladu"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfPayment: z
        .string()
        .optional()
        .describe("Datum úhrady (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      partnerName: z
        .string()
        .optional()
        .describe("Název partnera na dokladu"),
      partnerIco: z.string().optional().describe("IČO partnera na dokladu"),
      cashBoxShortCut: cashBoxShortCutField,
      numericalSeriePrefix: numericalSeriePrefixField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) => {
      const cashVoucher = cleanInput({
        isExpense: params.isExpense,
        documentNumber: params.documentNumber,
        dateOfIssue: params.dateOfIssue,
        dateOfPayment: params.dateOfPayment,
        dateOfAccountingEvent: params.dateOfAccountingEvent,
        dateOfTaxing: params.dateOfTaxing,
        variableSymbol: params.variableSymbol,
        description: params.description,
        note: params.note,
        partnerAddress:
          params.partnerName !== undefined || params.partnerIco !== undefined
            ? cleanInput({
                businessAddress: params.partnerName !== undefined
                  ? { name: params.partnerName }
                  : undefined,
                identificationNumber: params.partnerIco,
              })
            : undefined,
        ...buildShortCutRef("cashBox", params.cashBoxShortCut),
        ...buildPostingInput(params),
      });

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_CASH_VOUCHER, czName: "pokladní doklad" }, params, CREATE_CASH_VOUCHER, { cashVoucher }, "createCashVoucher");
    }),
  );

  defineTool(
    server,
    "update_cash_voucher",
    "Aktualizuje existující pokladní doklad. Money při úpravě nahrazuje položky, souhrn DPH a účetní položky celé: server je pošle zpět z uloženého dokladu a po zápisu ověří (odpověď je uvede v preserved).",
    {
      guid: z.string().describe("GUID pokladního dokladu (UUID)"),
      isExpense: z
        .boolean()
        .optional()
        .describe("Výdaj (true) nebo příjem (false)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfPayment: z
        .string()
        .optional()
        .describe("Datum úhrady (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      dateOfTaxing: dateOfTaxingField,
      cashBoxShortCut: cashBoxShortCutField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["guid"],
        documentYear: true,
        buildVariables: (params) => {
          const cashVoucher = cleanInput({
            guid: params.guid,
            isExpense: params.isExpense,
            documentNumber: params.documentNumber,
            dateOfIssue: params.dateOfIssue,
            dateOfPayment: params.dateOfPayment,
            dateOfAccountingEvent: params.dateOfAccountingEvent,
            variableSymbol: params.variableSymbol,
            description: params.description,
            note: params.note,
            dateOfTaxing: params.dateOfTaxing,
            ...buildShortCutRef("cashBox", params.cashBoxShortCut),
            ...buildPostingInput(params),
          });

          return { cashVoucher };
        },
        lookup: () => keyedLookup({
          query: LOOKUP_CASH_VOUCHERS,
          root: "cashVouchers",
          primary: [{ field: "guid", value: params.guid, label: "GUID" }],
          others: [{ field: "documentNumber", value: params.documentNumber, label: "číslo dokladu" }],
        }),
        mutation: UPDATE_CASH_VOUCHER,
        mutationKey: "updateCashVoucher",
        replacedBlocks: { input: "cashVoucher", blocks: cashVoucherBlocks() },
        pairBy: ["documentNumber"],
      }),
    ),
  );

  defineTool(
    server,
    "delete_cash_voucher",
    "Smaže pokladní doklad. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_cash_vouchers)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_CASH_VOUCHER,
        entity: "Pokladní doklad",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_CASH_VOUCHER,
        mutationKey: "deleteCashVoucher",
        inputName: "cashVoucher",
      }),
    ),
  );

  // =========================================================================
  // BANK STATEMENTS (Bankovní výpisy)
  // =========================================================================

  defineTool(
    server,
    "list_bank_statements",
    "Vypíše bankovní výpisy s filtrováním dle data, bankovního účtu, čísla dokladu, popisu, variabilního symbolu" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...documentFilterSchema,
      bankAccountShortCut: z.string().optional().describe("Zkratka bankovního účtu (přesná shoda, např. BAN, ÚVĚR-ČS 25)"),
      description: z.string().optional().describe("Popis dokladu (přesná shoda)"),
      sortBy: z
        .enum([
          "id",
          "documentNumber",
          "bankStatementNumber",
          "dateOfIssue",
          "totalWithVatHc",
          "year",
        ])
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
        description: eqFilter(params.description),
        bankAccount: params.bankAccountShortCut
          ? { shortCut: { eq: params.bankAccountShortCut } }
          : undefined,
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_BANK_STATEMENTS,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.bankStatements.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.bankStatements.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  defineTool(
    server,
    "get_bank_statement",
    `Zobrazí detail bankovního výpisu podle ID. ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID bankovního výpisu"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_BANK_STATEMENT,
        root: "bankStatements",
        id: params.id,
        year: params.year,
        notFound: `Bankovní výpis s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "bankovním výpisům",
      }),
    ),
  );

  defineTool(
    server,
    "create_bank_statement",
    "Vytvoří nový bankovní výpis",
    {
      isExpense: z.boolean().describe("Výdaj (true) nebo příjem (false)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      bankStatementNumber: z
        .number()
        .int()
        .optional()
        .describe("Číslo bankovního výpisu"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfPayment: z
        .string()
        .optional()
        .describe("Datum úhrady (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      constantSymbol: z.string().optional().describe("Konstantní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      partnerName: z
        .string()
        .optional()
        .describe("Název partnera na dokladu"),
      partnerIco: z.string().optional().describe("IČO partnera na dokladu"),
      bankAccountShortCut: bankAccountShortCutField,
      numericalSeriePrefix: numericalSeriePrefixField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) => {
      const bankStatement = cleanInput({
        isExpense: params.isExpense,
        documentNumber: params.documentNumber,
        bankStatementNumber: params.bankStatementNumber,
        dateOfIssue: params.dateOfIssue,
        dateOfPayment: params.dateOfPayment,
        dateOfAccountingEvent: params.dateOfAccountingEvent,
        dateOfTaxing: params.dateOfTaxing,
        variableSymbol: params.variableSymbol,
        constantSymbol: params.constantSymbol,
        specificSymbol: params.specificSymbol,
        description: params.description,
        note: params.note,
        partnerAddress:
          params.partnerName !== undefined || params.partnerIco !== undefined
            ? cleanInput({
                businessAddress: params.partnerName !== undefined
                  ? { name: params.partnerName }
                  : undefined,
                identificationNumber: params.partnerIco,
              })
            : undefined,
        ...buildShortCutRef("bankAccount", params.bankAccountShortCut),
        ...buildPostingInput(params),
      });

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_BANK_STATEMENT, czName: "bankovní doklad" }, params, CREATE_BANK_STATEMENT, { bankStatement }, "createBankStatement");
    }),
  );

  defineTool(
    server,
    "update_bank_statement",
    "Aktualizuje existující bankovní výpis (identifikace dle čísla dokladu). Money při úpravě nahrazuje souhrn DPH celý: server ho pošle zpět z uloženého dokladu; doklad s položkami nebo rozúčtováním update neumí zapsat zpět a odmítne ho (Money by je smazalo).",
    {
      documentNumber: z
        .string()
        .describe("Číslo dokladu pro identifikaci"),
      isExpense: z
        .boolean()
        .optional()
        .describe("Výdaj (true) nebo příjem (false)"),
      bankStatementNumber: z
        .number()
        .int()
        .optional()
        .describe("Číslo bankovního výpisu"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfPayment: z
        .string()
        .optional()
        .describe("Datum úhrady (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      constantSymbol: z.string().optional().describe("Konstantní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      dateOfTaxing: dateOfTaxingField,
      bankAccountShortCut: bankAccountShortCutField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber"],
        documentYear: true,
        buildVariables: (params) => {
          const bankStatement = cleanInput({
            documentNumber: params.documentNumber,
            isExpense: params.isExpense,
            bankStatementNumber: params.bankStatementNumber,
            dateOfIssue: params.dateOfIssue,
            dateOfPayment: params.dateOfPayment,
            dateOfAccountingEvent: params.dateOfAccountingEvent,
            variableSymbol: params.variableSymbol,
            constantSymbol: params.constantSymbol,
            specificSymbol: params.specificSymbol,
            description: params.description,
            note: params.note,
            dateOfTaxing: params.dateOfTaxing,
            ...buildShortCutRef("bankAccount", params.bankAccountShortCut),
            ...buildPostingInput(params),
          });

          return { bankStatement };
        },
        lookup: () => ({
          query: LOOKUP_BANK_STATEMENTS,
          root: "bankStatements",
          where: { documentNumber: { eq: params.documentNumber } },
          label: `číslo dokladu ${q(params.documentNumber)}`,
          mode: "unique",
        }),
        mutation: UPDATE_BANK_STATEMENT,
        mutationKey: "updateBankStatement",
        replacedBlocks: { input: "bankStatement", blocks: bankStatementBlocks() },
      }),
    ),
  );

  defineTool(
    server,
    "delete_bank_statement",
    "Smaže bankovní výpis. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_bank_statements)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_BANK_STATEMENT,
        entity: "Bankovní doklad",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_BANK_STATEMENT,
        mutationKey: "deleteBankStatement",
        inputName: "bankStatement",
      }),
    ),
  );

  // =========================================================================
  // INTERNAL DOCUMENTS (Interní doklady)
  // =========================================================================

  defineTool(
    server,
    "list_internal_documents",
    "Vypíše interní doklady s filtrováním dle data, čísla dokladu, variabilního symbolu" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...paginationFields,
      dateFrom: z
        .string()
        .optional()
        .describe("Datum účtování od (YYYY-MM-DD)"),
      dateTo: z
        .string()
        .optional()
        .describe("Datum účtování do (YYYY-MM-DD)"),
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: z
        .enum([
          "id",
          "documentNumber",
          "dateOfAccountingEvent",
          "totalWithVatHc",
          "year",
        ])
        .default("id")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("ASC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        dateOfAccountingEvent: dateRangeFilter(
          params.dateFrom,
          params.dateTo,
        ),
        documentNumber: eqFilter(params.documentNumber),
        variableSymbol: eqFilter(params.variableSymbol),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_INTERNAL_DOCUMENTS,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.internalDocuments.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.internalDocuments.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  defineTool(
    server,
    "get_internal_document",
    `Zobrazí detail interního dokladu podle ID. ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID interního dokladu"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_INTERNAL_DOCUMENT,
        root: "internalDocuments",
        id: params.id,
        year: params.year,
        notFound: `Interní doklad s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "interním dokladům",
      }),
    ),
  );

  defineTool(
    server,
    "create_internal_document",
    "Vytvoří nový interní doklad",
    {
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      dateOfVatApplication: z
        .string()
        .optional()
        .describe("Datum uplatnění DPH (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      partnerName: z
        .string()
        .optional()
        .describe("Název partnera na dokladu"),
      partnerIco: z.string().optional().describe("IČO partnera na dokladu"),
      numericalSeriePrefix: numericalSeriePrefixField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) => {
      const internalDocument = cleanInput({
        documentNumber: params.documentNumber,
        year: params.year,
        dateOfAccountingEvent: params.dateOfAccountingEvent,
        dateOfTaxing: params.dateOfTaxing,
        dateOfVatApplication: params.dateOfVatApplication,
        variableSymbol: params.variableSymbol,
        description: params.description,
        note: params.note,
        partnerAddress:
          params.partnerName !== undefined || params.partnerIco !== undefined
            ? cleanInput({
                businessAddress: params.partnerName !== undefined
                  ? { name: params.partnerName }
                  : undefined,
                identificationNumber: params.partnerIco,
              })
            : undefined,
        ...buildPostingInput(params),
      });

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_INTERNAL_DOCUMENT, czName: "interní doklad" }, params, CREATE_INTERNAL_DOCUMENT, { internalDocument }, "createInternalDocument");
    }),
  );

  defineTool(
    server,
    "update_internal_document",
    "Aktualizuje existující interní doklad (identifikace dle čísla dokladu a roku). Money při úpravě nahrazuje souhrn DPH a účetní položky celé: server je pošle zpět z uloženého dokladu a po zápisu ověří (odpověď je uvede v preserved); doklad s částmi, které update neumí zapsat zpět, se odmítne.",
    {
      documentNumber: z
        .string()
        .describe("Číslo dokladu pro identifikaci"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber", "year"],
        documentYear: true,
        buildVariables: (params) => {
          const internalDocument = cleanInput({
            documentNumber: params.documentNumber,
            year: params.year,
            dateOfAccountingEvent: params.dateOfAccountingEvent,
            dateOfTaxing: params.dateOfTaxing,
            variableSymbol: params.variableSymbol,
            description: params.description,
            note: params.note,
            ...buildPostingInput(params),
          });

          return { internalDocument };
        },
        lookup: () => ({
          query: LOOKUP_INTERNAL_DOCUMENTS,
          root: "internalDocuments",
          where: { documentNumber: { eq: params.documentNumber }, ...(params.year !== undefined ? { year: { eq: params.year } } : {}) },
          label: `číslo dokladu ${q(params.documentNumber)}${params.year !== undefined ? ` (rok ${params.year})` : ""}`,
          mode: "unique",
        }),
        mutation: UPDATE_INTERNAL_DOCUMENT,
        mutationKey: "updateInternalDocument",
        replacedBlocks: { input: "internalDocument", blocks: postedDocumentBlocks() },
      }),
    ),
  );

  defineTool(
    server,
    "delete_internal_document",
    "Smaže interní doklad. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_internal_documents)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_INTERNAL_DOCUMENT,
        entity: "Interní doklad",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_INTERNAL_DOCUMENT,
        mutationKey: "deleteInternalDocument",
        inputName: "internalDocument",
      }),
    ),
  );

  // =========================================================================
  // LIABILITIES (Závazky)
  // =========================================================================

  defineTool(
    server,
    "list_liabilities",
    "Vypíše závazky s filtrováním dle data, čísla dokladu, variabilního symbolu" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...documentFilterSchema,
      sortBy: z
        .enum([
          "id",
          "documentNumber",
          "dateOfIssue",
          "dateOfMaturity",
          "totalWithVatHc",
          "remainingAmountToPayHc",
          "year",
        ])
        .default("id")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("ASC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
        documentNumber: eqFilter(params.documentNumber),
        variableSymbol: eqFilter(params.variableSymbol),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_LIABILITIES,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.liabilities.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.liabilities.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  defineTool(
    server,
    "get_liability",
    `Zobrazí detail závazku podle ID včetně úhrad (payments: doklad a způsob úhrady, částky, kurzy, měny, kurzový rozdíl, poznámka). ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID závazku"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_LIABILITY,
        root: "liabilities",
        id: params.id,
        year: params.year,
        notFound: `Závazek s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "závazkům",
      }),
    ),
  );

  defineTool(
    server,
    "create_liability",
    "Vytvoří nový závazek",
    {
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      dateOfVatApplication: z
        .string()
        .optional()
        .describe("Datum uplatnění DPH (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      constantSymbol: z.string().optional().describe("Konstantní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      receivedDocumentNumber: z
        .string()
        .optional()
        .describe("Číslo přijatého dokladu"),
      note: z.string().optional().describe("Poznámka"),
      isCreditNote: z
        .boolean()
        .optional()
        .describe("Dobropis (true/false)"),
      partnerName: z
        .string()
        .optional()
        .describe("Název partnera na dokladu"),
      partnerIco: z.string().optional().describe("IČO partnera na dokladu"),
      paymentAccountShortCut: paymentAccountShortCutField,
      numericalSeriePrefix: numericalSeriePrefixField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) => {
      const liability = cleanInput({
        documentNumber: params.documentNumber,
        year: params.year,
        dateOfIssue: params.dateOfIssue,
        dateOfMaturity: params.dateOfMaturity,
        dateOfAccountingEvent: params.dateOfAccountingEvent,
        dateOfTaxing: params.dateOfTaxing,
        dateOfVatApplication: params.dateOfVatApplication,
        variableSymbol: params.variableSymbol,
        constantSymbol: params.constantSymbol,
        specificSymbol: params.specificSymbol,
        description: params.description,
        receivedDocumentNumber: params.receivedDocumentNumber,
        note: params.note,
        isCreditNote: params.isCreditNote,
        partnerAddress:
          params.partnerName !== undefined || params.partnerIco !== undefined
            ? cleanInput({
                businessAddress: params.partnerName !== undefined
                  ? { name: params.partnerName }
                  : undefined,
                identificationNumber: params.partnerIco,
              })
            : undefined,
        ...buildShortCutRef("payFrom", params.paymentAccountShortCut),
        ...buildPostingInput(params),
      });

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_LIABILITY, czName: "ostatní závazek" }, params, CREATE_LIABILITY, { liability }, "createLiability");
    }),
  );

  defineTool(
    server,
    "update_liability",
    "Aktualizuje existující závazek (identifikace dle čísla dokladu a roku). Money při úpravě nahrazuje souhrn DPH a účetní položky celé: server je pošle zpět z uloženého dokladu a po zápisu ověří (odpověď je uvede v preserved); doklad s částmi, které update neumí zapsat zpět, se odmítne.",
    {
      documentNumber: z
        .string()
        .describe("Číslo dokladu pro identifikaci"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      dateOfTaxing: dateOfTaxingField,
      paymentAccountShortCut: paymentAccountShortCutField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber", "year"],
        documentYear: true,
        buildVariables: (params) => {
          const liability = cleanInput({
            documentNumber: params.documentNumber,
            year: params.year,
            dateOfIssue: params.dateOfIssue,
            dateOfMaturity: params.dateOfMaturity,
            dateOfAccountingEvent: params.dateOfAccountingEvent,
            variableSymbol: params.variableSymbol,
            description: params.description,
            note: params.note,
            dateOfTaxing: params.dateOfTaxing,
            ...buildShortCutRef("payFrom", params.paymentAccountShortCut),
            ...buildPostingInput(params),
          });

          return { liability };
        },
        lookup: () => ({
          query: LOOKUP_LIABILITIES,
          root: "liabilities",
          where: { documentNumber: { eq: params.documentNumber }, ...(params.year !== undefined ? { year: { eq: params.year } } : {}) },
          label: `číslo dokladu ${q(params.documentNumber)}${params.year !== undefined ? ` (rok ${params.year})` : ""}`,
          mode: "unique",
        }),
        mutation: UPDATE_LIABILITY,
        mutationKey: "updateLiability",
        replacedBlocks: { input: "liability", blocks: postedDocumentBlocks() },
      }),
    ),
  );

  defineTool(
    server,
    "delete_liability",
    "Smaže závazek. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_liabilities)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_LIABILITY,
        entity: "Závazek",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_LIABILITY,
        mutationKey: "deleteLiability",
        inputName: "liability",
      }),
    ),
  );

  // =========================================================================
  // RECEIVABLES (Pohledávky)
  // =========================================================================

  defineTool(
    server,
    "list_receivables",
    "Vypíše pohledávky s filtrováním dle data, čísla dokladu, variabilního symbolu" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...documentFilterSchema,
      sortBy: z
        .enum([
          "id",
          "documentNumber",
          "dateOfIssue",
          "dateOfMaturity",
          "totalWithVatHc",
          "remainingAmountToPayHc",
          "year",
        ])
        .default("id")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("ASC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        dateOfIssue: dateRangeFilter(params.dateFrom, params.dateTo),
        documentNumber: eqFilter(params.documentNumber),
        variableSymbol: eqFilter(params.variableSymbol),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(
        LIST_RECEIVABLES,
        { skip, take, where, order },
      );

      const live = withoutDeleted(result.receivables.items, params.includeDeleted);
      return toolListResponse(
        live.items,
        result.receivables.totalCount,
        params.page,
        params.pageSize,
        live.extra,
      );
    }),
  );

  defineTool(
    server,
    "get_receivable",
    `Zobrazí detail pohledávky podle ID včetně úhrad (payments: doklad a způsob úhrady, částky, kurzy, měny, kurzový rozdíl, poznámka). ${DOCUMENT_BY_ID_HINT}`,
    {
      id: idSchema.describe("ID pohledávky"),
      year: documentByIdYearField,
    },
    withErrorHandler(async (params) =>
      fetchDocumentById(client, {
        query: GET_RECEIVABLE,
        root: "receivables",
        id: params.id,
        year: params.year,
        notFound: `Pohledávka s ID ${params.id} nebyla nalezena.`,
        czPluralDative: "pohledávkám",
      }),
    ),
  );

  defineTool(
    server,
    "create_receivable",
    "Vytvoří novou pohledávku",
    {
      documentNumber: z.string().optional().describe("Číslo dokladu"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      dateOfTaxing: dateOfTaxingField,
      dateOfVatApplication: z
        .string()
        .optional()
        .describe("Datum uplatnění DPH (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      constantSymbol: z.string().optional().describe("Konstantní symbol"),
      specificSymbol: z.string().optional().describe("Specifický symbol"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      isCreditNote: z
        .boolean()
        .optional()
        .describe("Dobropis (true/false)"),
      partnerName: z
        .string()
        .optional()
        .describe("Název partnera na dokladu"),
      partnerIco: z.string().optional().describe("IČO partnera na dokladu"),
      numericalSeriePrefix: numericalSeriePrefixField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) => {
      const receivable = cleanInput({
        documentNumber: params.documentNumber,
        year: params.year,
        dateOfIssue: params.dateOfIssue,
        dateOfMaturity: params.dateOfMaturity,
        dateOfAccountingEvent: params.dateOfAccountingEvent,
        dateOfTaxing: params.dateOfTaxing,
        dateOfVatApplication: params.dateOfVatApplication,
        variableSymbol: params.variableSymbol,
        constantSymbol: params.constantSymbol,
        specificSymbol: params.specificSymbol,
        orderNumber: params.orderNumber,
        description: params.description,
        note: params.note,
        isCreditNote: params.isCreditNote,
        partnerAddress:
          params.partnerName !== undefined || params.partnerIco !== undefined
            ? cleanInput({
                businessAddress: params.partnerName !== undefined
                  ? { name: params.partnerName }
                  : undefined,
                identificationNumber: params.partnerIco,
              })
            : undefined,
        ...buildPostingInput(params),
      });

      return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_RECEIVABLE, czName: "ostatní pohledávka" }, params, CREATE_RECEIVABLE, { receivable }, "createReceivable");
    }),
  );

  defineTool(
    server,
    "update_receivable",
    "Aktualizuje existující pohledávku (identifikace dle čísla dokladu a roku). Money při úpravě nahrazuje souhrn DPH a účetní položky celé: server je pošle zpět z uloženého dokladu a po zápisu ověří (odpověď je uvede v preserved); doklad s částmi, které update neumí zapsat zpět, se odmítne.",
    {
      documentNumber: z
        .string()
        .describe("Číslo dokladu pro identifikaci"),
      year: yearSchema.optional().describe("Účetní rok"),
      dateOfIssue: z
        .string()
        .optional()
        .describe("Datum vystavení (YYYY-MM-DD)"),
      dateOfMaturity: z
        .string()
        .optional()
        .describe("Datum splatnosti (YYYY-MM-DD)"),
      dateOfAccountingEvent: z
        .string()
        .optional()
        .describe("Datum účtování (YYYY-MM-DD)"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      description: z.string().optional().describe("Popis dokladu"),
      note: z.string().optional().describe("Poznámka"),
      dateOfTaxing: dateOfTaxingField,
      accountAssignmentShortCut: accountAssignmentShortCutField,
      vatClassificationShortCut: vatClassificationShortCutField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["documentNumber", "year"],
        documentYear: true,
        buildVariables: (params) => {
          const receivable = cleanInput({
            documentNumber: params.documentNumber,
            year: params.year,
            dateOfIssue: params.dateOfIssue,
            dateOfMaturity: params.dateOfMaturity,
            dateOfAccountingEvent: params.dateOfAccountingEvent,
            variableSymbol: params.variableSymbol,
            orderNumber: params.orderNumber,
            description: params.description,
            note: params.note,
            dateOfTaxing: params.dateOfTaxing,
            ...buildPostingInput(params),
          });

          return { receivable };
        },
        lookup: () => ({
          query: LOOKUP_RECEIVABLES,
          root: "receivables",
          where: { documentNumber: { eq: params.documentNumber }, ...(params.year !== undefined ? { year: { eq: params.year } } : {}) },
          label: `číslo dokladu ${q(params.documentNumber)}${params.year !== undefined ? ` (rok ${params.year})` : ""}`,
          mode: "unique",
        }),
        mutation: UPDATE_RECEIVABLE,
        mutationKey: "updateReceivable",
        replacedBlocks: { input: "receivable", blocks: postedDocumentBlocks() },
      }),
    ),
  );

  defineTool(
    server,
    "delete_receivable",
    "Smaže pohledávku. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID dokladu ke smazání (zjistíš přes list_receivables)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_RECEIVABLE,
        entity: "Pohledávka",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_RECEIVABLE,
        mutationKey: "deleteReceivable",
        inputName: "receivable",
      }),
    ),
  );

  // =========================================================================
  // REGISTERED SALES (Evidence tržeb – EET), read only (#43)
  // =========================================================================

  defineTool(
    server,
    "list_registered_sales",
    "Vypíše registrované tržby (EET) s filtrováním dle typu a roku dokladu, data uskutečnění tržby, poslední změny (inkrementální čtení), stavu evidence, storna, provozovny, pokladního zařízení, čísla účtenky a DIČ. " +
      "Každý záznam nese odkaz na doklad (documentType + documentYear + documentId: prodejka, pokladní doklad, pohledávka, interní doklad), FIK (acknowledgementCode), částky a historii odesílání (stav komunikace, chyby, varování). " +
      "Jen čtení – nástroj nic nezapisuje. Podle ID dokladu API filtrovat neumí: zúž výpis typem a rokem dokladu, případně seřaď podle documentId.",
    {
      ...paginationFields,
      id: idSchema.optional().describe("ID záznamu registrované tržby"),
      documentType: z
        .enum(registeredSaleDocumentTypes)
        .optional()
        .describe("Typ dokladu tržby: SALE_SLIP = prodejka, CASH_VOUCHER = pokladní doklad, RECEIVABLE = pohledávka, INTERNAL_DOCUMENT = interní doklad"),
      documentYear: yearSchema.optional().describe("Účetní rok dokladu tržby"),
      dateFrom: dateOrDateTimeSchema()
        .optional()
        .describe("Datum uskutečnění tržby od (YYYY-MM-DD = od začátku dne českého času, nebo datum a čas ISO 8601 s časovou zónou)"),
      dateTo: dateOrDateTimeSchema()
        .optional()
        .describe("Datum uskutečnění tržby do (YYYY-MM-DD = do konce dne českého času, nebo datum a čas ISO 8601 s časovou zónou)"),
      statusDocument: z
        .enum(registeredSaleStatuses)
        .optional()
        .describe("Stav evidence: REGISTERED_SALE = evidovaná tržba, NOT_REGISTERED_SALE = neevidovaná, EXTERNAL_/INTERNAL_… = evidovaná / neevidovaná jinde"),
      cancel: z
        .enum(registeredSaleCancels)
        .optional()
        .describe("Storno: WITHOUT_CANCEL = bez storna, CANCELED_REGISTERED_SALE = stornovaná tržba, CANCELING_REGISTERED_SALE = stornující tržba"),
      version: z.enum(registeredSaleVersions).optional().describe("Verze evidence tržeb"),
      registeredSalePointId: z.number().int().positive().optional().describe("ID provozovny (místa evidence tržby)"),
      registratingUnitId: z.number().int().optional().describe("Označení provozovny (číslo přidělené finanční správou)"),
      cashRegisterId: z.string().optional().describe("Označení pokladního zařízení (přesná shoda)"),
      salesTransactionNumber: z.string().optional().describe("Pořadové číslo účtenky (přesná shoda)"),
      registeredIdentificationNumber: z.string().optional().describe("DIČ poplatníka (přesná shoda, např. CZ12345678)"),
      registeredNumberAuthTaxPayer: z.string().optional().describe("DIČ pověřujícího poplatníka (přesná shoda, např. CZ12345678)"),
      lastChangeFrom: dateOrDateTimeSchema()
        .optional()
        .describe("Poslední změna záznamu od (pro inkrementální čtení; YYYY-MM-DD = od začátku dne českého času, nebo datum a čas ISO 8601 s časovou zónou)"),
      lastChangeTo: dateOrDateTimeSchema()
        .optional()
        .describe("Poslední změna záznamu do (YYYY-MM-DD = do konce dne českého času, nebo datum a čas ISO 8601 s časovou zónou)"),
      sortBy: z
        .enum([
          "dateTimeTransactionOccured",
          "id",
          "lastChange",
          "documentYear",
          "documentType",
          "documentId",
          "salesTransactionNumber",
          "registratingUnitId",
          "cashRegisterId",
          "statusDocument",
          "cancel",
          "registeredIdentificationNumber",
          "registeredNumberAuthTaxPayer",
          "version",
        ])
        .default("dateTimeTransactionOccured")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("DESC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        id: eqFilter(params.id),
        documentType: eqFilter(params.documentType),
        documentYear: eqFilter(params.documentYear),
        dateTimeTransactionOccured: dateTimeRangeFilter(params.dateFrom, params.dateTo),
        statusDocument: eqFilter(params.statusDocument),
        cancel: eqFilter(params.cancel),
        version: eqFilter(params.version),
        registeredSalePoint:
          params.registeredSalePointId !== undefined
            ? { id: { eq: params.registeredSalePointId } }
            : undefined,
        registratingUnitId: eqFilter(params.registratingUnitId),
        cashRegisterId: eqFilter(params.cashRegisterId),
        salesTransactionNumber: eqFilter(params.salesTransactionNumber),
        registeredIdentificationNumber: eqFilter(params.registeredIdentificationNumber),
        registeredNumberAuthTaxPayer: eqFilter(params.registeredNumberAuthTaxPayer),
        lastChange: dateTimeRangeFilter(params.lastChangeFrom, params.lastChangeTo),
      });

      // `id` is the record key — the tie-breaker keeps skip/take paging stable (#37, #44).
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(
        LIST_REGISTERED_SALES,
        { skip, take, where, order },
      );

      return toolListResponse(
        result.registeredSales.items,
        result.registeredSales.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );
}
