import { z } from "zod";
import { DELETED_RECORDS_NOTE, includeDeletedField, withoutDeleted } from "../helpers/deleted-records.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import { toPaginationArgs } from "../helpers/pagination.js";
import {
  eqFilter,
  dateRangeFilter,
  buildWhere,
  buildOrder,
  DOCUMENT_TIE_BREAKERS,
} from "../helpers/filters.js";
import { toolListResponse, withErrorHandler } from "../helpers/response.js";
import {
  yearSchema,
  yearListFilterField,
  yearlyListHint,
  paginationFields,
  type CollectionResponse,
} from "../helpers/types.js";
import {
  LIST_JOURNAL_ACCS,
  LIST_JOURNAL_TRS,
  LIST_ACCOUNT_ASSIGNMENT_ACCS,
  LIST_ACCOUNT_ASSIGNMENT_TRS,
  LIST_ACCOUNT_MOVEMENTS,
  LIST_VAT_ACCOUNTING_ACCS,
  LIST_VAT_ACCOUNTING_TRS,
  LIST_NON_MONETARY_PAYMENTS,
} from "../graphql/queries/accounting.js";

interface SimpleListOptions {
  defaultSortBy: string;
  /** Sortable fields — must exist in the query's `…SortInput` (docs/schema.graphql). */
  sortableFields: [string, ...string[]];
  /**
   * Appended to the order (ASC) so that paging is deterministic (#37): the
   * record key and, for yearly codebooks, `year`.
   */
  tieBreakers: readonly string[];
  /**
   * Codebook kept per accounting year: adds the optional `year` filter
   * (`where.year.eq`) and the "all years without year" note (#29).
   */
  yearly?: boolean;
}

function registerSimpleListTool(
  server: McpServer,
  client: MoneyS3Client,
  toolName: string,
  description: string,
  query: string,
  responseKey: string,
  options: SimpleListOptions,
): void {
  defineTool(
    server,
    toolName,
    options.yearly ? `${description}.${yearlyListHint()}` : description,
    {
      ...paginationFields,
      ...(options.yearly ? { year: yearListFilterField } : {}),
      sortBy: z.enum(options.sortableFields).default(options.defaultSortBy).describe("Pole pro řazení"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params: Record<string, unknown> & {
      page: number;
      pageSize: number;
      sortBy: string;
      sortDirection: "ASC" | "DESC";
      year?: number;
    }) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, options.tieBreakers);
      const where = buildWhere({ year: eqFilter(params.year) });

      const result = await client.query<CollectionResponse>(query, {
        skip,
        take,
        where,
        order,
      });

      return toolListResponse(
        result[responseKey].items,
        result[responseKey].totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );
}

export function registerAccountingTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "list_journal_accs",
    "Vypíše účetní žurnál (podvojné účetnictví) s filtrování dle data, čísla dokladu a částky" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...paginationFields,
      dateFrom: z.string().optional().describe("Datum od (ISO formát, např. 2024-01-01)"),
      dateTo: z.string().optional().describe("Datum do (ISO formát, např. 2024-12-31)"),
      srcDocumentNumber: z.string().optional().describe("Číslo zdrojového dokladu"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: z.enum(["id", "date", "amount", "year"]).default("date").describe("Pole pro řazení"),
      sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        date: dateRangeFilter(params.dateFrom, params.dateTo),
        srcDocumentNumber: eqFilter(params.srcDocumentNumber),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_JOURNAL_ACCS, {
        skip, take, where, order,
      });

      const live = withoutDeleted(result.journalAccs.items, params.includeDeleted);
      return toolListResponse(live.items, result.journalAccs.totalCount, params.page, params.pageSize, live.extra);
    }),
  );

  defineTool(
    server,
    "list_journal_trs",
    "Vypíše peněžní žurnál (daňová evidence) s filtrování dle data, čísla dokladu a částky" + DELETED_RECORDS_NOTE,
    {
      ...includeDeletedField,
      ...paginationFields,
      dateFrom: z.string().optional().describe("Datum od (ISO formát, např. 2024-01-01)"),
      dateTo: z.string().optional().describe("Datum do (ISO formát, např. 2024-12-31)"),
      srcDocumentNumber: z.string().optional().describe("Číslo zdrojového dokladu"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: z.enum(["id", "date", "amount", "year"]).default("date").describe("Pole pro řazení"),
      sortDirection: z.enum(["ASC", "DESC"]).default("DESC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        date: dateRangeFilter(params.dateFrom, params.dateTo),
        srcDocumentNumber: eqFilter(params.srcDocumentNumber),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, DOCUMENT_TIE_BREAKERS);

      const result = await client.query<CollectionResponse>(LIST_JOURNAL_TRS, {
        skip, take, where, order,
      });

      const live = withoutDeleted(result.journalTrs.items, params.includeDeleted);
      return toolListResponse(live.items, result.journalTrs.totalCount, params.page, params.pageSize, live.extra);
    }),
  );

  const yearlyByShortCut: SimpleListOptions = { defaultSortBy: "shortCut", sortableFields: ["shortCut", "year", "description"], tieBreakers: ["shortCut", "year"], yearly: true };
  const yearlyVat: SimpleListOptions = { defaultSortBy: "shortCut", sortableFields: ["shortCut", "type", "year", "description"], tieBreakers: ["shortCut", "type", "year"], yearly: true };
  registerSimpleListTool(server, client, "list_account_assignments_acc", "Vypíše předkontace (podvojné účetnictví)", LIST_ACCOUNT_ASSIGNMENT_ACCS, "accountAssignmentAccs", yearlyByShortCut);
  registerSimpleListTool(server, client, "list_account_assignments_tr", "Vypíše předkontace (daňová evidence)", LIST_ACCOUNT_ASSIGNMENT_TRS, "accountAssignmentTrs", yearlyByShortCut);
  registerSimpleListTool(server, client, "list_account_movements", "Vypíše účetní pohyby (daňová evidence)", LIST_ACCOUNT_MOVEMENTS, "accountMovements", yearlyByShortCut);
  registerSimpleListTool(server, client, "list_vat_accounting_accs", "Vypíše účtování DPH (podvojné účetnictví)", LIST_VAT_ACCOUNTING_ACCS, "vatAccountingAccs", yearlyVat);
  registerSimpleListTool(server, client, "list_vat_accounting_trs", "Vypíše účtování DPH (daňová evidence)", LIST_VAT_ACCOUNTING_TRS, "vatAccountingTrs", yearlyVat);
  registerSimpleListTool(server, client, "list_non_monetary_payments", "Vypíše nepeněžní platidla (stravenky, poukázky apod.)", LIST_NON_MONETARY_PAYMENTS, "nonMonetaryPayments", { defaultSortBy: "code", sortableFields: ["code", "description", "type"], tieBreakers: ["code"] });
}
