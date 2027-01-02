/**
 * Parts of a document that Money S3 replaces as a whole on update (#72, #76).
 *
 * An update mutation becomes an XML import into the existing document. Money
 * merges the header — a header field the import leaves out keeps its value —
 * but every block of the document is REPLACED by what the import carries, and
 * a block the import leaves out becomes EMPTY (verified in the TEST agenda on
 * 2026-12-15):
 *
 *  - items of an invoice: an update of the description alone deleted every item
 *    (issued and received invoices, total 0 Kč),
 *  - the VAT summary and the accounting lines of a liability: an update of the
 *    note alone set the amount to 0 and switched the document to "nezaúčtovat"
 *    (warning 37111 — the posting is cancelled without a předkontace),
 *  - the partner address: a partner name alone wiped IČO, street, billing and
 *    delivery address (#76).
 *
 * The update guard therefore reads these blocks together with the record it
 * looks up anyway and sends every block the caller did not give back from the
 * stored state, converted to the mutation's input type. A block that cannot be
 * converted without loss (a stock item, a deduction of an advance, a link to
 * another document, a field the API reads but cannot write) refuses the update
 * before anything is sent. After the import the document is read again and the
 * kept blocks are compared with their state before the write
 * (verifyReplacedBlocks), so a difference is reported instead of passing
 * silently.
 *
 * Converters list the fields of the input type explicitly (no generic copy):
 * test/replaced-blocks.test.mjs checks each against the input type in
 * write-inputs.generated.ts, so a field added to the schema is noticed.
 */

import { addToolWarning } from "./warnings.js";

/** A block cannot be kept without loss; the update is refused, nothing is sent. */
export class BlockNotPreservableError extends Error {}

/**
 * A refusal whose message stands on its own (not "Money would delete this
 * block"), e.g. a partner change Money would ignore (#76). Nothing is sent.
 */
export class BlockRefusedError extends Error {}

type Rec = Record<string, unknown>;

/** One block of a document input that Money S3 replaces as a whole. */
export interface ReplacedBlock {
  /** Field of the mutation's record input, e.g. "items". */
  field: string;
  /** Czech name for messages, e.g. "položky". */
  label: string;
  /** GraphQL selection of the stored block, appended to the lookup's record selection. */
  select: string;
  /**
   * The value to put into the record input, or undefined to leave the input as
   * built. Gets the input built from the caller's parameters and the stored
   * record. Throws BlockNotPreservableError when the stored block cannot be
   * sent back without loss.
   */
  apply: (input: Rec, stored: Rec) => unknown;
  /**
   * Comparable form of the stored block for the check after the write
   * (verifyReplacedBlocks). Only blocks whose `apply` returned a value are
   * compared. `callerInput` is the record input as built from the caller's
   * parameters (before any block was filled in), so a block merged into what
   * the caller sent (the partner, #76) compares only the parts the caller left out.
   */
  snapshot: (stored: Rec, callerInput: Rec) => unknown;
  /**
   * Input fields that change what the stored block was derived from (předkontace →
   * accounting lines, currency → prices and VAT summary). When the caller sets one
   * of them, the stored block is stale: the update is refused instead of sending
   * it back (applyReplacedBlocks).
   */
  conflictsWith?: ReadonlyArray<{ field: string; label: string }>;
  /**
   * For a block merged into what the caller sent (the partner, #76): the
   * caller's own changes that are not in the record read after the write
   * (Czech descriptions; empty = all applied).
   */
  unapplied?: (after: Rec, callerInput: Rec) => string[];
}

/** Replaced blocks of one update tool. */
export interface ReplacedBlocks {
  /** Key of the record input in the mutation variables, e.g. "issuedInvoice". */
  input: string;
  blocks: ReplacedBlock[];
}

/** What applyReplacedBlocks() did: the fields it filled in and their stored snapshots. */
export interface AppliedBlocks {
  /** field → number of entries sent back (lists) or 1 (objects). */
  preserved: Record<string, number>;
  /** field → snapshot of the stored block before the write. */
  before: Record<string, unknown>;
  labels: Record<string, string>;
  /** The record input built from the caller's parameters, before any block was filled in. */
  callerInput: Rec;
}

/** GraphQL selection of all blocks (for the lookup query). */
export function replacedBlocksSelection(spec: ReplacedBlocks): string {
  return spec.blocks.map((b) => b.select).join(" ");
}

/**
 * Fill the blocks the caller did not give from the stored record. Returns a
 * new variables object; throws BlockNotPreservableError.
 */
export function applyReplacedBlocks(
  spec: ReplacedBlocks,
  variables: Rec,
  stored: Rec,
): { variables: Rec; applied: AppliedBlocks } {
  const input = { ...((variables[spec.input] as Rec | undefined) ?? {}) };
  const callerInput = { ...input };
  const applied: AppliedBlocks = { preserved: {}, before: {}, labels: {}, callerInput };
  for (const block of spec.blocks) {
    const value = block.apply(input, stored);
    if (value === undefined) continue;
    const conflict = block.conflictsWith?.find((c) => input[c.field] !== undefined);
    if (conflict) {
      throw new BlockNotPreservableError(
        `Úprava mění ${conflict.label}, ze které Money odvozuje ${block.label} — uložené ${block.label} poslané zpět ` +
          "by k nové hodnotě neseděly a bez nich by je Money smazalo.",
      );
    }
    input[block.field] = value;
    applied.preserved[block.field] = Array.isArray(value) ? value.length : 1;
    applied.before[block.field] = block.snapshot(stored, callerInput);
    applied.labels[block.field] = block.label;
  }
  return { variables: { ...variables, [spec.input]: input }, applied };
}

