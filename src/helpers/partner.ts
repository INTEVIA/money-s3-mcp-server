/**
 * Partner filter helpers for order documents, whose partner address filter
 * cannot match on IČO directly.
 *
 * `OrderDocumentPartnerAddressFilterInput` (orders, offers, inquiries,
 * services, repairs) only exposes `company { id }` and `businessAddress { name }`
 * (`name` is `EqualNonEqualStringOperationFilterInput`: eq/neq only), so both
 * partner parameters are translated into address-book company IDs first:
 * - `partnerIco` → `companies(where: { identificationNumber })` (#15); an IČO
 *   shorter than 8 digits that finds nothing is retried padded with leading
 *   zeros (#33);
 * - `partnerName` → part of the company name (#33). `ICompanyFilterInput`
 *   has no `contains` on the name either, therefore the address book is read
 *   page by page (id, IČO, name only) and matched here, case- and
 *   diacritics-insensitive. Partners typed only on the document (no
 *   address-book link) are not found by either parameter.
 * `IdOperationFilterInput` supports only `eq`/`neq` (no `in`), so several
 * companies are combined with `or`.
 *
 * The lookups and the document query must hit the same agenda: the caller reads
 * the active agenda once and passes it as `RequestOptions.agendaGuid`.
 */

import type { MoneyS3Client, RequestOptions } from "../graphql/client.js";
import { FIND_COMPANY_IDS_BY_ICO, SCAN_COMPANY_NAMES } from "../graphql/queries/companies.js";

/** Upper bound of companies sharing one IČO that we are willing to OR together. */
export const MAX_COMPANIES_PER_ICO = 50;

/** Upper bound of companies a partnerName may match (more → refine the name). */
export const MAX_COMPANIES_PER_NAME = 20;

/** Page size of the address-book scan for partnerName. */
export const COMPANY_SCAN_PAGE_SIZE = 500;

/** Largest address book the partnerName scan reads (more → refused, use partnerIco). */
export const MAX_COMPANY_SCAN = 20_000;

/**
 * How long one address-book scan is reused for the same client (session) and
 * agenda, so paging through documents (page 2, 3…) with the same partnerName
 * does not read the whole address book again.
 */
export const COMPANY_SCAN_CACHE_TTL_MS = 60_000;

/** Czech IČO length; shorter numeric IČO are retried padded with zeros. */
const ICO_LENGTH = 8;

interface CompanyIdsResponse {
  companies: {
    totalCount: number;
    items: Array<{ id: number }>;
  };
}

interface CompanyScanResponse {
  companies: {
    totalCount: number;
    items: Array<{
      id: number;
      identificationNumber?: string | null;
      businessAddress?: { name?: string | null } | null;
    }>;
  };
}

/** A company used by the partnerName filter, reported back to the agent. */
export interface PartnerCompany {
  id: number;
  name: string;
  identificationNumber: string | null;
}

export type PartnerIcoResolution =
  | { found: true; filter: Record<string, unknown>; companyIds: number[]; ico: string; note?: string }
  | { found: false; message: string };

export type PartnerNameResolution =
  | { found: true; filter: Record<string, unknown>; companies: PartnerCompany[] }
  | { found: false; message: string };

/**
 * Normalize a user-supplied IČO: all whitespace is removed, so "123 45 678"
 * matches the stored "12345678". Leading zeros are not added here — the
 * lookup tries the IČO as given first (see resolvePartnerIco).
 */
export function normalizeIco(ico: string): string {
  return ico.replace(/\s+/g, "");
}

/**
 * Normalize a name for the partnerName match: no diacritics, lower case,
 * dots and commas dropped, whitespace unified, and runs of single letters
 * joined, so the spellings of legal-form abbreviations compare equal
 * ("s.r.o." == "s. r. o." == "s r o", "a.s." == "a. s.").
 */
export function normalizePartnerName(name: string): string {
  const tokens = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("cs")
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  let letters = "";
  for (const token of tokens) {
    if ([...token].length === 1) {
      letters += token;
      continue;
    }
    if (letters) out.push(letters);
    letters = "";
    out.push(token);
  }
  if (letters) out.push(letters);
  return out.join(" ");
}

/** Build an order-document partnerAddress filter from company IDs. */
export function companyIdsPartnerFilter(ids: number[]): Record<string, unknown> {
  if (ids.length === 1) return { company: { id: { eq: ids[0] } } };
  return { or: ids.map((id) => ({ company: { id: { eq: id } } })) };
}

