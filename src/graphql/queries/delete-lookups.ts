/**
 * Read-before-delete lookup queries (#16).
 *
 * Every guarded delete_* tool first reads the record it is about to delete so
 * that nothing is sent to Money S3 unless the key points at exactly one live
 * record in the target accounting year. Each query takes `$skip`, `$take` and
 * a single `$where` and selects only the identifying fields reported back to
 * the agent after the delete.
 *
 * Unlike graphql/queries/lookups.ts (update guard, one page of matches by key)
 * these take `$skip`/`$take`: yearly codebooks cannot be filtered by ID, so
 * the guard pages through the target year and matches client-side.
 *
 * Paging is only safe over a total order (#45): without `$order` the API may
 * return a record on two pages and skip another one, and a skipped record in
 * another year would let a delete without `year` through although the key also
 * points at a live record there. Every lookup therefore carries a fixed,
 * deterministic `order` (sent by delete-guard.ts readAll): `id` where the
 * SortInput has it (documents, parameters, companies, articles; plus `year`
 * for documents, whose IDs repeat across years), otherwise the key fields that
 * are unique within a year plus `year` (shortCut + year, account + year, ...),
 * the same tie-breakers the list_* tools use (#37, #44).
 */

/** A lookup query and the collection root it reads. */
export interface DeleteLookup {
  query: string;
  /** Collection root in the response, e.g. "centres". */
  root: string;
  /** Deterministic order sent with every page (`$order`, #45). */
  order: Array<Record<string, unknown>>;
}

/**
 * Ascending order over `fields`; a dotted field (`warehouse.id`) sorts by a
 * field of a sub-sort input, as buildOrder() in helpers/filters.ts.
 */
function ascending(...fields: string[]): Array<Record<string, unknown>> {
  return fields.map((field) => {
    const path = field.split(".");
    let entry: unknown = "ASC";
    for (let i = path.length - 1; i >= 0; i--) entry = { [path[i]]: entry };
    return entry as Record<string, unknown>;
  });
}

/**
 * The operation is named `LookupDelete_<root>`: the fake Money of the contract
 * check (scripts/fake-money.mjs) answers such lookups with one matching record.
 */
function lookup(
  root: string,
  filterType: string,
  order: Array<Record<string, unknown>>,
  fields: string,
): DeleteLookup {
  // Every I<X>FilterInput used here has its I<X>SortInput (checked by check:contract).
  const sortType = filterType.replace(/FilterInput$/, "SortInput");
  return {
    root,
    order,
    query: /* GraphQL */ `
  query LookupDelete_${root}($skip: Int, $take: Int, $where: ${filterType}, $order: [${sortType}!]) {
    ${root}(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        ${fields}
      }
    }
  }
`,
  };
}

const DOCUMENT_FIELDS = "id year documentNumber description isDeleted";
const ORDER_FIELDS = "id year documentNumber description";

// --- Codebooks kept once per accounting year --------------------------------

export const LOOKUP_DELETE_OPERATION = lookup("operations", "IOperationFilterInput", ascending("shortCut", "year"), "id year shortCut name");
export const LOOKUP_DELETE_CENTRE = lookup("centres", "ICentreFilterInput", ascending("shortCut", "year"), "id year shortCut name");
export const LOOKUP_DELETE_JOB_ORDER = lookup("jobOrders", "IJobOrderFilterInput", ascending("shortCut", "year"), "id year shortCut name");
export const LOOKUP_DELETE_VAT_ACCOUNTING_ACC = lookup("vatAccountingAccs", "IVatAccountingAccFilterInput", ascending("shortCut", "type", "year"), "id year shortCut description");
export const LOOKUP_DELETE_VAT_ACCOUNTING_TR = lookup("vatAccountingTrs", "IVatAccountingTrFilterInput", ascending("shortCut", "type", "year"), "id year shortCut description");
export const LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_ACC = lookup("accountAssignmentAccs", "IAccountAssignmentAccFilterInput", ascending("shortCut", "year"), "year shortCut description");
export const LOOKUP_DELETE_ACCOUNT_ASSIGNMENT_TR = lookup("accountAssignmentTrs", "IAccountAssignmentTrFilterInput", ascending("shortCut", "year"), "year shortCut description");
export const LOOKUP_DELETE_ACCOUNT_CHART = lookup("accountCharts", "IAccountChartFilterInput", ascending("account", "year"), "year account name");
export const LOOKUP_DELETE_ACCOUNT_MOVEMENT = lookup("accountMovements", "IAccountMovementFilterInput", ascending("shortCut", "year"), "year shortCut description");
export const LOOKUP_DELETE_BANK_ACCOUNT_CASH_BOX = lookup("bankAccountCashBoxes", "IBankAccountCashBoxFilterInput", ascending("shortCut", "year"), "year shortCut description");