/** The caller's changes of merged blocks that Money did not apply (see ReplacedBlock.unapplied). */
export function unappliedChanges(spec: ReplacedBlocks, applied: AppliedBlocks, after: Rec): string[] {
  const out: string[] = [];
  for (const block of spec.blocks) {
    if (!(block.field in applied.before) || !block.unapplied) continue;
    out.push(...block.unapplied(after, applied.callerInput));
  }
  return out;
}

/**
 * Compare the kept blocks with the record read after the write. Returns the
 * Czech description of every difference (empty = all kept).
 */
export function compareReplacedBlocks(spec: ReplacedBlocks, applied: AppliedBlocks, after: Rec): string[] {
  const differences: string[] = [];
  for (const block of spec.blocks) {
    if (!(block.field in applied.before)) continue;
    let now: unknown;
    try {
      now = block.snapshot(after, applied.callerInput);
    } catch (error) {
      // The document after the write holds something the converter refuses (e.g. lines Money regenerated).
      now = `(nelze porovnat: ${error instanceof Error ? error.message : String(error)})`;
    }
    if (!sameValue(applied.before[block.field], now)) {
      differences.push(
        `${block.label} (${block.field}): před zápisem ${JSON.stringify(applied.before[block.field])}, po zápisu ${JSON.stringify(now)}`,
      );
    }
  }
  return differences;
}

/** Deep equality; numbers equal within 0.005 (Money rounds stored decimals). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.005;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameValue(x, b[i]));
  }
  if (isRec(a) && isRec(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) if (!sameValue(a[key], b[key])) return false;
    return true;
  }
  return a === b;
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Money's "no date" placeholder. */
const NO_DATE = "0001-01-01";

