import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import type { MoneyS3Client } from "../graphql/client.js";
import { toPaginationArgs } from "../helpers/pagination.js";
import { eqFilter, buildWhere, buildOrder } from "../helpers/filters.js";
import {
  toolListResponse,
  toolSuccess,
  withErrorHandler,
} from "../helpers/response.js";
import {
  compareDefinitionDefaults,
  fetchAllDefinitions,
  withCreateYear,
} from "../helpers/definition-xml-transfer.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import { executeGuardedUpdate, pinnedLookupClient, q } from "../helpers/update-guard.js";
import { LOOKUP_ACCOUNT_ASSIGNMENT_ACCS, LOOKUP_ACCOUNT_ASSIGNMENT_TRS, LOOKUP_ACCOUNT_CHARTS, LOOKUP_ACCOUNT_MOVEMENTS, LOOKUP_BANK_ACCOUNT_CASH_BOXES, LOOKUP_CENTRES, LOOKUP_OPERATIONS, LOOKUP_PARAMETERS, LOOKUP_VAT_ACCOUNTING_ACCS, LOOKUP_VAT_ACCOUNTING_TRS, LOOKUP_VAT_CLASSIFICATIONS } from "../graphql/queries/lookups.js";
import {
  idSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
  updateYearField,
  createYearField,
  createRecordYearField,
  deleteYearField,
  yearListFilterField,
  yearlyListHint,
  sortFields,
} from "../helpers/types.js";
import {
  LIST_CURRENCIES,
  LIST_CENTRES,
  LIST_OPERATIONS,
  LIST_NUMERICAL_SERIES,
  LIST_BANK_ACCOUNT_CASH_BOXES,
  LIST_VAT_CLASSIFICATIONS,
  LIST_ACCOUNT_CHARTS,
  LIST_COUNTRIES,
  LIST_CONSTANT_SYMBOLS,
  LIST_EXCHANGE_LISTS,
  LIST_PRICE_LEVELS,
  LIST_VAT_PURPOSES,
  LIST_ADDRESS_KEYS,
  LIST_SHIPPINGS,
  LIST_PARAMETERS,
  LIST_BANKS,
  LIST_COMBINED_NOMENCLATURES,
  LIST_MUNICIPALITY_POSTAL_CODES,
  LIST_XML_TRANSFER_DEFINITIONS,
} from "../graphql/queries/codebooks.js";
import {
  CREATE_OPERATION,
  UPDATE_OPERATION,
  DELETE_OPERATION,
  CREATE_VAT_CLASSIFICATION,
  UPDATE_VAT_CLASSIFICATION,
  DELETE_VAT_CLASSIFICATION,
  CREATE_VAT_ACCOUNTING_ACC,
  UPDATE_VAT_ACCOUNTING_ACC,
  DELETE_VAT_ACCOUNTING_ACC,
  CREATE_VAT_ACCOUNTING_TR,
  UPDATE_VAT_ACCOUNTING_TR,
  DELETE_VAT_ACCOUNTING_TR,
  CREATE_ACCOUNT_ASSIGNMENT_ACC,
  UPDATE_ACCOUNT_ASSIGNMENT_ACC,
  DELETE_ACCOUNT_ASSIGNMENT_ACC,
  CREATE_ACCOUNT_ASSIGNMENT_TR,
  UPDATE_ACCOUNT_ASSIGNMENT_TR,
  DELETE_ACCOUNT_ASSIGNMENT_TR,
  CREATE_ACCOUNT_CHART,
  UPDATE_ACCOUNT_CHART,
  DELETE_ACCOUNT_CHART,
  CREATE_ACCOUNT_MOVEMENT,
  UPDATE_ACCOUNT_MOVEMENT,
  DELETE_ACCOUNT_MOVEMENT,
  CREATE_CENTRE,
  UPDATE_CENTRE,
  DELETE_CENTRE,
  CREATE_BANK_ACCOUNT_CASH_BOX,
  UPDATE_BANK_ACCOUNT_CASH_BOX,
  DELETE_BANK_ACCOUNT_CASH_BOX,
  CREATE_PARAMETER,
  UPDATE_PARAMETER,
  DELETE_PARAMETER,
} from "../graphql/mutations/codebooks.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import { createKeyAdvice, createKeyNote, eqKey, executeKeyedCreate } from "../helpers/document-number-check.js";
import {
  CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_ACC,
  CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_TR,
  CREATE_KEY_CHECK_ACCOUNT_CHART,
  CREATE_KEY_CHECK_ACCOUNT_MOVEMENT,
  CREATE_KEY_CHECK_BANK_ACCOUNT_CASH_BOX,
  CREATE_KEY_CHECK_CENTRE,
  CREATE_KEY_CHECK_OPERATION,
  CREATE_KEY_CHECK_PARAMETER,
  CREATE_KEY_CHECK_VAT_ACCOUNTING_ACC,
  CREATE_KEY_CHECK_VAT_ACCOUNTING_TR,
  CREATE_KEY_CHECK_VAT_CLASSIFICATION,
} from "../graphql/queries/create-lookups.js";
import {
  LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_ACC,
  LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_TR,
  LOOKUP_DELETE_ACCOUNT_CHART,
  LOOKUP_DELETE_ACCOUNT_MOVEMENT,
  LOOKUP_DELETE_BANK_ACCOUNT_CASH_BOX,
  LOOKUP_DELETE_CENTRE,
  LOOKUP_DELETE_OPERATION,
  LOOKUP_DELETE_PARAMETER,
  LOOKUP_DELETE_VAT_ACCOUNTING_ACC,
  LOOKUP_DELETE_VAT_ACCOUNTING_TR,
  LOOKUP_DELETE_VAT_CLASSIFICATION,
} from "../graphql/queries/delete-lookups.js";

/** A codebook reference `{ field: value }`, or undefined without a value. */
function refOf(field: string, value: string | undefined): Record<string, string> | undefined {
  return value === undefined ? undefined : { [field]: value };
}

