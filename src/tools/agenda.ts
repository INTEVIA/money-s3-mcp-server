import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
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
import { executeGuardedUpdate, q } from "../helpers/update-guard.js";
import { LOOKUP_JOB_ORDERS } from "../graphql/queries/lookups.js";
import {
  paginationFields,
  cleanInput,
  type CollectionResponse,
  type YearsResponse,
  updateYearField,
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

export function registerAgendaTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  defineTool(
    server,
    "list_agendas",
    "Vypíše dostupné agendy (firmy) v systému Money S3. Funguje i bez nastavené agendy.",
    paginationFields,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const result = await client.queryWithoutAgenda<CollectionResponse>(LIST_AGENDAS, { skip, take });
      return toolListResponse(result.agendas.items, result.agendas.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "switch_agenda",
    "Přepne aktivní agendu (firmu) pro tuto MCP session. Všechny následující operace této session budou pracovat s touto agendou; ostatní připojení klienti si drží svou vlastní agendu. Legislativa (CZ/SK) se detekuje automaticky při prvním dotazu.",
    {
      agendaGuid: z.string().uuid().describe("GUID agendy (získáte z list_agendas)"),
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
      year: z.number().optional().describe("Účetní rok"),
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

      const order = buildOrder(params.sortBy, params.sortDirection);

      const result = await client.query<CollectionResponse>(LIST_JOB_ORDERS, { skip, take, where, order });
      return toolListResponse(result.jobOrders.items, result.jobOrders.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "get_job_order",
    "Zobrazí detail zakázky podle zkratky včetně aktivit",
    { shortCut: z.string().describe("Zkratka zakázky") },
    withErrorHandler(async (params) => {
      const result = await client.query<CollectionResponse>(GET_JOB_ORDER, {
        where: { shortCut: { eq: params.shortCut } },
      });

      const item = result.jobOrders.items[0];
      if (!item) {
        return toolError(`Zakázka se zkratkou '${params.shortCut}' nebyla nalezena`);
      }
      return toolSuccess(item);
    }),
  );

  defineTool(
    server,
    "create_job_order",
    "Vytvoří novou zakázku",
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

      return executeMutationWithCheck(client, CREATE_JOB_ORDER, { jobOrder }, "createJobOrder");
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
    "Smaže zakázku podle ID",
    {
      id: z.number().describe("ID zakázky ke smazání"),
      year: z.number().optional().describe("Účetní rok zakázky"),
    },
    withErrorHandler(async (params) => {
      const jobOrder = cleanInput({ id: params.id, year: params.year });

      return executeMutationWithCheck(client, DELETE_JOB_ORDER, { jobOrder }, "deleteJobOrder");
    }),
  );

  defineTool(
    server,
    "list_job_order_types",
    "Vypíše typy zakázek",
    paginationFields,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const result = await client.query<CollectionResponse>(LIST_JOB_ORDER_TYPES, { skip, take });
      return toolListResponse(result.jobOrderTypes.items, result.jobOrderTypes.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_eshops",
    "Vypíše e-shopy připojené k agendě",
    paginationFields,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const result = await client.query<CollectionResponse>(LIST_ESHOPS, { skip, take });
      return toolListResponse(result.eshops.items, result.eshops.totalCount, params.page, params.pageSize);
    }),
  );

  defineTool(
    server,
    "list_activities",
    "Vypíše aktivity (události a činnosti) v systému",
    paginationFields,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const result = await client.query<CollectionResponse>(LIST_ACTIVITIES, { skip, take });
      return toolListResponse(result.activities.items, result.activities.totalCount, params.page, params.pageSize);
    }),
  );
}