/** A string worth sending (non-empty). */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function date(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" && !value.startsWith(NO_DATE) ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** A number other than 0 (0 is the default of the optional numeric fields). */
function nonZero(value: unknown): number | undefined {
  return typeof value === "number" && value !== 0 ? value : undefined;
}

/** `true` only (false is the default of the optional flags). */
function flag(value: unknown): true | undefined {
  return value === true ? true : undefined;
}

/** An enum value other than the given default. */
function enumValue(value: unknown, defaultValue: string): string | undefined {
  return typeof value === "string" && value !== "" && value !== defaultValue ? value : undefined;
}

/** `{ <key>: value }` reference from a stored codebook record, e.g. centre { shortCut }. */
function ref(stored: unknown, key = "shortCut"): Rec | undefined {
  if (!isRec(stored)) return undefined;
  const value = text(stored[key]);
  return value === undefined ? undefined : { [key]: value };
}

/**
 * Předkontace of an item/document: read as { accountAssignmentAcc { shortCut },
 * accountAssignmentTr { shortCut } }, written as { shortCut }. Both filled with
 * different shortcuts cannot be written back as one.
 */
function accountAssignmentRef(stored: unknown, where: string): Rec | undefined {
  if (!isRec(stored)) return undefined;
  const acc = isRec(stored.accountAssignmentAcc) ? text(stored.accountAssignmentAcc.shortCut) : undefined;
  const tr = isRec(stored.accountAssignmentTr) ? text(stored.accountAssignmentTr.shortCut) : undefined;
  if (acc !== undefined && tr !== undefined && acc !== tr) {
    throw new BlockNotPreservableError(
      `${where} má předkontaci pro podvojné účetnictví (${acc}) a jinou pro daňovou evidenci (${tr}) — ` +
        "update umí zapsat jen jednu.",
    );
  }
  const shortCut = acc ?? tr;
  return shortCut === undefined ? undefined : { shortCut };
}

/** Company reference from a stored company record (by GUID). */
function companyRef(stored: unknown, where: string): Rec | undefined {
  if (!isRec(stored)) return undefined;
  const guid = text(stored.guid);
  if (guid === undefined) {
    throw new BlockNotPreservableError(`${where} odkazuje na firmu bez GUID — odkaz nejde zapsat zpět.`);
  }
  return { guid };
}

/** Drop undefined values. */
function clean(record: Rec): Rec {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
}

function list(stored: Rec, field: string): Rec[] {
  const value = stored[field];
  return Array.isArray(value) ? value.filter(isRec) : [];
}

/** Item order is compared, the sequence numbers themselves not (Money may renumber them). */
function withoutSequence(items: Rec[]): Rec[] {
  return items.map(({ sequence, ...rest }) => (void sequence, rest));
}

const CURRENCY = { field: "currency", label: "měnu nebo kurz" };
const ACCOUNT_ASSIGNMENT_CHANGE = { field: "accountAssignment", label: "předkontaci" };
const VAT_CLASSIFICATION_CHANGE = { field: "vatClassification", label: "členění DPH" };

const BLOCK_LABELS: Record<string, string> = {
  userFields: "uživatelská pole",
  paymentMeans: "platební prostředky",
};

/**
 * Blocks whose behaviour on update is not verified yet (#72): a document that
 * has any of them is refused unless the caller sends the block. Attachments are
 * not among them — a received invoice with an attached PDF kept it (TEST agenda,
 * 2026-12-15), like payments, flag links and links to other documents.
 */
function unverifiedListBlocks(fields: string[]): ReplacedBlock[] {
  return fields.map((field) => ({
    field,
    label: BLOCK_LABELS[field] ?? field,
    select: `${field} { __typename }`,
    apply: (input: Rec, stored: Rec) => {
      if (input[field] !== undefined) return undefined;
      requireEmpty(
        list(stored, field).length > 0,
        `Doklad má ${BLOCK_LABELS[field] ?? field} (${field}). Zda je Money při úpravě zachová, zatím není ověřené ` +
          "a update je neumí poslat zpět.",
      );
      return undefined;
    },
    snapshot: () => undefined,
  }));
}

function bySequence(items: Rec[]): Rec[] {
  return [...items].sort((a, b) => (num(a.sequence) ?? 0) - (num(b.sequence) ?? 0));
}

/** Refuse when a stored read-only part is filled (it would be lost). */
function requireEmpty(condition: boolean, message: string): void {
  if (condition) throw new BlockNotPreservableError(message);
}

const REF = "{ shortCut }";
const ACCOUNT_ASSIGNMENT = "accountAssignment { accountAssignmentAcc { shortCut } accountAssignmentTr { shortCut } }";

// ---------------------------------------------------------------------------
// Invoice items (IssuedInvoiceItemInput / ReceivedInvoiceItemInput)
// ---------------------------------------------------------------------------

const INVOICE_ITEM_FIELDS =
  "type description note amount vatRate unitPriceHc unitPrice priceType discountPercentage sequence " +
  `operation ${REF} vatClassification ${REF} centre ${REF} jobOrder ${REF} ${ACCOUNT_ASSIGNMENT} ` +
  "vatSpecialRegime vatRateSpecialRegime stockItem { __typename } amountUnit catalogue isDeposit isTaxed " +
  "warrantyType warranty isInverse barCode shortCut plu weight dateOfDepositTax serialNumber dateOfExpiration " +
  "reverseChargeCode { code } isCosts isUserPrice isNotDepositRateDifference docIdDepositRateDifference transactionType " +
  "countryOfOrigin { code }";

/** Issued invoices also have the supplier and purchase date (used goods), and the deduction of an advance. */
const ISSUED_INVOICE_ITEM_FIELDS = `${INVOICE_ITEM_FIELDS} dateOfPurchase supplier { guid } depositItem { depositDocumentId }`;

function invoiceItemInput(item: Rec, index: number, issued: boolean): Rec {
  const where = `Položka ${index + 1} (${JSON.stringify(item.description ?? "")})`;
  requireEmpty(item.type !== "NORMAL", `${where} je skladová (typ ${String(item.type)}) — vazbu na zásobu update neumí zapsat zpět.`);
  requireEmpty(item.stockItem !== null && item.stockItem !== undefined, `${where} je vázaná na skladovou zásobu.`);
  requireEmpty(isRec(item.depositItem), `${where} je odpočet zálohy (vazba na zálohový doklad) — tu update neumí zapsat zpět.`);
  requireEmpty(
    (num(item.docIdDepositRateDifference) ?? 0) !== 0 || item.isNotDepositRateDifference === true,
    `${where} má vazbu na kurzový rozdíl zálohy.`,
  );
  requireEmpty(item.isCosts === true, `${where} je označená jako náklad (isCosts) — příznak update neumí zapsat zpět.`);
  requireEmpty(text(item.transactionType) !== undefined, `${where} má kód transakce Intrastat (${String(item.transactionType)}) — ten update neumí zapsat zpět.`);
  requireEmpty(isRec(item.countryOfOrigin), `${where} má zemi původu — tu update neumí zapsat zpět.`);
  requireEmpty(item.isUserPrice === true, `${where} má uživatelskou cenu (isUserPrice) — příznak update neumí zapsat zpět.`);
  return clean({
    description: text(item.description),
    note: text(item.note),
    amount: num(item.amount),
    vatRate: num(item.vatRate),
    unitPriceHc: num(item.unitPriceHc),
    priceType: text(item.priceType),
    discountPercentage: nonZero(item.discountPercentage),
    operation: ref(item.operation),
    sequence: num(item.sequence),
    vatClassification: ref(item.vatClassification),
    centre: ref(item.centre),
    jobOrder: ref(item.jobOrder),
    accountAssignment: accountAssignmentRef(item.accountAssignment, where),
    unitPrice: nonZero(item.unitPrice),
    vatSpecialRegime: enumValue(item.vatSpecialRegime, "UNDEFINED"),
    vatRateSpecialRegime: nonZero(item.vatRateSpecialRegime),
    amountUnit: text(item.amountUnit),
    catalogue: text(item.catalogue),
    isDeposit: flag(item.isDeposit),
    isTaxed: flag(item.isTaxed),
    warrantyType: enumValue(item.warrantyType, "UNDEFINED"),
    warranty: nonZero(item.warranty),
    isInverse: flag(item.isInverse),
    barCode: text(item.barCode),
    shortCut: text(item.shortCut),
    plu: text(item.plu),
    weight: nonZero(item.weight),
    dateOfDepositTax: date(item.dateOfDepositTax),
    serialNumber: text(item.serialNumber),
    dateOfExpiration: date(item.dateOfExpiration),
    reverseChargeCode: ref(item.reverseChargeCode, "code"),
    ...(issued
      ? { dateOfPurchase: date(item.dateOfPurchase), supplier: companyRef(item.supplier, where) }
      : {}),
  });
}

/**
 * Invoice header blocks (#72): items, or — for an invoice without items (common
 * for received invoices entered as a VAT summary only) — the VAT summary.
 */
// ---------------------------------------------------------------------------
// Partner of a document (#76)
// ---------------------------------------------------------------------------
//
// Verified 2026-12-15 (agenda 019, FV MCPT76FV1): Money takes the partner block
// (CompanyInput) of a document update as a whole. `partnerAddress: { businessAddress:
// { name } }` alone emptied the IČO, DIČ, street, municipality, postal code, the
// billing address and the document's delivery address (final recipient); the link
// to the address-book company stayed. Sending the full stored partner back restored
// everything. The billing address cannot be written through the API (Money always
// copies the business address there), neither can contact persons (`contact` is
// ignored). The delivery address is written as `deliveryAddress: { deliveryAddress: { … } }`.

const DOCUMENT_ADDRESS = "{ name street municipality postalCode country }";
const ADDRESS_PARTS = ["name", "street", "municipality", "postalCode", "country"] as const;

/** A stored IDocumentAddress as AddressInput (only the parts that have a value). */
function addressInput(address: Rec): Rec {
  return clean({
    name: text(address.name),
    street: text(address.street),
    municipality: text(address.municipality),
    municipalityPostalCode: text(address.postalCode) ? { postalCode: text(address.postalCode) } : undefined,
    countryName: text(address.country),
  });
}

/** Comparable form of a stored address (every part, "" for none). */
function addressSnapshot(address: unknown): Rec {
  const a = isRec(address) ? address : {};
  return Object.fromEntries(ADDRESS_PARTS.map((part) => [part, typeof a[part] === "string" ? (a[part] as string).trim() : ""]));
}

function isBlankAddress(address: unknown): boolean {
  return Object.values(addressSnapshot(address)).every((v) => v === "");
}

/** Which business-address parts the caller's AddressInput sets (postal code / country by their input names). */
function setAddressParts(businessAddress: unknown): Set<string> {
  const b = isRec(businessAddress) ? businessAddress : {};
  const parts = new Set<string>();
  for (const part of ["name", "street", "municipality"]) if (b[part] !== undefined) parts.add(part);
  if (b.municipalityPostalCode !== undefined) parts.add("postalCode");
  if (b.countryName !== undefined || b.country !== undefined) parts.add("country");
  return parts;
}

/**
 * True when the caller replaces the partner instead of correcting it: a link to
 * an address-book company (`guid`) or another IČO than the stored one (also an
 * IČO for a partner without one). Then the stored partner must not be merged
 * in (it belongs to someone else) and the caller sends the whole new partner.
 */
function replacesPartner(given: Rec, stored: Rec): boolean {
  if (given.guid !== undefined) return true;
  // Adding an IČO to a partner without one also picks a partner (Money fills it from the address book).
  const storedIco = text(stored.identificationNumber)?.trim() ?? "";
  return given.identificationNumber !== undefined && String(given.identificationNumber).trim() !== storedIco;
}

/** Selection of the stored partner; `bank` for invoices (InvoicingPartnerAddress has bankAccount). */
function partnerSelect(bank: boolean): string {
  return (
    `partnerAddress { identificationNumber vatIdentificationNumber vatIdentificationNumberSk contactPersonName ` +
    `businessAddress ${DOCUMENT_ADDRESS} billingAddress ${DOCUMENT_ADDRESS} company { identificationNumber }` +
    `${bank ? " bankAccount { accountNumber }" : ""} }`
  );
}

/** IČO / DIČ fields merged from the stored partner (SK DIČ is stripped on CZ agendas). */
const PARTNER_ID_FIELDS = ["identificationNumber", "vatIdentificationNumber", "vatIdentificationNumberSk"] as const;

/** The caller's partner values as comparable parts: field → requested value. */
function requestedPartnerParts(given: Rec): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of ["identificationNumber", "vatIdentificationNumber"]) {
    if (given[field] !== undefined) out[field] = String(given[field]).trim();
  }
  const b = isRec(given.businessAddress) ? given.businessAddress : {};
  for (const part of ["name", "street", "municipality"]) if (b[part] !== undefined) out[part] = String(b[part]).trim();
  if (isRec(b.municipalityPostalCode) && b.municipalityPostalCode.postalCode !== undefined) {
    out.postalCode = String(b.municipalityPostalCode.postalCode).trim();
  }
  if (b.countryName !== undefined) out.country = String(b.countryName).trim();
  return out;
}

