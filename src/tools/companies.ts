import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool } from "../helpers/tool.js";
import { fetchRecordById } from "../helpers/document-detail.js";
import type { MoneyS3Client } from "../graphql/client.js";

import { toPaginationArgs } from "../helpers/pagination.js";
import { eqFilter, buildWhere, buildOrder } from "../helpers/filters.js";
import { toolListResponse, withErrorHandler } from "../helpers/response.js";
import {
  idSchema,
  paginationFields,
  cleanInput,
  type CollectionResponse,
} from "../helpers/types.js";
import { executeMutationWithCheck } from "../helpers/mutation.js";
import { clearCompanyScanCache } from "../helpers/partner.js";
import { executeGuardedUpdate, keyedLookup, q } from "../helpers/update-guard.js";
import { LOOKUP_COMPANIES } from "../graphql/queries/lookups.js";
import { LIST_COMPANIES, GET_COMPANY } from "../graphql/queries/companies.js";
import {
  CREATE_COMPANY,
  UPDATE_COMPANY,
  DELETE_COMPANY,
} from "../graphql/mutations/companies.js";
import { executeGuardedDelete } from "../helpers/delete-guard.js";
import { createKeyAdvice, createKeyNote, eqKey, executeKeyedCreate, givenKeyValue, type CreateKey } from "../helpers/document-number-check.js";
import { CREATE_KEY_CHECK_COMPANY } from "../graphql/queries/create-lookups.js";
import {
  LOOKUP_DELETE_COMPANY,
} from "../graphql/queries/delete-lookups.js";

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerCompanyTools(
  server: McpServer,
  client: MoneyS3Client,
): void {
  // -------------------------------------------------------------------------
  // list_companies
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "list_companies",
    "Vypíše firmy z adresáře s filtrováním dle IČO, názvu, kódu a dalších parametrů",
    {
      ...paginationFields,
      identificationNumber: z
        .string()
        .optional()
        .describe("IČO firmy pro filtrování"),
      vatIdentificationNumber: z
        .string()
        .optional()
        .describe("DIČ firmy pro filtrování"),
      name: z
        .string()
        .optional()
        .describe("Název firmy (hledá v obchodní adrese)"),
      code: z
        .string()
        .optional()
        .describe("Kód partnera"),
      email: z
        .string()
        .optional()
        .describe("E-mail firmy"),
      sortBy: z
        .enum([
          "id",
          "identificationNumber",
          "code",
          "email",
          "lastChangeDate",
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
        identificationNumber: eqFilter(params.identificationNumber),
        vatIdentificationNumber: eqFilter(params.vatIdentificationNumber),
        code: eqFilter(params.code),
        email: eqFilter(params.email),
        businessAddress: params.name
          ? { name: { eq: params.name } }
          : undefined,
      });

      const order = buildOrder(params.sortBy, params.sortDirection, ["id"]);

      const result = await client.query<CollectionResponse>(LIST_COMPANIES, {
        skip,
        take,
        where,
        order,
      });

      return toolListResponse(
        result.companies.items,
        result.companies.totalCount,
        params.page,
        params.pageSize,
      );
    }),
  );

  // -------------------------------------------------------------------------
  // get_company
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "get_company",
    "Zobrazí detail firmy z adresáře podle ID",
    {
      id: idSchema.describe("ID firmy"),
    },
    withErrorHandler(async (params) =>
      fetchRecordById(client, {
        query: GET_COMPANY,
        root: "companies",
        id: params.id,
        notFound: `Firma s ID ${params.id} nebyla nalezena.`,
        czPluralDative: "firmám",
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // create_company
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "create_company",
    "Vytvoří novou firmu v adresáři. Zadej IČO, nebo u firmy bez IČO kód partnera (code): Money podle nich " +
      "páruje import adresáře – bez obou zápis podle definice přenosu odmítne a firmu nepůjde později upravit." + createKeyNote("firma se zadaným IČO ani kódem", "update_company"),
    {
      name: z.string().describe("Název firmy (obchodní adresa)"),
      street: z.string().optional().describe("Ulice (obchodní adresa)"),
      municipality: z
        .string()
        .optional()
        .describe("Město (obchodní adresa)"),
      countryName: z.string().optional().describe("Název země (obchodní adresa)"),
      identificationNumber: z.string().optional().describe("IČO"),
      vatIdentificationNumber: z.string().optional().describe("DIČ"),
      isVatPayer: z
        .boolean()
        .optional()
        .describe("Plátce DPH"),
      isPerson: z
        .boolean()
        .optional()
        .describe("Fyzická osoba"),
      email: z.string().optional().describe("E-mail"),
      phoneNumber: z.string().optional().describe("Telefonní číslo"),
      mobileNumber: z.string().optional().describe("Mobilní číslo"),
      www: z.string().optional().describe("Webová adresa"),
      bankName: z.string().optional().describe("Název banky"),
      accountNumber: z.string().optional().describe("Číslo účtu"),
      bankCode: z.string().optional().describe("Kód banky"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      code: z.string().optional().describe("Kód partnera"),
      note: z.string().optional().describe("Poznámka"),
    },
    withErrorHandler(async (params) => {
      const company = cleanInput({
        businessAddress: cleanInput({
          name: params.name,
          street: params.street,
          municipality: params.municipality,
          countryName: params.countryName,
        }),
        identificationNumber: params.identificationNumber,
        vatIdentificationNumber: params.vatIdentificationNumber,
        isVatPayer: params.isVatPayer,
        isPerson: params.isPerson,
        email: params.email,
        phoneNumber: params.phoneNumber,
        mobileNumber: params.mobileNumber,
        www: params.www,
        bankName: params.bankName,
        accountNumber: params.accountNumber,
        bankCode: params.bankCode,
        variableSymbol: params.variableSymbol,
        code: params.code,
        note: params.note,
      });

      // IČO and code are the keys the address-book import pairs by (as update_company, #69).
      // An empty IČO / code (a get_company copy of a company without one) counts as not given;
      // one with white space at the start or the end is refused (#71).
      const keys: CreateKey[] = [];
      const ico = givenKeyValue(params.identificationNumber);
      if (ico !== undefined) {
        keys.push(eqKey(CREATE_KEY_CHECK_COMPANY, "identificationNumber", ico,
          `Firma s IČO ${q(ico)}`, createKeyAdvice("update_company", "jiné IČO"), { required: false }));
      }
      const code = givenKeyValue(params.code);
      if (code !== undefined) {
        keys.push(eqKey(CREATE_KEY_CHECK_COMPANY, "code", code,
          `Firma s kódem ${q(code)}`, createKeyAdvice("update_company", "jiný kód"), { required: false }));
      }
      return executeKeyedCreate(client, keys, { kind: "notYearly" }, async () => {
        const result = await executeMutationWithCheck(client, CREATE_COMPANY, { company }, "createCompany");
        // A new company must be findable by partnerName at once (#33 scan cache).
        clearCompanyScanCache(client);
        return result;
      });
    }),
  );

  // -------------------------------------------------------------------------
  // update_company
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "update_company",
    "Aktualizuje existující firmu v adresáři (podle GUID). Money páruje úpravu podle IČO a kódu partnera – " +
      "server je doplní z uložené firmy; IČO ani kód přes update změnit nejde (Money by založilo novou firmu) " +
      "a firmu bez IČO i kódu nejde upravit. Obchodní adresa se slučuje: nezadaná pole zůstanou.",
    {
      guid: z.string().describe("GUID firmy (UUID)"),
      name: z
        .string()
        .optional()
        .describe("Nový název firmy (obchodní adresa)"),
      street: z.string().optional().describe("Ulice (obchodní adresa)"),
      municipality: z
        .string()
        .optional()
        .describe("Město (obchodní adresa)"),
      countryName: z.string().optional().describe("Název země (obchodní adresa)"),
      identificationNumber: z.string().optional().describe("IČO"),
      vatIdentificationNumber: z.string().optional().describe("DIČ"),
      isVatPayer: z
        .boolean()
        .optional()
        .describe("Plátce DPH"),
      isPerson: z
        .boolean()
        .optional()
        .describe("Fyzická osoba"),
      email: z.string().optional().describe("E-mail"),
      phoneNumber: z.string().optional().describe("Telefonní číslo"),
      mobileNumber: z.string().optional().describe("Mobilní číslo"),
      www: z.string().optional().describe("Webová adresa"),
      bankName: z.string().optional().describe("Název banky"),
      accountNumber: z.string().optional().describe("Číslo účtu"),
      bankCode: z.string().optional().describe("Kód banky"),
      variableSymbol: z.string().optional().describe("Variabilní symbol"),
      code: z.string().optional().describe("Kód partnera"),
      note: z.string().optional().describe("Poznámka"),
    },
    withErrorHandler(async (params) => {
      const result = await executeGuardedUpdate(client, {
        params,
        keys: ["guid"],
        buildVariables: (params) => {
          const company: Record<string, unknown> = {
            guid: params.guid,
          };

          // Build business address if any address fields provided. Blank strings
          // never get here — executeGuardedUpdate refuses them before building.
          if (
            params.name !== undefined ||
            params.street !== undefined ||
            params.municipality !== undefined ||
            params.countryName !== undefined
          ) {
            company.businessAddress = cleanInput({
              name: params.name,
              street: params.street,
              municipality: params.municipality,
              countryName: params.countryName,
            });
          }

          if (params.identificationNumber !== undefined)
            company.identificationNumber = params.identificationNumber;
          if (params.vatIdentificationNumber !== undefined)
            company.vatIdentificationNumber = params.vatIdentificationNumber;
          if (params.isVatPayer !== undefined)
            company.isVatPayer = params.isVatPayer;
          if (params.isPerson !== undefined)
            company.isPerson = params.isPerson;
          if (params.email !== undefined)
            company.email = params.email;
          if (params.phoneNumber !== undefined)
            company.phoneNumber = params.phoneNumber;
          if (params.mobileNumber !== undefined)
            company.mobileNumber = params.mobileNumber;
          if (params.www !== undefined)
            company.www = params.www;
          if (params.bankName !== undefined)
            company.bankName = params.bankName;
          if (params.accountNumber !== undefined)
            company.accountNumber = params.accountNumber;
          if (params.bankCode !== undefined)
            company.bankCode = params.bankCode;
          if (params.variableSymbol !== undefined)
            company.variableSymbol = params.variableSymbol;
          if (params.code !== undefined)
            company.code = params.code;
          if (params.note !== undefined)
            company.note = params.note;

          return { company };
        },
        lookup: () => keyedLookup({
          query: LOOKUP_COMPANIES,
          root: "companies",
          primary: [{ field: "guid", value: params.guid, label: "GUID" }],
          others: [{ field: "identificationNumber", value: params.identificationNumber, label: "IČO" }, { field: "code", value: params.code, label: "kód" }],
        }),
        mutation: UPDATE_COMPANY,
        mutationKey: "updateCompany",
        // Money pairs an address-book update by IČO and partner code, not by GUID (#74,
        // verified 2026-12-15): GUID alone → "Pro záznamy bez klíče …"; another IČO or code
        // than the stored one founds a second company. Both are sent as stored.
        pairBy: ["identificationNumber", "code"],
        pairByMissing:
          "Firma nemá IČO ani kód partnera, podle kterých Money S3 páruje úpravu adresáře – importem ji " +
          "nejde najít (úprava by skončila chybou nebo založila novou firmu). Doplň jí kód partnera přímo v Money.",
      });
      clearCompanyScanCache(client); // partnerName scan cache (#33)
      return result;
    }),
  );

  // -------------------------------------------------------------------------
  // delete_company
  // -------------------------------------------------------------------------
  defineTool(
    server,
    "delete_company",
    "Smaže firmu z adresáře. Záznam se před smazáním načte a ověří; když neexistuje, nic se nesmaže. Odpověď obsahuje identifikaci smazaného záznamu.",
    {
      id: idSchema.describe("ID firmy ke smazání (zjistíš přes list_companies)"),
    },
    withErrorHandler(async (params) => {
      const result = await executeGuardedDelete(client, {
        lookup: LOOKUP_DELETE_COMPANY,
        entity: "Firma",
        key: { field: "id", value: params.id, label: "ID", filterable: true },
        yearScoped: false,
        mutation: DELETE_COMPANY,
        mutationKey: "deleteCompany",
        inputName: "company",
      });
      clearCompanyScanCache(client); // partnerName scan cache (#33)
      return result;
    }),
  );
}