export function registerCodebookTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "list_currencies",
    "Vypíše číselník měn (ISO kódy, země, kurzy). Filtruj dle kódu měny.",
    {
      ...paginationFields,
      ...sortFields(["code", "country", "lastChange"], "code"),
      code: z.string().optional().describe("ISO kód měny (např. EUR, USD)"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["code"]);
      const where = buildWhere({ code: eqFilter(params.code) });
      const result = await client.query<CollectionResponse>(LIST_CURRENCIES, { skip, take, where, order });
      return toolListResponse(result.currencies.items, result.currencies.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_centres",
    `Vypíše číselník středisek. Filtruj dle zkratky a účetního roku.${yearlyListHint()}`,
    {
      ...paginationFields,
      ...sortFields(["shortCut", "name", "year", "lastChange"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka střediska"),
      year: yearListFilterField,
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut), year: eqFilter(params.year) });
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut", "year"]);
      const result = await client.query<CollectionResponse>(LIST_CENTRES, { skip, take, where, order });
      return toolListResponse(result.centres.items, result.centres.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_operations",
    `Vypíše číselník činností. Filtruj dle zkratky a účetního roku.${yearlyListHint()}`,
    {
      ...paginationFields,
      ...sortFields(["shortCut", "name", "year", "lastChange"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka činnosti"),
      year: yearListFilterField,
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut), year: eqFilter(params.year) });
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut", "year"]);
      const result = await client.query<CollectionResponse>(LIST_OPERATIONS, { skip, take, where, order });
      return toolListResponse(result.operations.items, result.operations.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_numerical_series",
    "Vypíše číselník číselných řad. Filtruj dle prefixu.",
    {
      ...paginationFields,
      ...sortFields(["prefix", "name", "number", "year"], "prefix"),
      prefix: z.string().optional().describe("Prefix číselné řady (např. FV, FP)"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["prefix", "year", "number", "name"]);
      const where = buildWhere({ prefix: eqFilter(params.prefix) });
      const result = await client.query<CollectionResponse>(LIST_NUMERICAL_SERIES, { skip, take, where, order });
      return toolListResponse(result.numericalSeries.items, result.numericalSeries.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_bank_account_cash_boxes",
    `Vypíše číselník bankovních účtů a pokladen. Filtruj dle zkratky a účetního roku.${yearlyListHint()}`,
    {
      ...paginationFields,
      ...sortFields(["shortCut", "description", "year", "lastChangeDate"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka bankovního účtu/pokladny"),
      year: yearListFilterField,
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut", "year"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut), year: eqFilter(params.year) });
      const result = await client.query<CollectionResponse>(LIST_BANK_ACCOUNT_CASH_BOXES, { skip, take, where, order });
      return toolListResponse(result.bankAccountCashBoxes.items, result.bankAccountCashBoxes.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_vat_classifications",
    "Vypíše číselník klasifikací DPH. Filtruj dle zkratky.",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "description", "type", "vatReturnRow", "lastChangeDate"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka členění DPH"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut) });
      const result = await client.query<CollectionResponse>(LIST_VAT_CLASSIFICATIONS, { skip, take, where, order });
      return toolListResponse(result.vatClassifications.items, result.vatClassifications.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_account_charts",
    `Vypíše účtový rozvrh (účtová osnova). Filtruj dle čísla účtu a účetního roku.${yearlyListHint("stejné číslo účtu")}`,
    {
      ...paginationFields,
      ...sortFields(["account", "name", "year", "lastChangeDate"], "account"),
      account: z.string().optional().describe("Číslo účtu (např. 211, 321)"),
      year: yearListFilterField,
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["account", "year"]);
      const where = buildWhere({ account: eqFilter(params.account), year: eqFilter(params.year) });
      const result = await client.query<CollectionResponse>(LIST_ACCOUNT_CHARTS, { skip, take, where, order });
      return toolListResponse(result.accountCharts.items, result.accountCharts.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_countries",
    "Vypíše číselník států (ISO kódy, EU členství, SEPA). Filtruj dle kódu.",
    {
      ...paginationFields,
      ...sortFields(["code", "codeVat", "name", "nameCzech"], "code"),
      code: z.string().optional().describe("ISO kód státu (např. CZ, SK, DE)"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["code"]);
      const where = buildWhere({ code: eqFilter(params.code) });
      const result = await client.query<CollectionResponse>(LIST_COUNTRIES, { skip, take, where, order });
      return toolListResponse(result.countries.items, result.countries.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_constant_symbols",
    "Vypíše číselník konstantních symbolů. Filtruj dle kódu.",
    {
      ...paginationFields,
      ...sortFields(["code", "description"], "code"),
      code: z.string().optional().describe("Kód konstantního symbolu"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["code"]);
      const where = buildWhere({ code: eqFilter(params.code) });
      const result = await client.query<CollectionResponse>(LIST_CONSTANT_SYMBOLS, { skip, take, where, order });
      return toolListResponse(result.constantSymbols.items, result.constantSymbols.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_exchange_lists",
    "Vypíše kurzovní lístky s kurzy měn",
    {
      ...paginationFields,
      ...sortFields(["date", "sequence"], "date", "DESC"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["date", "sequence"]);
      const result = await client.query<CollectionResponse>(LIST_EXCHANGE_LISTS, { skip, take, order });
      return toolListResponse(result.exchangeLists.items, result.exchangeLists.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_price_levels",
    "Vypíše číselník cenových hladin. Filtruj dle zkratky.",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "name", "lastChange"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka cenové hladiny"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut) });
      const result = await client.query<CollectionResponse>(LIST_PRICE_LEVELS, { skip, take, where, order });
      return toolListResponse(result.priceLevels.items, result.priceLevels.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_vat_purposes",
    "Jen pro slovenské (SK) agendy – na české (CZ) agendě číselník účelů DPH neexistuje a nástroj vrátí chybu. Vypíše číselník účelů DPH. Filtruj dle zkratky.",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "description"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka účelu DPH"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut) });
      const result = await client.query<CollectionResponse>(LIST_VAT_PURPOSES, { skip, take, where, order });
      return toolListResponse(result.vatPurposes.items, result.vatPurposes.totalCount, params.page, params.pageSize);
    }),
    { title: "Číselník účelů DPH (jen SK)" },
  );

  defineTool(
    server,
    "list_address_keys",
    "Vypíše číselník klíčů adresáře. Filtruj dle zkratky.",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "description", "isPreferred", "lastChange"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka klíče adresáře"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut) });
      const result = await client.query<CollectionResponse>(LIST_ADDRESS_KEYS, { skip, take, where, order });
      return toolListResponse(result.addressKeys.items, result.addressKeys.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_shippings",
    "Vypíše číselník dopravců. Filtruj dle zkratky.",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "name"], "shortCut"),
      shortCut: z.string().optional().describe("Zkratka dopravce"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const where = buildWhere({ shortCut: eqFilter(params.shortCut) });
      const result = await client.query<CollectionResponse>(LIST_SHIPPINGS, { skip, take, where, order });
      return toolListResponse(result.shippings.items, result.shippings.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_parameters",
    "Vypíše číselník parametrů (pro zásoby)",
    {
      ...paginationFields,
      ...sortFields(["name", "id", "userType"], "name"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);
      const result = await client.query<CollectionResponse>(LIST_PARAMETERS, { skip, take, order });
      return toolListResponse(result.parameters.items, result.parameters.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_banks",
    "Vypíše banky (číselník)",
    {
      ...paginationFields,
      ...sortFields(["code", "name", "shortCut", "swift", "countryCode"], "code"),
      code: z.string().optional().describe("Kód banky"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["code", "shortCut"]);
      const where = buildWhere({ code: eqFilter(params.code) });
      const result = await client.query<CollectionResponse>(LIST_BANKS, { skip, take, where, order });
      return toolListResponse(result.banks.items, result.banks.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_combined_nomenclatures",
    "Vypíše kombinovanou nomenklaturu (celní kódy)",
    {
      ...paginationFields,
      ...sortFields(["code", "name"], "code"),
      code: z.string().optional().describe("Kód kombinované nomenklatury"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["code"]);
      const where = buildWhere({ code: eqFilter(params.code) });
      const result = await client.query<CollectionResponse>(LIST_COMBINED_NOMENCLATURES, { skip, take, where, order });
      return toolListResponse(result.combinedNomenclatures.items, result.combinedNomenclatures.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_municipality_postal_codes",
    "Vypíše obce a PSČ",
    {
      ...paginationFields,
      ...sortFields(["postalCode", "municipality", "post"], "postalCode"),
      postalCode: z.string().optional().describe("PSČ pro filtrování"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["postalCode", "municipality", "post"]);
      const where = buildWhere({ postalCode: eqFilter(params.postalCode) });
      const result = await client.query<CollectionResponse>(LIST_MUNICIPALITY_POSTAL_CODES, { skip, take, where, order });
      return toolListResponse(result.municipalityPostalCodes.items, result.municipalityPostalCodes.totalCount, params.page, params.pageSize);
    }),
  );

  // ===========================================================================
  // CRUD tools — Operations (Činnosti)
  // ===========================================================================

  defineTool(
    server,
    "create_operation",
    "Vytvoří novou činnost v číselníku." + createKeyNote("činnost se stejnou zkratkou v cílovém účetním roce", "update_operation"),
    {
      shortCut: z.string().describe("Zkratka činnosti"),
      name: z.string().optional().describe("Název činnosti"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const operation = cleanInput({
        shortCut: params.shortCut,
        name: params.name,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_OPERATION, "shortCut", params.shortCut, `Činnost se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_operation", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_OPERATION, { operation }, "createOperation", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createOperation");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_operation",
    "Aktualizuje existující činnost v číselníku (identifikace dle zkratky)",
    {
      shortCut: z.string().describe("Zkratka činnosti (identifikátor)"),
      name: z.string().optional().describe("Nový název činnosti"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const operation = cleanInput({
            shortCut: params.shortCut,
            name: params.name,
            note: params.note,
          });

          return { operation };
        },
        lookup: () => ({ query: LOOKUP_OPERATIONS, root: "operations", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_CIN" },
        mutation: UPDATE_OPERATION,
        mutationKey: "updateOperation",
      }),
    ),
  );

  defineTool(
    server,
    "delete_operation",
    "Smaže činnost z číselníku. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID činnosti ke smazání (zjistíš přes list_operations)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_OPERATION,
        entity: "Činnost",
        key: { field: "id", value: params.id, label: "ID", filterable: false },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_OPERATION,
        mutationKey: "deleteOperation",
        inputName: "operation",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — VatClassification (Členění DPH)
  // ===========================================================================

  defineTool(
    server,
    "create_vat_classification",
    "Vytvoří nové členění DPH v číselníku." + createKeyNote("členění DPH se stejnou zkratkou a platností od", "update_vat_classification"),
    {
      shortCut: z.string().describe("Zkratka členění DPH"),
      dateFrom: z.string().describe("Datum platnosti od (ISO formát)"),
      description: z.string().optional().describe("Popis členění DPH"),
      type: z.enum(["RECEIVED", "ISSUED"]).optional().describe("Typ členění DPH: RECEIVED (přijaté plnění), ISSUED (uskutečněné plnění)"),
      note: z.string().optional().describe("Poznámka"),
    },
    withErrorHandler(async (params) => {
      const vatClassification = cleanInput({
        shortCut: params.shortCut,
        dateFrom: params.dateFrom,
        description: params.description,
        type: params.type,
        note: params.note,
      });

      // Key = shortCut + dateFrom (as update_vat_classification); dateFrom is matched client-side.
      const day = params.dateFrom.slice(0, 10);
      return executeKeyedCreate(
        client,
        [{
          ...eqKey(
            CREATE_KEY_CHECK_VAT_CLASSIFICATION,
            "shortCut",
            params.shortCut,
            `Členění DPH se zkratkou ${q(params.shortCut)} platné od ${day}`,
            createKeyAdvice("update_vat_classification", "jinou zkratku nebo datum platnosti"),
          ),
          match: (item) => String(item.dateFrom ?? "").slice(0, 10) === day,
        }],
        { kind: "notYearly" },
        () => executeMutationWithCheck(client, CREATE_VAT_CLASSIFICATION, { vatClassification }, "createVatClassification"),
      );
    }),
  );

  defineTool(
    server,
    "update_vat_classification",
    "Aktualizuje existující členění DPH",
    {
      shortCut: z.string().describe("Zkratka členění DPH (identifikátor)"),
      dateFrom: z.string().describe("Datum platnosti od (ISO formát) — spolu se zkratkou identifikuje záznam"),
      description: z.string().optional().describe("Popis členění DPH"),
      type: z.enum(["RECEIVED", "ISSUED"]).optional().describe("Typ členění DPH: RECEIVED (přijaté plnění), ISSUED (uskutečněné plnění)"),
      note: z.string().optional().describe("Poznámka"),
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "dateFrom"],
        buildVariables: (params) => {
          const vatClassification = cleanInput({
            shortCut: params.shortCut,
            dateFrom: params.dateFrom,
            description: params.description,
            type: params.type,
            note: params.note,
          });

          return { vatClassification };
        },
        lookup: () => ({
          query: LOOKUP_VAT_CLASSIFICATIONS,
          root: "vatClassifications",
          where: { shortCut: { eq: params.shortCut } },
          label: `zkratka ${q(params.shortCut)} platná od ${params.dateFrom}`,
          mode: "unique",
          match: (item) => String(item.dateFrom ?? "").slice(0, 10) === params.dateFrom.slice(0, 10),
        }),
        mutation: UPDATE_VAT_CLASSIFICATION,
        mutationKey: "updateVatClassification",
      }),
    ),
  );

  defineTool(
    server,
    "delete_vat_classification",
    "Smaže členění DPH z číselníku. Záznam se před smazáním načte a ověří; když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      shortCut: z.string().min(1).describe("Zkratka členění DPH ke smazání"),
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum ve formátu YYYY-MM-DD").describe("Datum platnosti od (YYYY-MM-DD)"),
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_VAT_CLASSIFICATION,
        entity: "Členění DPH",
        key: { field: "shortCut", value: params.shortCut, label: "zkratka", filterable: true },
        extraKeys: [{ field: "dateFrom", value: params.dateFrom, label: "platnost od", match: (actual) => String(actual ?? "").slice(0, 10) === params.dateFrom.slice(0, 10), fromRecord: (actual) => String(actual).slice(0, 10) }],
        yearScoped: false,
        mutation: DELETE_VAT_CLASSIFICATION,
        mutationKey: "deleteVatClassification",
        inputName: "vatClassification",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — VatAccountingAcc (Účtování DPH — podvojné)
  // ===========================================================================

  defineTool(
    server,
    "create_vat_accounting_acc",
    "Vytvoří nové účtování DPH (podvojné účetnictví)." + createKeyNote("účtování DPH se stejnou zkratkou v cílovém účetním roce", "update_vat_accounting_acc"),
    {
      shortCut: z.string().describe("Zkratka účtování DPH"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ účtování DPH: INCOMES (příjmy), EXPENSES (výdaje)"),
      description: z.string().optional().describe("Popis"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const vatAccountingAcc = cleanInput({
        shortCut: params.shortCut,
        type: params.type,
        description: params.description,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_VAT_ACCOUNTING_ACC, "shortCut", params.shortCut, `Účtování DPH se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_vat_accounting_acc", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_VAT_ACCOUNTING_ACC, { vatAccountingAcc }, "createVatAccountingAcc", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createVatAccountingAcc");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_vat_accounting_acc",
    "Aktualizuje účtování DPH (podvojné účetnictví)",
    {
      shortCut: z.string().describe("Zkratka účtování DPH (identifikátor)"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ účtování DPH: INCOMES (příjmy), EXPENSES (výdaje)"),
      description: z.string().optional().describe("Popis"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const vatAccountingAcc = cleanInput({
            shortCut: params.shortCut,
            type: params.type,
            description: params.description,
            note: params.note,
          });

          return { vatAccountingAcc };
        },
        lookup: () => ({ query: LOOKUP_VAT_ACCOUNTING_ACCS, root: "vatAccountingAccs", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_ZAUCDPH" },
        mutation: UPDATE_VAT_ACCOUNTING_ACC,
        mutationKey: "updateVatAccountingAcc",
      }),
    ),
  );

  defineTool(
    server,
    "delete_vat_accounting_acc",
    "Smaže účtování DPH (podvojné účetnictví). Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID účtování DPH ke smazání (zjistíš přes list_vat_accounting_accs)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_VAT_ACCOUNTING_ACC,
        entity: "Účtování DPH",
        key: { field: "id", value: params.id, label: "ID", filterable: false },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_VAT_ACCOUNTING_ACC,
        mutationKey: "deleteVatAccountingAcc",
        inputName: "vatAccountingAcc",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — VatAccountingTr (Účtování DPH — daňová evidence)
  // ===========================================================================

  defineTool(
    server,
    "create_vat_accounting_tr",
    "Vytvoří nové účtování DPH (daňová evidence)." + createKeyNote("účtování DPH se stejnou zkratkou v cílovém účetním roce", "update_vat_accounting_tr"),
    {
      shortCut: z.string().describe("Zkratka účtování DPH"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ účtování DPH: INCOMES (příjmy), EXPENSES (výdaje)"),
      description: z.string().optional().describe("Popis"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const vatAccountingTr = cleanInput({
        shortCut: params.shortCut,
        type: params.type,
        description: params.description,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_VAT_ACCOUNTING_TR, "shortCut", params.shortCut, `Účtování DPH se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_vat_accounting_tr", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_VAT_ACCOUNTING_TR, { vatAccountingTr }, "createVatAccountingTr", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createVatAccountingTr");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_vat_accounting_tr",
    "Aktualizuje účtování DPH (daňová evidence)",
    {
      shortCut: z.string().describe("Zkratka účtování DPH (identifikátor)"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ účtování DPH: INCOMES (příjmy), EXPENSES (výdaje)"),
      description: z.string().optional().describe("Popis"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const vatAccountingTr = cleanInput({
            shortCut: params.shortCut,
            type: params.type,
            description: params.description,
            note: params.note,
          });

          return { vatAccountingTr };
        },
        lookup: () => ({ query: LOOKUP_VAT_ACCOUNTING_TRS, root: "vatAccountingTrs", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_ZAUCDPH" },
        mutation: UPDATE_VAT_ACCOUNTING_TR,
        mutationKey: "updateVatAccountingTr",
      }),
    ),
  );

  defineTool(
    server,
    "delete_vat_accounting_tr",
    "Smaže účtování DPH (daňová evidence). Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID účtování DPH ke smazání (zjistíš přes list_vat_accounting_trs)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_VAT_ACCOUNTING_TR,
        entity: "Účtování DPH",
        key: { field: "id", value: params.id, label: "ID", filterable: false },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_VAT_ACCOUNTING_TR,
        mutationKey: "deleteVatAccountingTr",
        inputName: "vatAccountingTr",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — AccountAssignmentAcc (Předkontace — podvojné)
  // ===========================================================================

  defineTool(
    server,
    "create_account_assignment_acc",
    "Vytvoří novou předkontaci (podvojné účetnictví)." + createKeyNote("předkontace se stejnou zkratkou v cílovém účetním roce", "update_account_assignment_acc"),
    {
      shortCut: z.string().describe("Zkratka předkontace"),
      type: z.enum(["UNDEFINED", "INVOICES_ISSUED", "INVOICES_RECEIVED", "CASH_VOUCHER_RECEIVED", "CASH_VOUCHER_ISSUED", "BANK_STATEMENT_RECEIVED", "BANK_STATEMENT_ISSUED", "LIABILITY", "RECEIVABLE", "INTERNAL_DOCUMENT"]).optional().describe("Typ předkontace (agenda dokladů)"),
      description: z.string().optional().describe("Popis"),
      accountDebits: z.string().optional().describe("Účet MD (číslo účtu z list_account_charts, např. 311000)"),
      accountCredits: z.string().optional().describe("Účet Dal (číslo účtu z list_account_charts, např. 604000)"),
      vatAccountingShortCut: z.string().optional().describe("Zkratka zaúčtování DPH (list_vat_accounting_accs)"),
      vatClassificationShortCut: z.string().optional().describe("Zkratka členění DPH (list_vat_classifications)"),
      note: z.string().optional().describe("Poznámka"),
      year: createRecordYearField,
    },
    withErrorHandler(async (params) => {
      const accountAssignmentAcc = cleanInput({
        shortCut: params.shortCut,
        type: params.type,
        description: params.description,
        accountDebits: refOf("account", params.accountDebits),
        accountCredits: refOf("account", params.accountCredits),
        vatAccounting: refOf("shortCut", params.vatAccountingShortCut),
        vatClassification: refOf("shortCut", params.vatClassificationShortCut),
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_ACC, "shortCut", params.shortCut, `Předkontace se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_account_assignment_acc", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        // Written into the year that was checked (#69).
        (year) => executeMutationWithCheck(client, CREATE_ACCOUNT_ASSIGNMENT_ACC, { accountAssignmentAcc: { ...accountAssignmentAcc, year } }, "createAccountAssignmentAcc"),
      );
    }),
  );

  defineTool(
    server,
    "update_account_assignment_acc",
    "Aktualizuje předkontaci (podvojné účetnictví)",
    {
      shortCut: z.string().describe("Zkratka předkontace (identifikátor)"),
      type: z.enum(["UNDEFINED", "INVOICES_ISSUED", "INVOICES_RECEIVED", "CASH_VOUCHER_RECEIVED", "CASH_VOUCHER_ISSUED", "BANK_STATEMENT_RECEIVED", "BANK_STATEMENT_ISSUED", "LIABILITY", "RECEIVABLE", "INTERNAL_DOCUMENT"]).optional().describe("Typ předkontace (agenda dokladů)"),
      description: z.string().optional().describe("Popis"),
      accountDebits: z.string().optional().describe("Účet MD (číslo účtu z list_account_charts, např. 311000)"),
      accountCredits: z.string().optional().describe("Účet Dal (číslo účtu z list_account_charts, např. 604000)"),
      vatAccountingShortCut: z.string().optional().describe("Zkratka zaúčtování DPH (list_vat_accounting_accs)"),
      vatClassificationShortCut: z.string().optional().describe("Zkratka členění DPH (list_vat_classifications)"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const accountAssignmentAcc = cleanInput({
            shortCut: params.shortCut,
            type: params.type,
            description: params.description,
            accountDebits: refOf("account", params.accountDebits),
            accountCredits: refOf("account", params.accountCredits),
            vatAccounting: refOf("shortCut", params.vatAccountingShortCut),
            vatClassification: refOf("shortCut", params.vatClassificationShortCut),
            note: params.note,
          });

          return { accountAssignmentAcc };
        },
        lookup: () => ({ query: LOOKUP_ACCOUNT_ASSIGNMENT_ACCS, root: "accountAssignmentAccs", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_PREDK" },
        mutation: UPDATE_ACCOUNT_ASSIGNMENT_ACC,
        mutationKey: "updateAccountAssignmentAcc",
      }),
    ),
  );

  defineTool(
    server,
    "delete_account_assignment_acc",
    "Smaže předkontaci (podvojné účetnictví). Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      shortCut: z.string().min(1).describe("Zkratka předkontace ke smazání"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_ACC,
        entity: "Předkontace",
        key: { field: "shortCut", value: params.shortCut, label: "zkratka", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ACCOUNT_ASSIGNMENT_ACC,
        mutationKey: "deleteAccountAssignmentAcc",
        inputName: "accountAssignmentAcc",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — AccountAssignmentTr (Předkontace — daňová evidence)
  // ===========================================================================

  defineTool(
    server,
    "create_account_assignment_tr",
    "Vytvoří novou předkontaci (daňová evidence)." + createKeyNote("předkontace se stejnou zkratkou v cílovém účetním roce", "update_account_assignment_tr"),
    {
      shortCut: z.string().describe("Zkratka předkontace"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ předkontace: INCOMES (příjmy), EXPENSES (výdaje)"),
      accountMovementShortCut: z.string().optional().describe("Zkratka účetního pohybu (list_account_movements)"),
      vatAccountingShortCut: z.string().optional().describe("Zkratka zaúčtování DPH (list_vat_accounting_trs)"),
      vatClassificationShortCut: z.string().optional().describe("Zkratka členění DPH (list_vat_classifications)"),
      note: z.string().optional().describe("Poznámka"),
      year: createRecordYearField,
    },
    withErrorHandler(async (params) => {
      const accountAssignmentTr = cleanInput({
        shortCut: params.shortCut,
        description: params.description,
        type: params.type,
        accountMovement: refOf("shortCut", params.accountMovementShortCut),
        vatAccountingTr: refOf("shortCut", params.vatAccountingShortCut),
        vatClassification: refOf("shortCut", params.vatClassificationShortCut),
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_TR, "shortCut", params.shortCut, `Předkontace se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_account_assignment_tr", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        // Written into the year that was checked (#69).
        (year) => executeMutationWithCheck(client, CREATE_ACCOUNT_ASSIGNMENT_TR, { accountAssignmentTr: { ...accountAssignmentTr, year } }, "createAccountAssignmentTr"),
      );
    }),
  );

  defineTool(
    server,
    "update_account_assignment_tr",
    "Aktualizuje předkontaci (daňová evidence)",
    {
      shortCut: z.string().describe("Zkratka předkontace (identifikátor)"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ předkontace: INCOMES (příjmy), EXPENSES (výdaje)"),
      accountMovementShortCut: z.string().optional().describe("Zkratka účetního pohybu (list_account_movements)"),
      vatAccountingShortCut: z.string().optional().describe("Zkratka zaúčtování DPH (list_vat_accounting_trs)"),
      vatClassificationShortCut: z.string().optional().describe("Zkratka členění DPH (list_vat_classifications)"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const accountAssignmentTr = cleanInput({
            shortCut: params.shortCut,
            description: params.description,
            type: params.type,
            accountMovement: refOf("shortCut", params.accountMovementShortCut),
            vatAccountingTr: refOf("shortCut", params.vatAccountingShortCut),
            vatClassification: refOf("shortCut", params.vatClassificationShortCut),
            note: params.note,
          });

          return { accountAssignmentTr };
        },
        lookup: () => ({ query: LOOKUP_ACCOUNT_ASSIGNMENT_TRS, root: "accountAssignmentTrs", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_PREDK" },
        mutation: UPDATE_ACCOUNT_ASSIGNMENT_TR,
        mutationKey: "updateAccountAssignmentTr",
      }),
    ),
  );

  defineTool(
    server,
    "delete_account_assignment_tr",
    "Smaže předkontaci (daňová evidence). Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      shortCut: z.string().min(1).describe("Zkratka předkontace ke smazání"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_TR,
        entity: "Předkontace",
        key: { field: "shortCut", value: params.shortCut, label: "zkratka", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ACCOUNT_ASSIGNMENT_TR,
        mutationKey: "deleteAccountAssignmentTr",
        inputName: "accountAssignmentTr",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — AccountChart (Účtový rozvrh)
  // ===========================================================================

  defineTool(
    server,
    "create_account_chart",
    "Vytvoří nový účet v účtovém rozvrhu." + createKeyNote("účet se stejným číslem v cílovém účetním roce", "update_account_chart"),
    {
      account: z.string().describe("Číslo účtu (např. 211, 321)"),
      name: z.string().optional().describe("Název účtu"),
      type: z.enum(["BALANCE_SHEET", "PROFIT_LOSS", "FINAL", "OFF_BALANCE_SHEET"]).describe("Druh účtu (Money ho vyžaduje, bez něj import skončí chybou [-37612] Není zadaný druh účtu): BALANCE_SHEET (rozvahový), PROFIT_LOSS (výsledkový), FINAL (závěrkový), OFF_BALANCE_SHEET (podrozvahový)"),
      subtype1: z.enum(["UNDEFINED", "ACTIVE", "PASSIVE", "EXPENSE", "REVENUE"]).optional().describe(
        "Typ účtu: ACTIVE (aktivní) / PASSIVE (pasivní) u rozvahových, EXPENSE (nákladový) / REVENUE (výnosový) u " +
          "výsledkových. Money ho u nich vyžaduje — bez něj import skončí [-37613] Není zadaný správný typ účtu.",
      ),
      subtype2: z.enum(["TRACK_BALANCE", "NOT_TRACK_BALANCE", "AFFECTS_TAX", "NOT_AFFECTS_TAX", "ACCOUNT_DEBITS", "ACCOUNT_CREDITS"]).optional().describe(
        "Podtyp účtu: TRACK_BALANCE / NOT_TRACK_BALANCE (saldokontní / nesaldokontní, rozvahové), AFFECTS_TAX / " +
          "NOT_AFFECTS_TAX (daňový / nedaňový, výsledkové), ACCOUNT_DEBITS / ACCOUNT_CREDITS",
      ),
      note: z.string().optional().describe("Poznámka"),
      year: createRecordYearField,
    },
    withErrorHandler(async (params) => {
      const accountChart = cleanInput({
        account: params.account,
        name: params.name,
        type: params.type,
        subtype1: params.subtype1,
        subtype2: params.subtype2,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_ACCOUNT_CHART, "account", params.account, `Účet s číslem ${q(params.account)}`, createKeyAdvice("update_account_chart", "jiné číslo účtu"))],
        { kind: "agendaYear", year: params.year },
        // Written into the year that was checked (#69).
        (year) => executeMutationWithCheck(client, CREATE_ACCOUNT_CHART, { accountChart: { ...accountChart, year } }, "createAccountChart"),
      );
    }),
  );

  defineTool(
    server,
    "update_account_chart",
    "Aktualizuje účet v účtovém rozvrhu",
    {
      account: z.string().describe("Číslo účtu (identifikátor)"),
      name: z.string().optional().describe("Název účtu"),
      type: z.enum(["BALANCE_SHEET", "PROFIT_LOSS", "FINAL", "OFF_BALANCE_SHEET"]).optional().describe("Typ účtu: BALANCE_SHEET (rozvahový), PROFIT_LOSS (výsledkový), FINAL (závěrkový), OFF_BALANCE_SHEET (podrozvahový)"),
      subtype1: z.enum(["UNDEFINED", "ACTIVE", "PASSIVE", "EXPENSE", "REVENUE"]).optional().describe(
        "Typ účtu: ACTIVE (aktivní) / PASSIVE (pasivní) u rozvahových, EXPENSE (nákladový) / REVENUE (výnosový) u " +
          "výsledkových. Money ho u nich vyžaduje — bez něj import skončí [-37613] Není zadaný správný typ účtu.",
      ),
      subtype2: z.enum(["TRACK_BALANCE", "NOT_TRACK_BALANCE", "AFFECTS_TAX", "NOT_AFFECTS_TAX", "ACCOUNT_DEBITS", "ACCOUNT_CREDITS"]).optional().describe(
        "Podtyp účtu: TRACK_BALANCE / NOT_TRACK_BALANCE (saldokontní / nesaldokontní, rozvahové), AFFECTS_TAX / " +
          "NOT_AFFECTS_TAX (daňový / nedaňový, výsledkové), ACCOUNT_DEBITS / ACCOUNT_CREDITS",
      ),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["account", "year"],
        buildVariables: (params) => {
          const accountChart = cleanInput({
            account: params.account,
            name: params.name,
            type: params.type,
            subtype1: params.subtype1,
            subtype2: params.subtype2,
            note: params.note,
          });

          return { accountChart };
        },
        lookup: () => ({ query: LOOKUP_ACCOUNT_CHARTS, root: "accountCharts", where: { account: { eq: params.account } }, label: `účet ${q(params.account)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_UCOSN+POH" },
        mutation: UPDATE_ACCOUNT_CHART,
        mutationKey: "updateAccountChart",
        // Money needs the kind / type / subtype in every import of an account (#78, verified).
        resendStored: ["type", "subtype1", "subtype2"],
      }),
    ),
  );

  defineTool(
    server,
    "delete_account_chart",
    "Smaže účet z účtového rozvrhu. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      account: z.string().min(1).describe("Číslo účtu ke smazání"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ACCOUNT_CHART,
        entity: "Účet",
        key: { field: "account", value: params.account, label: "číslo účtu", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ACCOUNT_CHART,
        mutationKey: "deleteAccountChart",
        inputName: "accountChart",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — AccountMovement (Účetní pohyb)
  // ===========================================================================

  defineTool(
    server,
    "create_account_movement",
    "Vytvoří nový účetní pohyb v číselníku." + createKeyNote("účetní pohyb se stejnou zkratkou v cílovém účetním roce", "update_account_movement"),
    {
      shortCut: z.string().describe("Zkratka účetního pohybu"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ pohybu: INCOMES (příjmy), EXPENSES (výdaje)"),
      column: z.enum(["INCOME_GOODS", "INCOME_SERVICES", "INCOME_OTHER_TAX", "INCOME_DEDUCTION", "INCOME_GRANT", "INCOME_DEPOSIT", "INCOME_OTHER_NOT_TAX", "TRANSFER_FROM", "INCOME_VAT", "EXPENSE_MATERIAL", "EXPENSE_GOODS", "EXPENSE_MINOR_ASSETS", "EXPENSE_WAGES", "EXPENSE_WAGES_TAX", "EXPENSE_SOCIAL", "EXPENSE_HEALTH", "EXPENSE_OVERHEAD", "EXPENSE_CAPITAL_ASSETS", "EXPENSE_FUND", "EXPENSE_TAX", "EXPENSE_PRIVATE", "EXPENSE_GIFT", "EXPENSE_OTHER_NOT_TAX", "TRANSFER_TO", "EXPENSE_VAT", "EXPENSE_INSURENCE_NOT_TAX"]).optional().describe("Sloupec peněžního deníku"),
      note: z.string().optional().describe("Poznámka"),
      year: createRecordYearField,
    },
    withErrorHandler(async (params) => {
      const accountMovement = cleanInput({
        shortCut: params.shortCut,
        description: params.description,
        type: params.type,
        column: params.column,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_ACCOUNT_MOVEMENT, "shortCut", params.shortCut, `Účetní pohyb se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_account_movement", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        // Written into the year that was checked (#69).
        (year) => executeMutationWithCheck(client, CREATE_ACCOUNT_MOVEMENT, { accountMovement: { ...accountMovement, year } }, "createAccountMovement"),
      );
    }),
  );

  defineTool(
    server,
    "update_account_movement",
    "Aktualizuje účetní pohyb v číselníku",
    {
      shortCut: z.string().describe("Zkratka účetního pohybu (identifikátor)"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["INCOMES", "EXPENSES"]).optional().describe("Typ pohybu: INCOMES (příjmy), EXPENSES (výdaje)"),
      column: z.enum(["INCOME_GOODS", "INCOME_SERVICES", "INCOME_OTHER_TAX", "INCOME_DEDUCTION", "INCOME_GRANT", "INCOME_DEPOSIT", "INCOME_OTHER_NOT_TAX", "TRANSFER_FROM", "INCOME_VAT", "EXPENSE_MATERIAL", "EXPENSE_GOODS", "EXPENSE_MINOR_ASSETS", "EXPENSE_WAGES", "EXPENSE_WAGES_TAX", "EXPENSE_SOCIAL", "EXPENSE_HEALTH", "EXPENSE_OVERHEAD", "EXPENSE_CAPITAL_ASSETS", "EXPENSE_FUND", "EXPENSE_TAX", "EXPENSE_PRIVATE", "EXPENSE_GIFT", "EXPENSE_OTHER_NOT_TAX", "TRANSFER_TO", "EXPENSE_VAT", "EXPENSE_INSURENCE_NOT_TAX"]).optional().describe("Sloupec peněžního deníku"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const accountMovement = cleanInput({
            shortCut: params.shortCut,
            description: params.description,
            type: params.type,
            column: params.column,
            note: params.note,
          });

          return { accountMovement };
        },
        lookup: () => ({ query: LOOKUP_ACCOUNT_MOVEMENTS, root: "accountMovements", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_UCOSN+POH" },
        mutation: UPDATE_ACCOUNT_MOVEMENT,
        mutationKey: "updateAccountMovement",
      }),
    ),
  );

  defineTool(
    server,
    "delete_account_movement",
    "Smaže účetní pohyb z číselníku. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      shortCut: z.string().min(1).describe("Zkratka účetního pohybu ke smazání"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_ACCOUNT_MOVEMENT,
        entity: "Účetní pohyb",
        key: { field: "shortCut", value: params.shortCut, label: "zkratka", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_ACCOUNT_MOVEMENT,
        mutationKey: "deleteAccountMovement",
        inputName: "accountMovement",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — Centre (Středisko)
  // ===========================================================================

  defineTool(
    server,
    "create_centre",
    "Vytvoří nové středisko v číselníku." + createKeyNote("středisko se stejnou zkratkou v cílovém účetním roce", "update_centre"),
    {
      shortCut: z.string().describe("Zkratka střediska"),
      name: z.string().optional().describe("Název střediska"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const centre = cleanInput({
        shortCut: params.shortCut,
        name: params.name,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_CENTRE, "shortCut", params.shortCut, `Středisko se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_centre", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_CENTRE, { centre }, "createCentre", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createCentre");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_centre",
    "Aktualizuje existující středisko v číselníku (identifikace dle zkratky)",
    {
      shortCut: z.string().describe("Zkratka střediska (identifikátor)"),
      name: z.string().optional().describe("Nový název střediska"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const centre = cleanInput({
            shortCut: params.shortCut,
            name: params.name,
            note: params.note,
          });

          return { centre };
        },
        lookup: () => ({ query: LOOKUP_CENTRES, root: "centres", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_STR" },
        mutation: UPDATE_CENTRE,
        mutationKey: "updateCentre",
      }),
    ),
  );

  defineTool(
    server,
    "delete_centre",
    "Smaže středisko z číselníku. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID střediska ke smazání (zjistíš přes list_centres)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_CENTRE,
        entity: "Středisko",
        key: { field: "id", value: params.id, label: "ID", filterable: false },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_CENTRE,
        mutationKey: "deleteCentre",
        inputName: "centre",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — BankAccountCashBox (Bankovní účet / Pokladna)
  // ===========================================================================

  defineTool(
    server,
    "create_bank_account_cash_box",
    "Vytvoří nový bankovní účet nebo pokladnu v číselníku." + createKeyNote("bankovní účet / pokladna se stejnou zkratkou v cílovém účetním roce", "update_bank_account_cash_box"),
    {
      shortCut: z.string().describe("Zkratka bankovního účtu/pokladny"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["BANK_ACCOUNT", "CASH_BOX"]).optional().describe("Typ: BANK_ACCOUNT (bankovní účet), CASH_BOX (pokladna)"),
      accountNumber: z.string().optional().describe("Číslo účtu"),
      bankCode: z.string().optional().describe("Kód banky"),
      note: z.string().optional().describe("Poznámka"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const bankAccountCashBox = cleanInput({
        shortCut: params.shortCut,
        description: params.description,
        type: params.type,
        accountNumber: params.accountNumber,
        bankCode: params.bankCode,
        note: params.note,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_BANK_ACCOUNT_CASH_BOX, "shortCut", params.shortCut, `Bankovní účet / pokladna se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_bank_account_cash_box", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_BANK_ACCOUNT_CASH_BOX, { bankAccountCashBox }, "createBankAccountCashBox", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createBankAccountCashBox");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_bank_account_cash_box",
    "Aktualizuje bankovní účet nebo pokladnu",
    {
      shortCut: z.string().describe("Zkratka bankovního účtu/pokladny (identifikátor)"),
      description: z.string().optional().describe("Popis"),
      type: z.enum(["BANK_ACCOUNT", "CASH_BOX"]).optional().describe("Typ: BANK_ACCOUNT (bankovní účet), CASH_BOX (pokladna)"),
      accountNumber: z.string().optional().describe("Číslo účtu"),
      bankCode: z.string().optional().describe("Kód banky"),
      note: z.string().optional().describe("Poznámka"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const bankAccountCashBox = cleanInput({
            shortCut: params.shortCut,
            description: params.description,
            type: params.type,
            accountNumber: params.accountNumber,
            bankCode: params.bankCode,
            note: params.note,
          });

          return { bankAccountCashBox };
        },
        lookup: () => ({ query: LOOKUP_BANK_ACCOUNT_CASH_BOXES, root: "bankAccountCashBoxes", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_BU+POKL" },
        mutation: UPDATE_BANK_ACCOUNT_CASH_BOX,
        mutationKey: "updateBankAccountCashBox",
      }),
    ),
  );

  defineTool(
    server,
    "delete_bank_account_cash_box",
    "Smaže bankovní účet nebo pokladnu z číselníku. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      shortCut: z.string().min(1).describe("Zkratka bankovního účtu/pokladny ke smazání"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_BANK_ACCOUNT_CASH_BOX,
        entity: "Bankovní účet / pokladna",
        key: { field: "shortCut", value: params.shortCut, label: "zkratka", filterable: true },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_BANK_ACCOUNT_CASH_BOX,
        mutationKey: "deleteBankAccountCashBox",
        inputName: "bankAccountCashBox",
      }),
    ),
  );

  // ===========================================================================
  // CRUD tools — Parameter (Parametr)
  // ===========================================================================

  defineTool(
    server,
    "create_parameter",
    "Vytvoří nový parametr v číselníku (pro zásoby)." + createKeyNote("parametr se stejným názvem", "update_parameter"),
    {
      name: z.string().describe("Název parametru"),
      type: z.enum(["NUMERICAL", "ENUMERATIVE", "TEXTUAL"]).optional().describe("Typ parametru: NUMERICAL (číselný), ENUMERATIVE (výčtový), TEXTUAL (textový)"),
      measureUnit: z.string().optional().describe("Měrná jednotka"),
    },
    withErrorHandler(async (params) => {
      const parameter = cleanInput({
        name: params.name,
        type: params.type,
        measureUnit: params.measureUnit,
      });

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_PARAMETER, "name", params.name, `Parametr s názvem ${q(params.name)}`, createKeyAdvice("update_parameter", "jiný název"))],
        { kind: "notYearly" },
        () => executeMutationWithCheck(client, CREATE_PARAMETER, { parameter }, "createParameter"),
      );
    }),
  );

  defineTool(
    server,
    "update_parameter",
    "Aktualizuje parametr v číselníku",
    {
      name: z.string().describe("Název parametru (identifikátor)"),
      type: z.enum(["NUMERICAL", "ENUMERATIVE", "TEXTUAL"]).optional().describe("Typ parametru: NUMERICAL (číselný), ENUMERATIVE (výčtový), TEXTUAL (textový)"),
      measureUnit: z.string().optional().describe("Měrná jednotka"),
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["name"],
        buildVariables: (params) => {
          const parameter = cleanInput({
            name: params.name,
            type: params.type,
            measureUnit: params.measureUnit,
          });

          return { parameter };
        },
        lookup: () => ({ query: LOOKUP_PARAMETERS, root: "parameters", where: { name: { eq: params.name } }, label: `název ${q(params.name)}`, mode: "unique" }),
        mutation: UPDATE_PARAMETER,
        mutationKey: "updateParameter",
      }),
    ),
  );

  defineTool(
    server,
    "delete_parameter",
    "Smaže parametr z číselníku. Záznam se před smazáním načte a ověří; když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID parametru ke smazání (zjistíš přes list_parameters)"),
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_PARAMETER,
        entity: "Parametr",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: false,
        mutation: DELETE_PARAMETER,
        mutationKey: "deleteParameter",
        inputName: "parameter",
      }),
    ),
  );

  // ── XML transfer definitions (definice XML přenosu, #3) — read only ──────

  defineTool(
    server,
    "list_xml_transfer_definitions",
    "Vypíše definice XML přenosu aktivní agendy (zkratka, popis, typ IMPORT/EXPORT, systémová definice). " +
      "Zkratky importních definic lze použít v parametru definitionShortcut nástrojů create_*/update_*.",
    {
      ...paginationFields,
      type: z.enum(["IMPORT", "EXPORT"]).optional().describe("Typ definice: IMPORT (zápis do Money) nebo EXPORT"),
      shortCut: z.string().optional().describe("Přesná zkratka definice (např. '_FP+FV')"),
      sortBy: z.enum(["shortCut", "id", "type"]).default("shortCut").describe("Řazení podle pole"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení (výchozí ASC)"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const where = buildWhere({ type: eqFilter(params.type), shortCut: eqFilter(params.shortCut) });
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);
      const result = await client.query<CollectionResponse>(LIST_XML_TRANSFER_DEFINITIONS, { skip, take, where, order });
      return toolListResponse(
        result.definitionXMLTransfers.items,
        result.definitionXMLTransfers.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );

  defineTool(
    server,
    "check_xml_transfer_definitions",
    "Ověří, že aktivní agenda obsahuje importní definice XML přenosu, které zápisové nástroje používají " +
      "jako výchozí (např. _FP+FV pro faktury, _ADR pro adresář). Jen čte. Vrací seznam zkratek se stavem " +
      "OK / MISSING (chybí) / EXPORT_ONLY (existuje jen exportní) a mutace, kterých se týkají.",
    {},
    withErrorHandler(async () => {
      // All pages are read from one agenda even if switch_agenda runs meanwhile (#1)
      const agendaGuid = client.getAgendaGuid();
      const definitions = await fetchAllDefinitions(pinnedLookupClient(client, agendaGuid));
      const report = compareDefinitionDefaults(definitions);
      return toolSuccess({ agendaGuid, ...report });
    }),
    // The derived title would be just "Ověří" (cut at ", že"; found by the title snapshot, #31)
    { title: "Ověří importní definice XML přenosu v agendě" },
  );
}