const PARTNER_PART_LABELS: Record<string, string> = {
  identificationNumber: "IČO", vatIdentificationNumber: "DIČ", name: "název", street: "ulice",
  municipality: "obec", postalCode: "PSČ", country: "země",
};

function partnerBlock(bank: boolean): ReplacedBlock {
  return {
    field: "partnerAddress",
    label: "partner dokladu",
    select: partnerSelect(bank),
    apply: (input, stored) => {
      const given = input.partnerAddress;
      if (!isRec(given)) return undefined;
      const partner = isRec(stored.partnerAddress) ? stored.partnerAddress : {};
      if (replacesPartner(given, partner)) return undefined;
      const contact = text(partner.contactPersonName);
      if (contact !== undefined) {
        throw new BlockNotPreservableError(
          `Doklad má u partnera kontaktní osobu (${JSON.stringify(contact)}), kterou API neumí zapsat zpět — Money by ji ` +
            "při úpravě partnera smazalo.",
        );
      }
      const business = isRec(partner.businessAddress) ? partner.businessAddress : {};
      const billing = partner.billingAddress;
      if (!isBlankAddress(billing) && !sameValue(addressSnapshot(billing), addressSnapshot(business))) {
        throw new BlockNotPreservableError(
          "Doklad má fakturační adresu partnera odlišnou od obchodní — Money ji při úpravě partnera nahradí obchodní " +
            "adresou (vlastní fakturační adresu API zapsat neumí).",
        );
      }
      // Verified 2026-12-15: when the IČO matches an address-book company, Money fills the
      // partner from the company card and ignores the name / address / DIČ sent. A document
      // linked to the company with its IČO therefore cannot get another name or address.
      const storedIco = text(partner.identificationNumber)?.trim();
      const linkedIco = isRec(partner.company) ? text(partner.company.identificationNumber)?.trim() : undefined;
      const storedParts: Record<string, string> = {
        ...addressSnapshot(partner.businessAddress),
        vatIdentificationNumber: text(partner.vatIdentificationNumber)?.trim() ?? "",
      };
      // Only real changes count: a get_* copy sending the stored values is fine.
      const changes = Object.entries(requestedPartnerParts(given))
        .filter(([field, value]) => field !== "identificationNumber" && storedParts[field] !== value);
      if (storedIco !== undefined && linkedIco === storedIco && changes.length > 0) {
        throw new BlockRefusedError(
          `Partner dokladu je firma z adresáře s IČO ${storedIco}: Money při zápisu převezme název, adresu i DIČ ` +
            `z adresáře a změnu (${changes.map(([f]) => PARTNER_PART_LABELS[f] ?? f).join(", ")}) by ignorovalo. ` +
            "Změň údaje firmy přes update_company (do existujících dokladů se samy nepropíší), nebo dokladu přiřaď " +
            "jiného partnera (partnerAddress.guid / jiné IČO).",
        );
      }
      const merged: Rec = { ...given };
      for (const field of PARTNER_ID_FIELDS) {
        if (merged[field] === undefined && text(partner[field]) !== undefined) merged[field] = text(partner[field]);
      }
      const set = setAddressParts(given.businessAddress);
      const storedAddress = addressInput(business);
      const address: Rec = { ...(isRec(given.businessAddress) ? given.businessAddress : {}) };
      for (const [part, inputField] of [
        ["name", "name"], ["street", "street"], ["municipality", "municipality"],
        ["postalCode", "municipalityPostalCode"], ["country", "countryName"],
      ] as const) {
        if (!set.has(part) && storedAddress[inputField] !== undefined) address[inputField] = storedAddress[inputField];
      }
      if (Object.keys(address).length > 0) merged.businessAddress = address;
      return merged;
    },
    // The parts the caller left out must stay as they were (billing is derived by Money).
    snapshot: (stored, callerInput) => {
      const given = isRec(callerInput.partnerAddress) ? callerInput.partnerAddress : {};
      const partner = isRec(stored.partnerAddress) ? stored.partnerAddress : {};
      const set = setAddressParts(given.businessAddress);
      const out: Rec = {};
      for (const field of PARTNER_ID_FIELDS) {
        if (given[field] === undefined) out[field] = text(partner[field]) ?? "";
      }
      const address = addressSnapshot(partner.businessAddress);
      for (const part of ADDRESS_PARTS) if (!set.has(part)) out[part] = address[part];
      // Not written by the server (the API keeps a document's bank account only with an
      // address-book link), but it must not be lost unnoticed: compared after the write.
      if (bank && given.accountNumber === undefined) {
        out.bankAccount = isRec(partner.bankAccount) ? (text(partner.bankAccount.accountNumber) ?? "") : "";
      }
      return out;
    },
    unapplied: (after, callerInput) => {
      const given = isRec(callerInput.partnerAddress) ? callerInput.partnerAddress : {};
      const partner = isRec(after.partnerAddress) ? after.partnerAddress : {};
      const address = addressSnapshot(partner.businessAddress);
      const now: Record<string, string> = {
        ...address,
        identificationNumber: text(partner.identificationNumber)?.trim() ?? "",
        vatIdentificationNumber: text(partner.vatIdentificationNumber)?.trim() ?? "",
      };
      return Object.entries(requestedPartnerParts(given))
        .filter(([field, value]) => now[field] !== value)
        .map(([field, value]) => `partner – ${PARTNER_PART_LABELS[field] ?? field}: požadováno ${JSON.stringify(value)}, v Money je ${JSON.stringify(now[field])}`);
    },
  };
}