// --- Codebooks without accounting year --------------------------------------

export const LOOKUP_DELETE_VAT_CLASSIFICATION = lookup("vatClassifications", "IVatClassificationFilterInput", ascending("shortCut", "type", "lastChangeDate", "lastChangeTime"), "shortCut dateFrom description");
export const LOOKUP_DELETE_PARAMETER = lookup("parameters", "IParameterFilterInput", ascending("id"), "id name");

// --- Documents (kept per accounting year) -----------------------------------

export const LOOKUP_DELETE_ISSUED_INVOICE = lookup("issuedInvoices", "IIssuedInvoiceFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_RECEIVED_INVOICE = lookup("receivedInvoices", "IReceivedInvoiceFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_CASH_VOUCHER = lookup("cashVouchers", "ICashVoucherFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_BANK_STATEMENT = lookup("bankStatements", "IBankStatementFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_INTERNAL_DOCUMENT = lookup("internalDocuments", "IInternalDocumentFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_LIABILITY = lookup("liabilities", "ILiabilityFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);
export const LOOKUP_DELETE_RECEIVABLE = lookup("receivables", "IReceivableFilterInput", ascending("year", "id"), DOCUMENT_FIELDS);

export const LOOKUP_DELETE_RECEIVED_ORDER = lookup("receivedOrders", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_ISSUED_ORDER = lookup("issuedOrders", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_RECEIVED_OFFER = lookup("receivedOffers", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_ISSUED_OFFER = lookup("issuedOffers", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_RECEIVED_INQUIRY = lookup("receivedInquiries", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_ISSUED_INQUIRY = lookup("issuedInquiries", "IOrderDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);

export const LOOKUP_DELETE_RECEIVED_SLIP = lookup("receivedSlips", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_ISSUED_SLIP = lookup("issuedSlips", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_SALE_SLIP = lookup("saleSlips", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_TRANSFER_NOTE = lookup("transferNotes", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_RECEIVED_DELIVERY_NOTE = lookup("receivedDeliveryNotes", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);
export const LOOKUP_DELETE_ISSUED_DELIVERY_NOTE = lookup("issuedDeliveryNotes", "IInStoreDocumentFilterInput", ascending("year", "id"), ORDER_FIELDS);

export const LOOKUP_DELETE_STOCK_TAKING_DOCUMENT = lookup("stockTakingDocuments", "IStockTakingDocumentFilterInput", ascending("year", "id"), "id year stockTakingId stockTakingDocumentId description");

// --- Records without accounting year ----------------------------------------

export const LOOKUP_DELETE_COMPANY = lookup("companies", "ICompanyFilterInput", ascending("id"), "id code identificationNumber billingAddress { name }");
export const LOOKUP_DELETE_ARTICLE = lookup("articles", "IArticleFilterInput", ascending("id"), "id shortcut description");
export const LOOKUP_DELETE_WAREHOUSE_STOCK = lookup("warehouseStocks", "IWarehouseStockFilterInput", ascending("shortCut", "warehouse.id"), "id shortCut description");
