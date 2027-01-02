import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import { candidate, fetchSingleRecord } from "../helpers/document-detail.js";
import type { MoneyS3Client } from "../graphql/client.js";

import { toPaginationArgs } from "../helpers/pagination.js";
import { eqFilter, buildWhere, buildOrder } from "../helpers/filters.js";
import {
  toolError,
  toolListResponse,
  toolSuccess,
  withErrorHandler,
} from "../helpers/response.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import { withCreateYear } from "../helpers/definition-xml-transfer.js";
import { executeGuardedUpdate, q } from "../helpers/update-guard.js";
import { LOOKUP_JOB_ORDERS } from "../graphql/queries/lookups.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
  type YearsResponse,
  updateYearField,
  createYearField,
  deleteYearField,
  sortFields,
} from "../helpers/types.js";
import {
  LIST_AGENDAS,
  LIST_YEARS,
  LIST_JOB_ORDERS,
  GET_JOB_ORDER,
  LIST_JOB_ORDER_TYPES,
  LIST_ESHOPS,
  LIST_ACTIVITIES,
} from "../graphql/queries/agenda.js";
import {
  CREATE_JOB_ORDER,
  UPDATE_JOB_ORDER,
  DELETE_JOB_ORDER,
} from "../graphql/mutations/agenda.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import { createKeyAdvice, createKeyNote, eqKey, executeKeyedCreate } from "../helpers/document-number-check.js";
import { CREATE_KEY_CHECK_JOB_ORDER } from "../graphql/queries/create-lookups.js";
import {
  LOOKUP_DELETE_JOB_ORDER,
} from "../graphql/queries/delete-lookups.js";