/** Delivery address (final recipient) of an issued document, wiped by a partner update (#76). */
function deliveryAddressBlock(): ReplacedBlock {
  return {
    field: "deliveryAddress",
    label: "adresa konečného příjemce",
    select: `deliveryAddress { contactPersonName address ${DOCUMENT_ADDRESS} }`,
    apply: (input, stored) => {
      if (!isRec(input.partnerAddress) || input.deliveryAddress !== undefined) return undefined;
      // Kept also when the partner is replaced (guid / another IČO): Money would wipe it
      // silently; the final recipient is changed explicitly, never as a side effect.
      const delivery = isRec(stored.deliveryAddress) ? stored.deliveryAddress : {};
      const contact = text(delivery.contactPersonName);
      const replacing = replacesPartner(input.partnerAddress, isRec(stored.partnerAddress) ? stored.partnerAddress : {});
      if (contact !== undefined && replacing) {
        // A new partner is an explicit change: do not block it, but say what Money drops.
        addToolWarning(
          `Doklad měl u konečného příjemce kontaktní osobu (${JSON.stringify(contact)}); API ji neumí zapsat zpět, ` +
            "takže ji Money se změnou partnera smaže. Doplň ji případně přímo v Money.",
        );
      } else if (contact !== undefined) {
        throw new BlockNotPreservableError(
          `Doklad má u konečného příjemce kontaktní osobu (${JSON.stringify(contact)}), kterou API neumí zapsat zpět — ` +
            "Money by ji při úpravě partnera smazalo.",
        );
      }
      if (isBlankAddress(delivery.address)) return undefined;
      return { deliveryAddress: addressInput(delivery.address as Rec) };
    },
    snapshot: (stored) => addressSnapshot(isRec(stored.deliveryAddress) ? stored.deliveryAddress.address : undefined),
  };
}

/** Partner blocks of a document update: the partner, and for issued documents / orders the delivery address. */
export function partnerBlocks(options: { delivery: boolean; bank?: boolean }): ReplacedBlock[] {
  const partner = partnerBlock(options.bank ?? false);
  return options.delivery ? [partner, deliveryAddressBlock()] : [partner];
}

/**
 * Header fields Money S3 changes on an invoice that has a stock item (verified
 * 2026-12-17, TEST agenda 019, #24): the import reports "Opravovaný nebo
 * importovaný doklad obsahuje skladové položky … došlo k aktualizaci pouze
 * vybraných údajů na hlavičce" — items, stock movements, dates, symbols,
 * the partner and the order number stayed as they were. `guid` /
 * `documentNumber` are the keys the update pairs by.
 */
export const INVOICE_STOCK_UPDATABLE_FIELDS = {
  issued: ["guid", "documentNumber", "description", "invoiceTextBeforePrices", "invoiceTextBehindPrices"],
  received: ["guid", "documentNumber", "description", "note"],
} as const;

