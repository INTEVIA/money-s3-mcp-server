import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import { fetchRecordById } from "../helpers/document-detail.js";
import type { MoneyS3Client } from "../graphql/client.js";

import { toPaginationArgs } from "../helpers/pagination.js";
import { buildWhere, buildOrder } from "../helpers/filters.js";
import { toolListResponse, withErrorHandler } from "../helpers/response.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import { executeGuardedUpdate, q } from "../helpers/update-guard.js";
import { LOOKUP_EMPLOYEES } from "../graphql/queries/lookups.js";
import { applyPersonalData, personalDataNote, personalDataQuery } from "../helpers/personal-data.js";
import {
  idSchema,
  yearSchema,
  paginationFields,
  type CollectionResponse,
  sortFields,
} from "../helpers/types.js";
import {
  LIST_EMPLOYEES,
  GET_EMPLOYEE,
  LIST_EMPLOYMENT_TYPES,
  LIST_EMPLOYMENT_CODES,
} from "../graphql/queries/employees.js";
import {
  CREATE_WAGE,
  UPDATE_WAGE,
  DELETE_WAGE,
} from "../graphql/mutations/employees.js";

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerEmployeeTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // -------------------------------------------------------------------------
  // list_employees
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_employees",
    "Vypíše zaměstnance s filtrováním dle příjmení, jména, osobního čísla." + personalDataNote(),
    {
      ...paginationFields,
      lastName: z
        .string()
        .optional()
        .describe("Příjmení zaměstnance (obsahuje)"),
      firstName: z
        .string()
        .optional()
        .describe("Jméno zaměstnance (obsahuje)"),
      personalNumber: z
        .string()
        .optional()
        .describe("Osobní číslo zaměstnance (obsahuje)"),
      sortBy: z
        .enum(["id", "lastName", "firstName", "personalNumber", "lastChange"])
        .default("lastName")
        .describe("Pole pro řazení"),
      sortDirection: z
        .enum(["ASC", "DESC"])
        .default("ASC")
        .describe("Směr řazení"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);

      const where = buildWhere({
        lastName: params.lastName
          ? { contains: params.lastName }
          : undefined,
        firstName: params.firstName
          ? { contains: params.firstName }
          : undefined,
        personalNumber: params.personalNumber
          ? { contains: params.personalNumber }
          : undefined,
      });

      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(
        personalDataQuery(LIST_EMPLOYEES),
        { skip, take, where, order },
      );

      return toolListResponse(
        applyPersonalData(result.employees.items),
        result.employees.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // get_employee
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "get_employee",
    "Zobrazí detail zaměstnance podle ID včetně časových období a pracovních poměrů." + personalDataNote(),
    {
      id: idSchema.describe("ID zaměstnance"),
    },
    withErrorHandler(async (params) =>
      fetchRecordById(client, {
        query: personalDataQuery(GET_EMPLOYEE),
        root: "employees",
        transform: (record) => applyPersonalData(record),
        id: params.id,
        notFound: `Zaměstnanec s ID ${params.id} nebyl nalezen.`,
        czPluralDative: "zaměstnancům",
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // list_employment_types
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_employment_types",
    "Vypíše typy pracovních poměrů",
    {
      ...paginationFields,
      ...sortFields(["name", "id", "lastChange"], "name"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(
        LIST_EMPLOYMENT_TYPES,
        { skip, take, order },
      );

      return toolListResponse(
        result.employmentType.items,
        result.employmentType.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // list_employment_codes
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_employment_codes",
    "Vypíše kódy pracovních poměrů (ČSSZ). Dostupné jen pro agendy s českou legislativou (CZ); na slovenské agendě vrátí vysvětlující chybu.",
    {
      ...paginationFields,
      ...sortFields(["code", "name", "id", "lastChange"], "code"),
    },
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);
      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(
        LIST_EMPLOYMENT_CODES,
        { skip, take, order },
      );

      return toolListResponse(
        result.employmentCode.items,
        result.employmentCode.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // create_wage
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "create_wage",
    "Vytvoří mzdu pro zaměstnance za daný měsíc a rok. POZOR: existence mzdy za zadaný rok a měsíc se před zápisem " +
      "ověřit nedá (API nemá dotaz na mzdy) — pokud mzda zaměstnance za ten měsíc už existuje, Money ji může podle " +
      "definice přenosu přepsat. Použij jen pro měsíc, o kterém víš, že mzdu ještě nemá; existující mzdu mění update_wage.",
    {
      personalNumber: z
        .string()
        .describe("Osobní číslo zaměstnance"),
      year: yearSchema.describe("Rok mzdy"),
      month: z.number().int().min(1).max(12).describe("Měsíc mzdy (1-12)"),
      note: z.string().optional().describe("Poznámka ke mzdě"),
      employmentRelationships: z
        .array(
          z.object({
            id: idSchema.optional().describe("ID pracovního poměru"),
            workingDays: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet pracovních dnů"),
            workingHours: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet pracovních hodin (celé hodiny)"),
            workedDays: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet odpracovaných dnů"),
            workedHours: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet odpracovaných hodin (celé hodiny)"),
          }),
        )
        .optional()
        .describe("Seznam pracovních poměrů se mzdovými údaji"),
    },
    withErrorHandler(async (params) => {
      const wage: Record<string, unknown> = {
        employee: { personalNumber: params.personalNumber },
        year: params.year,
        month: params.month,
      };
      if (params.note !== undefined) wage.note = params.note;
      if (params.employmentRelationships !== undefined) {
        wage.employmentRelationships = params.employmentRelationships;
      }

      return executeMutationWithCheck(client, CREATE_WAGE, { wage }, "createWage");
    }),
  );

  // -------------------------------------------------------------------------
  // update_wage
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "update_wage",
    "Aktualizuje mzdu zaměstnance za daný měsíc a rok. POZOR: před zápisem se ověří jen existence zaměstnance, ne existence mzdy za zadaný rok a měsíc (API nemá dotaz na mzdy) — když mzda za daný měsíc neexistuje, Money ji ZALOŽÍ (ověřeno v testovací agendě); odpověď je pak chyba „ZALOŽILO NOVÝ“ s Mzda_ID založené mzdy (smazat ji jde přes delete_wage s tímto ID). Použij jen pro měsíc, o kterém víš, že mzdu má. Odpověď nese moneyReport s Mzda_ID upravené mzdy.",
    {
      personalNumber: z
        .string()
        .describe("Osobní číslo zaměstnance"),
      year: yearSchema.describe("Rok mzdy"),
      month: z.number().int().min(1).max(12).describe("Měsíc mzdy (1-12)"),
      note: z.string().optional().describe("Poznámka ke mzdě"),
      employmentRelationships: z
        .array(
          z.object({
            id: idSchema.optional().describe("ID pracovního poměru"),
            workingDays: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet pracovních dnů"),
            workingHours: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet pracovních hodin (celé hodiny)"),
            workedDays: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet odpracovaných dnů"),
            workedHours: z
              .number()
              .int()
              .min(0)
              .optional()
              .describe("Počet odpracovaných hodin (celé hodiny)"),
          }),
        )
        .optional()
        .describe("Seznam pracovních poměrů se mzdovými údaji"),
    },
    withErrorHandler(async (params) =>
      executeGuardedUpdate(client, {
        params,
        keys: ["personalNumber", "year", "month"],
        buildVariables: (params) => {
          const wage: Record<string, unknown> = {
            employee: { personalNumber: params.personalNumber },
            // UpdateWage declares year and month as String! (WageInput uses Int!).
            year: String(params.year),
            month: String(params.month),
          };
          if (params.note !== undefined) wage.note = params.note;
          if (params.employmentRelationships !== undefined) {
            wage.employmentRelationships = params.employmentRelationships;
          }

          return { wage };
        },
        lookup: () => ({
          query: LOOKUP_EMPLOYEES,
          root: "employees",
          where: { personalNumber: { eq: params.personalNumber } },
          label: `osobní číslo zaměstnance ${q(params.personalNumber)}`,
          mode: "unique",
        }),
        mutation: UPDATE_WAGE,
        mutationKey: "updateWage",
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // delete_wage
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "delete_wage",
    "Smaže mzdu zaměstnance podle ID. Mzda se před smazáním neověřuje (API nemá dotaz na mzdy) – ID si předem pečlivě ověř (Mzda_ID vrací moneyReport odpovědi update_wage). Odpověď v moneyReport uvádí, kterou mzdu Money smazalo (OsCislo, Mesic, Rok).",
    {
      id: idSchema.describe("ID mzdy ke smazání"),
    },
    withErrorHandler(async (params) => {
      return executeMutationWithCheck(client, DELETE_WAGE, { wage: { id: params.id } }, "deleteWage");
    }),
  );
}