export function registerAgendaTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "list_agendas",
    "Vypíše dostupné agendy (firmy) v systému Money S3. Funguje i bez nastavené agendy.",
    {
      ...paginationFields,
      ...sortFields(["name", "displayName", "folder", "code", "identificationNumber"], "name"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["folder"]);
      const result = await client.queryWithoutAgenda<CollectionResponse>(LIST_AGENDAS, { skip, take, order });
      return toolListResponse(result.agendas.items, result.agendas.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "switch_agenda",
    "Přepne aktivní agendu (firmu) pro tuto MCP session. Všechny následující operace této session budou pracovat s touto agendou; ostatní připojení klienti si drží svou vlastní agendu. Legislativa (CZ/SK) se detekuje automaticky při prvním dotazu.",
    {
      agendaGuid: z.guid().describe("GUID agendy (získáte z list_agendas)"),
    },
    withErrorHandler(async (params) => {
      client.setAgendaGuid(params.agendaGuid);
      const legislation = client.getLegislationType();
      return toolSuccess({
        agendaGuid: params.agendaGuid,
        legislation: legislation ?? "nedetekována (zjistí se při prvním dotazu)",
        message: `Agenda této session přepnuta na ${params.agendaGuid}`,
      });
    }),
  );

  defineTool(
    server,
    "get_current_agenda",
    "Zobrazí agendu (GUID) nastavenou v této MCP session. Vrací i detekovanou legislativu (CZ/SK).",
    {},
    withErrorHandler(async () => {
      const guid = client.getAgendaGuid();
      if (!guid) {
        return toolError("Žádná agenda není nastavena. Použijte switch_agenda.");
      }
      const legislation = client.getLegislationType();
      return toolSuccess({
        agendaGuid: guid,
        legislation: legislation ?? "nedetekována (zjistí se při prvním dotazu)",
      });
    }),
  );

  defineTool(
    server,
    "list_years",
    "Vypíše účetní roky aktuální agendy (vrátí pole, ne stránkovanou kolekci)",
    {},
    withErrorHandler(async () => {
      const result = await client.query<YearsResponse>(LIST_YEARS);
      return toolSuccess({ items: result.years, totalCount: result.years.length });
    }),
  );

  defineTool(
    server,
    "list_job_orders",
    "Vypíše zakázky s filtrování dle zkratky, názvu a stavu",
    {
      ...paginationFields,
      shortCut: z.string().optional().describe("Zkratka zakázky (obsahuje)"),
      name: z.string().optional().describe("Název zakázky (obsahuje)"),
      state: z.enum(["PRELIMINARY", "PLANNED", "LAUNCHED", "STARTED", "TRANSMITED", "CLOSED"]).optional().describe("Stav zakázky"),
      year: yearSchema.optional().describe("Účetní rok"),
      sortBy: z.enum(["shortCut", "name", "lastChange", "year"]).default("shortCut").describe("Pole pro řazení"),
      sortDirection: z.enum(["ASC", "DESC"]).default("ASC").describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        shortCut: params.shortCut ? { contains: params.shortCut } : undefined,
        name: params.name ? { contains: params.name } : undefined,
        state: eqFilter(params.state),
        year: eqFilter(params.year),
      });

      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut", "year"]);

      const result = await client.query<CollectionResponse>(LIST_JOB_ORDERS, { skip, take, where, order });
      return toolListResponse(result.jobOrders.items, result.jobOrders.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_job_order",
    "Zobrazí detail zakázky podle zkratky včetně aktivit. Zakázky se vedou po účetních letech a zkratka se mezi roky opakuje: " +
      "bez year nástroj zkratku existující ve více letech odmítne a vypíše nalezené zakázky s rokem – pak zadej year.",
    {
      shortCut: z.string().describe("Zkratka zakázky"),
      year: yearSchema
        .optional()
        .describe("Účetní rok – nutný, když se zkratka zakázky opakuje v různých letech (jinak nástroj zakázku odmítne jako nejednoznačnou)"),
    },
    withErrorHandler(async (params) => {
      const where: Record<string, unknown> = { shortCut: { eq: params.shortCut } };
      if (params.year !== undefined) where.year = { eq: params.year };
      return fetchSingleRecord(client, {
        query: GET_JOB_ORDER,
        root: "jobOrders",
        where,
        year: params.year,
        notFound: `Zakázka se zkratkou '${params.shortCut}'${params.year !== undefined ? ` v roce ${params.year}` : ""} nebyla nalezena.`,
        ambiguous: (totalCount, items) => {
          const years = [...new Set(items.map((item) => item.year).filter((y) => y !== undefined))];
          return (
            `Zkratka zakázky '${params.shortCut}' odpovídá ${totalCount} zakázkám – zakázky se vedou po účetních letech ` +
            "a zkratka se mezi roky opakuje, zakázka není jednoznačná. " +
            `Zadej year${years.length > 0 ? ` (např. ${years.join(" nebo ")})` : ""}. ` +
            `Nalezené: ${JSON.stringify(items.map(candidate))}`
          );
        },
      });
    }),
  );

  defineTool(
    server,
    "create_job_order",
    "Vytvoří novou zakázku." + createKeyNote("zakázka se stejnou zkratkou v cílovém účetním roce", "update_job_order"),
    {
      shortCut: z.string().describe("Zkratka zakázky (povinné)"),
      name: z.string().optional().describe("Název zakázky"),
      note: z.string().optional().describe("Poznámka"),
      isBusinessCase: z.boolean().optional().describe("Obchodní případ"),
      state: z.enum(["PRELIMINARY", "PLANNED", "LAUNCHED", "STARTED", "TRANSMITED", "CLOSED"]).optional().describe("Stav zakázky"),
      dateOfPlannedStart: z.string().optional().describe("Datum plánového zahájení (ISO formát)"),
      dateOfStart: z.string().optional().describe("Datum zahájení (ISO formát)"),
      dateOfPlannedHandOver: z.string().optional().describe("Datum plánovaného předání (ISO formát)"),
      dateOfHandOver: z.string().optional().describe("Datum předání (ISO formát)"),
      warrantyTo: z.string().optional().describe("Záruka do (ISO formát)"),
      responsibleEmployee: z.string().optional().describe("Odpovědný zaměstnanec"),
      jobOrderTypeShortCut: z.string().optional().describe("Zkratka typu zakázky"),
      rating: z.string().optional().describe("Hodnocení"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      year: createYearField,
    },
    withErrorHandler(async (params) => {
      const jobOrder: Record<string, unknown> = cleanInput({
        shortCut: params.shortCut,
        name: params.name,
        note: params.note,
        isBusinessCase: params.isBusinessCase,
        state: params.state,
        dateOfPlannedStart: params.dateOfPlannedStart,
        dateOfStart: params.dateOfStart,
        dateOfPlannedHandOver: params.dateOfPlannedHandOver,
        dateOfHandOver: params.dateOfHandOver,
        warrantyTo: params.warrantyTo,
        responsibleEmployee: params.responsibleEmployee,
        rating: params.rating,
        orderNumber: params.orderNumber,
      });
      if (params.jobOrderTypeShortCut !== undefined) {
        jobOrder.jobOrderType = { shortCut: params.jobOrderTypeShortCut };
      }

      return executeKeyedCreate(
        client,
        [eqKey(CREATE_KEY_CHECK_JOB_ORDER, "shortCut", params.shortCut, `Zakázka se zkratkou ${q(params.shortCut)}`, createKeyAdvice("update_job_order", "jinou zkratku"))],
        { kind: "agendaYear", year: params.year },
        (year) => {
          // Written into the year that was checked (#69).
          const request = withCreateYear(CREATE_JOB_ORDER, { jobOrder }, "createJobOrder", year);
          return executeMutationWithCheck(client, request.mutation, request.variables, "createJobOrder");
        },
      );
    }),
  );

  defineTool(
    server,
    "update_job_order",
    "Aktualizuje existující zakázku (identifikace dle zkratky)",
    {
      shortCut: z.string().describe("Zkratka zakázky (identifikátor)"),
      name: z.string().optional().describe("Nový název zakázky"),
      note: z.string().optional().describe("Poznámka"),
      isBusinessCase: z.boolean().optional().describe("Obchodní případ"),
      state: z.enum(["PRELIMINARY", "PLANNED", "LAUNCHED", "STARTED", "TRANSMITED", "CLOSED"]).optional().describe("Stav zakázky"),
      dateOfPlannedStart: z.string().optional().describe("Datum plánového zahájení (ISO formát)"),
      dateOfStart: z.string().optional().describe("Datum zahájení (ISO formát)"),
      dateOfPlannedHandOver: z.string().optional().describe("Datum plánovaného předání (ISO formát)"),
      dateOfHandOver: z.string().optional().describe("Datum předání (ISO formát)"),
      warrantyTo: z.string().optional().describe("Záruka do (ISO formát)"),
      responsibleEmployee: z.string().optional().describe("Odpovědný zaměstnanec"),
      jobOrderTypeShortCut: z.string().optional().describe("Zkratka typu zakázky"),
      rating: z.string().optional().describe("Hodnocení"),
      orderNumber: z.string().optional().describe("Číslo objednávky"),
      year: updateYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["shortCut", "year"],
        buildVariables: (params) => {
          const jobOrder: Record<string, unknown> = cleanInput({
            shortCut: params.shortCut,
            name: params.name,
            note: params.note,
            isBusinessCase: params.isBusinessCase,
            state: params.state,
            dateOfPlannedStart: params.dateOfPlannedStart,
            dateOfStart: params.dateOfStart,
            dateOfPlannedHandOver: params.dateOfPlannedHandOver,
            dateOfHandOver: params.dateOfHandOver,
            warrantyTo: params.warrantyTo,
            responsibleEmployee: params.responsibleEmployee,
            rating: params.rating,
            orderNumber: params.orderNumber,
          });
          if (params.jobOrderTypeShortCut !== undefined) {
            jobOrder.jobOrderType = { shortCut: params.jobOrderTypeShortCut };
          }

          return { jobOrder };
        },
        lookup: () => ({ query: LOOKUP_JOB_ORDERS, root: "jobOrders", where: { shortCut: { eq: params.shortCut } }, label: `zkratka ${q(params.shortCut)}`, mode: "perYear" }),
        yearScope: { year: (p) => p.year, definition: "_ZAK" },
        mutation: UPDATE_JOB_ORDER,
        mutationKey: "updateJobOrder",
      }),
    ),
  );

  defineTool(
    server,
    "delete_job_order",
    "Smaže zakázku podle ID. Záznam se před smazáním načte a ověří v cílovém účetním roce (výchozí aktuální rok agendy); když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID zakázky ke smazání (zjistíš přes list_job_orders)"),
      year: deleteYearField,
    },
    withErrorHandler(async (params) =>
      executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_JOB_ORDER,
        entity: "Zakázka",
        key: { field: "id", value: params.id, label: "ID", filterable: false },
        yearScoped: true,
        year: params.year,
        mutation: DELETE_JOB_ORDER,
        mutationKey: "deleteJobOrder",
        inputName: "jobOrder",
      }),
    ),
  );

  defineTool(
    server,
    "list_job_order_types",
    "Vypíše typy zakázek",
    {
      ...paginationFields,
      ...sortFields(["shortCut", "name", "lastChange"], "shortCut"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["shortCut"]);
      const result = await client.query<CollectionResponse>(LIST_JOB_ORDER_TYPES, { skip, take, order });
      return toolListResponse(result.jobOrderTypes.items, result.jobOrderTypes.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_eshops",
    "Vypíše e-shopy připojené k agendě",
    {
      ...paginationFields,
      ...sortFields(["shopName", "shopId", "shopType", "lastChange"], "shopName"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["guid"]);
      const result = await client.query<CollectionResponse>(LIST_ESHOPS, { skip, take, order });
      return toolListResponse(result.eshops.items, result.eshops.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_activities",
    "Vypíše aktivity (události a činnosti) v systému. Řazení aktivit nemá v Money S3 jednoznačný klíč (id), " +
      "proto se při shodných hodnotách dořazuje podle data a času začátku, čísla dokladu, roku a poslední změny; " +
      "u úplně shodných záznamů nemusí být pořadí mezi stránkami stabilní.",
    {
      ...paginationFields,
      ...sortFields(["dateOfStart", "lastChange", "documentNumber", "description", "activityType"], "dateOfStart", "DESC"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["dateOfStart", "timeOfStart", "documentNumber", "yearFolder", "lastChange"]);
      const result = await client.query<CollectionResponse>(LIST_ACTIVITIES, { skip, take, order });
      return toolListResponse(result.activities.items, result.activities.totalCount, params.page, params.pageSize);
    }),
  );
}