/** Does the stored invoice have an item linked to a stock (type other than NORMAL, or a stockItem)? */
function invoiceHasStockItem(stored: Rec): boolean {
  return list(stored, "items").some((item) => (item.type !== undefined && item.type !== "NORMAL") || isRec(item.stockItem));
}

/**
 * Items of an invoice with a stock item (#24): Money keeps them and changes
 * only INVOICE_STOCK_UPDATABLE_FIELDS — items or any other field in the call
 * are refused (they would be ignored), nothing is sent back. Without a stock
 * item the stored items are sent back as before (#72).
 */
function stockAwareInvoiceItems(kind: "issued" | "received", block: ReplacedBlock): ReplacedBlock {
  return {
    ...block,
    apply: (input, stored) => {
      if (!invoiceHasStockItem(stored)) return block.apply(input, stored);
      if (input.items !== undefined) {
        throw new BlockRefusedError(
          "Faktura má skladové položky a Money S3 její položky při opravě nemění (ověřeno) — zadané položky by se " +
            "neprojevily. Parametr items vynech; položky uprav přímo v Money.",
        );
      }
      const allowed = new Set<string>(INVOICE_STOCK_UPDATABLE_FIELDS[kind]);
      const ignored = Object.keys(input).filter((key) => !allowed.has(key) && input[key] !== undefined);
      if (ignored.length > 0) {
        const what = kind === "issued" ? "popis a texty před a za položkami" : "popis a poznámku";
        throw new BlockRefusedError(
          `Faktura má skladové položky a Money S3 u ní při opravě mění jen ${what} (ověřeno) — ` +
            `${ignored.join(", ")} by se neprojevilo. Tyto údaje uprav přímo v Money.`,
        );
      }
      return undefined;
    },
  };
}

/** A block left out for an invoice with a stock item (Money does not touch it). */
function unlessStockInvoice(block: ReplacedBlock): ReplacedBlock {
  return { ...block, apply: (input, stored) => (invoiceHasStockItem(stored) ? undefined : block.apply(input, stored)) };
}

export function invoiceBlocks(kind: "issued" | "received"): ReplacedBlock[] {
  return plainInvoiceBlocks(kind).map((b) => (b.field === "items" ? stockAwareInvoiceItems(kind, b) : unlessStockInvoice(b)));
}

function plainInvoiceBlocks(kind: "issued" | "received"): ReplacedBlock[] {
  const issued = kind === "issued";
  const itemFields = issued ? ISSUED_INVOICE_ITEM_FIELDS : INVOICE_ITEM_FIELDS;
  return [
    ...partnerBlocks({ delivery: issued, bank: true }),
    {
      field: "items",
      label: "položky",
      select: `items { ${itemFields} }`,
      apply: (input, stored) => {
        if (input.items !== undefined) return undefined;
        const items = bySequence(list(stored, "items"));
        if (items.length === 0) return undefined;
        return items.map((item, i) => invoiceItemInput(item, i, issued));
      },
      snapshot: (stored) => withoutSequence(bySequence(list(stored, "items")).map((item, i) => invoiceItemInput(item, i, issued))),
      conflictsWith: [CURRENCY],
    },
    ...vatSummaryBlocks({ onlyWithout: "items", conflictsWith: [CURRENCY] }),
    proformaItemsBlock(),
    ...unverifiedListBlocks(issued ? ["userFields", "paymentMeans"] : ["userFields"]),
  ];
}

/** Advance invoices' proforma items (deductions) — readable only as a list we cannot rebuild. */
function proformaItemsBlock(): ReplacedBlock {
  return {
    field: "proformaItems",
    label: "zálohové položky",
    select: "proformaItems { __typename }",
    apply: (input, stored) => {
      if (input.proformaItems !== undefined) return undefined;
      requireEmpty(
        list(stored, "proformaItems").length > 0,
        "Faktura má zálohové (proforma) položky — update je neumí zapsat zpět a Money by je smazalo.",
      );
      return undefined;
    },
    snapshot: () => undefined,
  };
}

// ---------------------------------------------------------------------------
// VAT summary (VatRateSummaryInput)
// ---------------------------------------------------------------------------

const VAT_SUMMARY = "{ vatRate totalWithoutVat totalVat }";

function vatSummaryInput(stored: Rec, field: string): Rec[] {
  return list(stored, field)
    .map((row) => clean({ vatRate: num(row.vatRate), totalWithoutVat: num(row.totalWithoutVat), totalVat: num(row.totalVat) }))
    .sort((a, b) => (num(a.vatRate) ?? 0) - (num(b.vatRate) ?? 0));
}

const isZeroSummary = (rows: Rec[]): boolean =>
  rows.every((row) => (num(row.totalWithoutVat) ?? 0) === 0 && (num(row.totalVat) ?? 0) === 0);

/**
 * vatRateSummaryHc (domestic currency) and vatRateSummary (document currency).
 * With `onlyWithout` (invoices: "items") the summary is kept only when the
 * document has no such list — with items Money recalculates it from them.
 */
function vatSummaryBlocks(
  options: { onlyWithout?: string; conflictsWith?: ReplacedBlock["conflictsWith"] } = {},
): ReplacedBlock[] {
  return (["vatRateSummaryHc", "vatRateSummary"] as const).map((field) => ({
    field,
    label: field === "vatRateSummaryHc" ? "souhrn DPH v domácí měně" : "souhrn DPH v měně dokladu",
    select: `${field} ${VAT_SUMMARY}`,
    apply: (input: Rec, stored: Rec) => {
      if (input[field] !== undefined) return undefined;
      const without = options.onlyWithout;
      if (without !== undefined && (input[without] !== undefined || list(stored, without).length > 0)) return undefined;
      const rows = vatSummaryInput(stored, field);
      return rows.length === 0 || isZeroSummary(rows) ? undefined : rows;
    },
    snapshot: (stored: Rec) => vatSummaryInput(stored, field),
    conflictsWith: options.conflictsWith,
  }));
}