async function findCompanyIdsByIco(
  client: MoneyS3Client,
  ico: string,
  options: RequestOptions,
): Promise<number[]> {
  const result = await client.query<CompanyIdsResponse>(
    FIND_COMPANY_IDS_BY_ICO,
    {
      take: MAX_COMPANIES_PER_ICO,
      where: { identificationNumber: { eq: ico } },
    },
    options,
  );
  // Compare with the raw item count, not the deduplicated ids: a duplicate id
  // in a complete result must not be mistaken for truncation.
  if (result.companies.totalCount > result.companies.items.length) {
    throw new Error(
      `IČO ${ico} má v adresáři ${result.companies.totalCount} firem, filtr zvládne nejvýše ${MAX_COMPANIES_PER_ICO}. ` +
        "Zpřesni hledání jiným filtrem (číslo dokladu, datum).",
    );
  }
  return [...new Set(result.companies.items.map((c) => c.id))];
}

/**
 * Resolve an IČO to the address-book companies carrying it and return a
 * `partnerAddress` filter for `IOrderDocumentFilterInput`. A numeric IČO
 * shorter than 8 digits that finds nothing is tried once more padded with
 * leading zeros ("1234567" → "01234567"); `note` then says so.
 * `options.agendaGuid` pins the lookup to the agenda the document query will use.
 */
export async function resolvePartnerIco(
  client: MoneyS3Client,
  ico: string,
  options: RequestOptions = {},
): Promise<PartnerIcoResolution> {
  let ids = await findCompanyIdsByIco(client, ico, options);
  let usedIco = ico;
  let note: string | undefined;
  const padded = /^\d+$/.test(ico) && ico.length < ICO_LENGTH ? ico.padStart(ICO_LENGTH, "0") : undefined;
  if (ids.length === 0 && padded !== undefined) {
    ids = await findCompanyIdsByIco(client, padded, options);
    if (ids.length > 0) {
      usedIco = padded;
      note = `Firma s IČO ${ico} v adresáři není, použito IČO ${padded} (doplněné úvodní nuly).`;
    }
  }
  if (ids.length === 0) {
    const tried = padded !== undefined ? ` (ani ${padded} s doplněnými úvodními nulami)` : "";
    return {
      found: false,
      message:
        `Firma s IČO ${ico}${tried} v adresáři není. Filtr partnerIco najde jen doklady navázané na firmu z adresáře; ` +
        "doklady s partnerem bez vazby na adresář filtr partnera nenajde (ani partnerName) — hledej je jinými filtry " +
        "(číslo dokladu, datum). Firmu ověříš přes list_companies.",
    };
  }
  return { found: true, filter: companyIdsPartnerFilter(ids), companyIds: ids, ico: usedIco, note };
}

interface ScannedCompany extends PartnerCompany {
  normalizedName: string;
}

interface CompanyScanCacheEntry {
  expiresAt: number;
  companies: ScannedCompany[];
}

/** Per client (= per session) and agenda: the last address-book scan. */
const companyScanCache = new WeakMap<MoneyS3Client, Map<string, CompanyScanCacheEntry>>();

/** Bumped by clearCompanyScanCache() to invalidate every client's entries (a WeakMap cannot be cleared). */
let cacheGeneration = 0;

/** Drop cached address-book scans of one client, or of all clients. */
export function clearCompanyScanCache(client?: MoneyS3Client): void {
  if (client) companyScanCache.delete(client);
  else cacheGeneration++;
}

/** Read the whole address book (id, IČO, name), reusing a scan younger than COMPANY_SCAN_CACHE_TTL_MS. */
async function scanCompanies(client: MoneyS3Client, options: RequestOptions): Promise<ScannedCompany[]> {
  const key = `${cacheGeneration}:${options.agendaGuid ?? ""}`;
  let perClient = companyScanCache.get(client);
  const cached = perClient?.get(key);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.companies;

  const companies: ScannedCompany[] = [];
  let skip = 0;
  for (;;) {
    const result = await client.query<CompanyScanResponse>(
      SCAN_COMPANY_NAMES,
      { skip, take: COMPANY_SCAN_PAGE_SIZE, order: [{ id: "ASC" }] },
      options,
    );
    const { totalCount, items } = result.companies;
    if (totalCount > MAX_COMPANY_SCAN) {
      throw new Error(
        `Adresář má ${totalCount} firem, hledání podle části názvu (partnerName) projde nejvýše ${MAX_COMPANY_SCAN}. ` +
          "Použij partnerIco, nebo zjisti firmu přes list_companies.",
      );
    }
    for (const c of items) {
      const name = c.businessAddress?.name ?? "";
      if (!name) continue;
      companies.push({
        id: c.id,
        name,
        identificationNumber: c.identificationNumber ?? null,
        normalizedName: normalizePartnerName(name),
      });
    }
    skip += items.length;
    if (items.length === 0 || skip >= totalCount) break;
  }

  if (!perClient) {
    perClient = new Map();
    companyScanCache.set(client, perClient);
  }
  // Drop expired entries (other agendas, older generations) before storing.
  for (const [k, entry] of perClient) if (entry.expiresAt <= now || !k.startsWith(`${cacheGeneration}:`)) perClient.delete(k);
  perClient.set(key, { expiresAt: now + COMPANY_SCAN_CACHE_TTL_MS, companies });
  return companies;
}