// ---------------------------------------------------------------------------
// Accounting lines (…AccountingItemAccInput / AccountingItemTrInput)
// ---------------------------------------------------------------------------

const ACCOUNTING_ITEM_ACC =
  "description amount pairingSymbol identificationNumber note priceType vatRate " +
  `accountDebits { account } accountCredits { account } centre ${REF} jobOrder ${REF} operation ${REF} company { guid }`;

const ACCOUNTING_ITEM_TR =
  "description amount variableSymbol identificationNumber note priceType vatRate " +
  `accountMovement ${REF} centre ${REF} jobOrder ${REF} operation ${REF} company { guid }`;

function accountingItemAccInput(item: Rec, index: number): Rec {
  const where = `Účetní položka ${index + 1} (${JSON.stringify(item.description ?? "")})`;
  if (text(item.description) === undefined) {
    throw new BlockNotPreservableError(`${where} nemá popis, který Money u zápisu vyžaduje.`);
  }
  return clean({
    description: text(item.description),
    accountDebits: ref(item.accountDebits, "account"),
    accountCredits: ref(item.accountCredits, "account"),
    amount: num(item.amount),
    centre: ref(item.centre),
    jobOrder: ref(item.jobOrder),
    operation: ref(item.operation),
    pairingSymbol: text(item.pairingSymbol),
    identificationNumber: text(item.identificationNumber),
    note: text(item.note),
    priceType: text(item.priceType),
    vatRate: num(item.vatRate),
    company: companyRef(item.company, where),
  });
}

function accountingItemTrInput(item: Rec, index: number): Rec {
  const where = `Položka daňové evidence ${index + 1} (${JSON.stringify(item.description ?? "")})`;
  if (text(item.description) === undefined) {
    throw new BlockNotPreservableError(`${where} nemá popis, který Money u zápisu vyžaduje.`);
  }
  return clean({
    description: text(item.description),
    accountMovement: ref(item.accountMovement),
    amount: num(item.amount),
    centre: ref(item.centre),
    jobOrder: ref(item.jobOrder),
    operation: ref(item.operation),
    variableSymbol: text(item.variableSymbol),
    identificationNumber: text(item.identificationNumber),
    note: text(item.note),
    priceType: text(item.priceType),
    vatRate: num(item.vatRate),
    company: companyRef(item.company, where),
  });
}

function accountingBlock(field: "accountingItemsAcc" | "accountingItemsTr"): ReplacedBlock {
  const acc = field === "accountingItemsAcc";
  const convert = (stored: Rec): Rec[] =>
    list(stored, field).map((item, i) => (acc ? accountingItemAccInput(item, i) : accountingItemTrInput(item, i)));
  return {
    field,
    label: acc ? "účetní položky (rozúčtování)" : "položky daňové evidence",
    select: `${field} { ${acc ? ACCOUNTING_ITEM_ACC : ACCOUNTING_ITEM_TR} }`,
    apply: (input, stored) => {
      if (input[field] !== undefined) return undefined;
      const rows = convert(stored);
      return rows.length === 0 ? undefined : rows;
    },
    snapshot: convert,
    conflictsWith: [ACCOUNT_ASSIGNMENT_CHANGE, VAT_CLASSIFICATION_CHANGE],
  };
}

/** A block the API reads but the update input cannot write: it must be empty, or Money would lose it. */
function readOnlyListBlock(field: string, label: string): ReplacedBlock {
  return {
    field,
    label,
    select: `${field} { __typename }`,
    apply: (_input, stored) => {
      requireEmpty(
        list(stored, field).length > 0,
        `Doklad má ${label} (${field}), které update neumí zapsat zpět — Money by je při úpravě smazalo.`,
      );
      return undefined;
    },
    snapshot: () => undefined,
  };
}

/**
 * `isNotAccounting` of the stored document, sent back unless the caller sets
 * it: Money switches a document to "nezaúčtovat" when the import leaves the
 * posting out (warning 37111) — kept together with the accounting lines.
 */
function notAccountingFlag(): ReplacedBlock {
  return {
    field: "isNotAccounting",
    label: "příznak nezaúčtovat",
    select: "isNotAccounting",
    // A new předkontace lets Money decide the posting itself: the stored flag is not sent then.
    apply: (input, stored) =>
      input.isNotAccounting !== undefined || input.accountAssignment !== undefined || typeof stored.isNotAccounting !== "boolean"
        ? undefined
        : stored.isNotAccounting,
    snapshot: (stored) => stored.isNotAccounting,
  };
}

// ---------------------------------------------------------------------------
// Cash voucher normal items (NormalItemInput)
// ---------------------------------------------------------------------------

const NORMAL_ITEM =
  "sequence description unitPriceHc unitPrice priceType vatRate amountUnit amount note reverseChargeRange " +
  `${ACCOUNT_ASSIGNMENT} vatClassification ${REF} centre ${REF} jobOrder ${REF} operation ${REF} reverseChargeCode`;

function normalItemInput(item: Rec, index: number): Rec {
  const where = `Položka ${index + 1} (${JSON.stringify(item.description ?? "")})`;
  if (text(item.description) === undefined) {
    throw new BlockNotPreservableError(`${where} nemá popis, který Money u zápisu vyžaduje.`);
  }
  // CashVoucherNormalItemType.reverseChargeCode is the code itself (String).
  const reverseCharge = text(item.reverseChargeCode);
  return clean({
    sequence: num(item.sequence),
    description: text(item.description),
    unitPriceHc: num(item.unitPriceHc),
    unitPrice: nonZero(item.unitPrice),
    priceType: text(item.priceType),
    vatRate: num(item.vatRate),
    amountUnit: text(item.amountUnit),
    amount: num(item.amount),
    accountAssignment: accountAssignmentRef(item.accountAssignment, where),
    vatClassification: ref(item.vatClassification),
    centre: ref(item.centre),
    jobOrder: ref(item.jobOrder),
    operation: ref(item.operation),
    note: text(item.note),
    reverseChargeCode: reverseCharge === undefined ? undefined : { code: reverseCharge },
    reverseChargeRange: nonZero(item.reverseChargeRange),
  });
}

function cashVoucherItemsBlock(): ReplacedBlock {
  const convert = (stored: Rec): Rec[] => bySequence(list(stored, "normalItems")).map(normalItemInput);
  return {
    field: "normalItems",
    label: "položky",
    select: `normalItems { ${NORMAL_ITEM} }`,
    apply: (input, stored) => {
      if (input.normalItems !== undefined) return undefined;
      const rows = convert(stored);
      return rows.length === 0 ? undefined : rows;
    },
    snapshot: (stored) => withoutSequence(convert(stored)),
    conflictsWith: [CURRENCY],
  };
}

// ---------------------------------------------------------------------------
// Blocks per document type
// ---------------------------------------------------------------------------

/** Liabilities, receivables, internal documents: VAT summary + accounting lines (#72). */
export function postedDocumentBlocks(): ReplacedBlock[] {
  return [
    ...vatSummaryBlocks(),
    accountingBlock("accountingItemsAcc"),
    notAccountingFlag(),
    // The API reads items of these documents but their update input has none.
    readOnlyListBlock("normalItems", "položky"),
  ];
}

/** Cash vouchers: items, VAT summary (without items), both kinds of accounting lines (#72). */
export function cashVoucherBlocks(): ReplacedBlock[] {
  return [
    cashVoucherItemsBlock(),
    ...vatSummaryBlocks({ onlyWithout: "normalItems" }),
    accountingBlock("accountingItemsAcc"),
    accountingBlock("accountingItemsTr"),
    notAccountingFlag(),
  ];
}

/**
 * Bank documents: the update input has the VAT summary but neither items nor
 * accounting lines — a bank document with any of them cannot be updated
 * without losing them (#72).
 */
export function bankStatementBlocks(): ReplacedBlock[] {
  return [
    ...vatSummaryBlocks(),
    readOnlyListBlock("normalItems", "položky"),
    readOnlyListBlock("accountingItemsAcc", "účetní položky (rozúčtování)"),
    readOnlyListBlock("accountingItemsTr", "položky daňové evidence"),
    notAccountingFlag(),
  ];
}

/**
 * Documents whose item handling could not be verified (order documents need a
 * warehouse the TEST agenda does not have; stock-taking documents): an update
 * without items is refused when the document has items (#72).
 */
export function unverifiedItemsBlock(field: string, readField = field): ReplacedBlock {
  return {
    field,
    label: "položky",
    select: `${readField} { __typename }`,
    apply: (input, stored) => {
      if (input[field] !== undefined) return undefined;
      requireEmpty(
        list(stored, readField).length > 0,
        "Doklad má položky a Money je při úpravě bez položek smaže. Zachování položek není u tohoto typu dokladu " +
          `ověřené — pošli v ${field} kompletní položky (načti je přes get_*), nebo doklad uprav přímo v Money.`,
      );
      return undefined;
    },
    snapshot: () => undefined,
  };
}

/**
 * Header fields Money S3 changes on an order document that has stock items
 * (verified 2026-12-17, TEST agenda 019, received order MCPT24OP1, #24): the
 * import reports "Opravovaný nebo importovaný doklad obsahuje skladové položky …
 * došlo k aktualizaci pouze vybraných údajů na hlavičce dokladu" — the items stay
 * as they are whatever the import sends, of the header only these changed;
 * dates, variable symbol, the customer's document number and the partner did not.
 */
export const ORDER_STOCK_UPDATABLE_FIELDS = ["documentNumber", "description", "note", "textBeforePrices", "textBehindPrices"] as const;

function hasStockItem(stored: Rec, readField: string): boolean {
  return list(stored, readField).some((item) => {
    const ref = (key: string): boolean => isRec(item[key]) && (item[key] as Rec).id != null;
    return ref("warehouse") || ref("article");
  });
}

/**
 * Items of an order document update (#24). With a stock item Money keeps the
 * items and changes only ORDER_STOCK_UPDATABLE_FIELDS of the header: items or
 * any other field in the call are refused (they would be ignored), nothing is
 * sent back. Without a stock item the behaviour is unverified (the TEST agenda
 * refuses order documents with non-stock items only): as unverifiedItemsBlock.
 */
export function orderItemsBlock(field = "items"): ReplacedBlock {
  const unverified = unverifiedItemsBlock(field);
  return {
    field,
    label: "položky",
    select: `${field} { __typename warehouse { id } article { id } }`,
    apply: (input, stored) => {
      if (!hasStockItem(stored, field)) return unverified.apply(input, stored);
      if (input[field] !== undefined) {
        throw new BlockRefusedError(
          "Doklad má skladové položky a Money S3 jeho položky při opravě nemění (ověřeno) — zadané položky by se " +
            `neprojevily. Parametr ${field} vynech; položky uprav přímo v Money.`,
        );
      }
      const allowed = new Set<string>(ORDER_STOCK_UPDATABLE_FIELDS);
      const ignored = Object.keys(input).filter((key) => !allowed.has(key) && input[key] !== undefined);
      if (ignored.length > 0) {
        throw new BlockRefusedError(
          `Doklad má skladové položky a Money S3 u něj při opravě mění jen popis, poznámku a texty před a za ` +
            `položkami (ověřeno) — ${ignored.join(", ")} by se neprojevilo. Tyto údaje uprav přímo v Money.`,
        );
      }
      return undefined;
    },
    snapshot: () => undefined,
  };
}