export interface ResolvePartnerNameOptions {
  /**
   * Company IDs already selected by partnerIco: the name is matched only
   * among them, and the MAX_COMPANIES_PER_NAME limit applies to the
   * intersection.
   */
  restrictToIds?: ReadonlySet<number>;
  /** The IČO behind restrictToIds, for messages. */
  ico?: string;
}

/**
 * Resolve part of a partner name to the address-book companies whose
 * business-address name contains it (case- and diacritics-insensitive) and
 * return a `partnerAddress` filter for `IOrderDocumentFilterInput`.
 *
 * The API cannot filter companies by part of the name, so the address book is
 * read in pages of COMPANY_SCAN_PAGE_SIZE (bounded by MAX_COMPANY_SCAN) and
 * matched here; the scan is reused for COMPANY_SCAN_CACHE_TTL_MS per client
 * and agenda. With `restrict.restrictToIds` (companies of partnerIco) only
 * those companies are matched. More than MAX_COMPANIES_PER_NAME matches (after
 * the restriction) → error with examples.
 */
export async function resolvePartnerName(
  client: MoneyS3Client,
  name: string,
  options: RequestOptions = {},
  restrict: ResolvePartnerNameOptions = {},
): Promise<PartnerNameResolution> {
  const needle = normalizePartnerName(name);
  // The caller rejects a blank name; this guards direct callers too.
  if (!needle) throw new Error("Parametr partnerName je prázdný. Zadej název partnera, nebo parametr vynech.");

  const { restrictToIds, ico } = restrict;
  const matches = new Map<number, PartnerCompany>();
  for (const c of await scanCompanies(client, options)) {
    if (restrictToIds && !restrictToIds.has(c.id)) continue;
    if (c.normalizedName.includes(needle)) {
      matches.set(c.id, { id: c.id, name: c.name, identificationNumber: c.identificationNumber });
    }
  }

  const companies = [...matches.values()];
  if (companies.length === 0) {
    if (restrictToIds) {
      return {
        found: false,
        message:
          `Žádná firma z adresáře nemá zároveň IČO ${ico ?? "z partnerIco"} a v názvu „${name}“. ` +
          "Zkus partnerName vynechat nebo zkrátit, případně ověř firmu přes list_companies.",
      };
    }
    return {
      found: false,
      message:
        `Žádná firma v adresáři nemá v názvu „${name}“. Filtr partnerName hledá část názvu jen ve firmách z adresáře; ` +
        "doklady s partnerem zapsaným jen na dokladu (bez vazby na adresář) nenajde — hledej je jinými filtry " +
        "(číslo dokladu, datum). Zkus kratší část názvu, partnerIco, nebo ověř název přes list_companies.",
    };
  }
  if (companies.length > MAX_COMPANIES_PER_NAME) {
    const examples = companies.slice(0, 10).map(formatCompany).join("; ");
    const scope = restrictToIds ? ` s IČO ${ico ?? "z partnerIco"}` : "";
    const advice = restrictToIds
      ? "Zpřesni partnerName, případně hledej jiným filtrem (číslo dokladu, datum)."
      : "Zpřesni partnerName nebo použij partnerIco.";
    throw new Error(
      `Název „${name}“ odpovídá ${companies.length} firmám z adresáře${scope}, filtr zvládne nejvýše ` +
        `${MAX_COMPANIES_PER_NAME}. ${advice} Např.: ${examples}`,
    );
  }
  return { found: true, filter: companyIdsPartnerFilter(companies.map((c) => c.id)), companies };
}

/** "Name (IČO 12345678, id 42)" for messages. */
export function formatCompany(c: PartnerCompany): string {
  return c.identificationNumber ? `${c.name} (IČO ${c.identificationNumber}, id ${c.id})` : `${c.name} (id ${c.id})`;
}
