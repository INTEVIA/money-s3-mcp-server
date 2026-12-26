/**
 * Read-before-write lookup queries used by update tools (helpers/update-guard.ts).
 *
 * Each query reads only what the guard needs to decide whether the update key
 * points at exactly one existing record: `__typename` plus the fields used for
 * the decision (`isDeleted` where the item type has it, `year` for codebooks
 * that exist once per accounting year, `id` for multi-step lookups, `guid` /
 * `code` where the guard checks the primary key — see keyedLookup).
 *
 * Documents (invoices, cash / bank / internal documents, liabilities,
 * receivables, order, in-store and stock-taking documents) select `year` too:
 * the update is sent into the accounting year of the document found
 * (`definitionXMLTransfer.year`, GuardedUpdateSpec.documentYear, #67).
 *
 * Order documents, in-store documents, warehouse stocks, stock-taking
 * documents, parameters, companies and employees select no `isDeleted`: their
 * item types have no such field (checked against docs/schema.graphql, production
 * schema introspected 2026-12-12).
 *
 * Idea adapted from hlebtkachenko/moneys3-mcp (MIT), commits 03d007a / 310dcab.
 */

/** How many matches a lookup reads. More than this cannot be verified and is refused. */
export const LOOKUP_TAKE = 50;

function lookupQuery(root: string, filterType: string, fields: string): string {
  return `query Lookup_${root}($where: ${filterType}) {
  ${root}(skip: 0, take: ${LOOKUP_TAKE}, where: $where) {
    totalCount
    items { __typename ${fields} }
  }
}`;
}

// ── Codebooks (one record per accounting year) ─────────────────────────────
export const LOOKUP_JOB_ORDERS = lookupQuery("jobOrders", "IJobOrderFilterInput", "year");
export const LOOKUP_OPERATIONS = lookupQuery("operations", "IOperationFilterInput", "year");
export const LOOKUP_CENTRES = lookupQuery("centres", "ICentreFilterInput", "year");
export const LOOKUP_ACCOUNT_CHARTS = lookupQuery("accountCharts", "IAccountChartFilterInput", "year");
export const LOOKUP_ACCOUNT_MOVEMENTS = lookupQuery("accountMovements", "IAccountMovementFilterInput", "year");
export const LOOKUP_VAT_ACCOUNTING_ACCS = lookupQuery("vatAccountingAccs", "IVatAccountingAccFilterInput", "year");
export const LOOKUP_VAT_ACCOUNTING_TRS = lookupQuery("vatAccountingTrs", "IVatAccountingTrFilterInput", "year");
export const LOOKUP_ACCOUNT_ASSIGNMENT_ACCS = lookupQuery("accountAssignmentAccs", "IAccountAssignmentAccFilterInput", "year");
export const LOOKUP_ACCOUNT_ASSIGNMENT_TRS = lookupQuery("accountAssignmentTrs", "IAccountAssignmentTrFilterInput", "year");
export const LOOKUP_BANK_ACCOUNT_CASH_BOXES = lookupQuery("bankAccountCashBoxes", "IBankAccountCashBoxFilterInput", "year");

// ── Codebooks without a year ───────────────────────────────────────────────
export const LOOKUP_VAT_CLASSIFICATIONS = lookupQuery("vatClassifications", "IVatClassificationFilterInput", "dateFrom");
export const LOOKUP_PARAMETERS = lookupQuery("parameters", "IParameterFilterInput", "");

// ── Address book, employees ────────────────────────────────────────────────
export const LOOKUP_COMPANIES = lookupQuery("companies", "ICompanyFilterInput", "guid");
export const LOOKUP_EMPLOYEES = lookupQuery("employees", "IEmployeeFilterInput", "");

// ── Documents ──────────────────────────────────────────────────────────────
export const LOOKUP_ISSUED_INVOICES = lookupQuery("issuedInvoices", "IIssuedInvoiceFilterInput", "isDeleted guid year");
export const LOOKUP_RECEIVED_INVOICES = lookupQuery("receivedInvoices", "IReceivedInvoiceFilterInput", "isDeleted guid year");
export const LOOKUP_CASH_VOUCHERS = lookupQuery("cashVouchers", "ICashVoucherFilterInput", "isDeleted guid year");
export const LOOKUP_BANK_STATEMENTS = lookupQuery("bankStatements", "IBankStatementFilterInput", "isDeleted year");
export const LOOKUP_INTERNAL_DOCUMENTS = lookupQuery("internalDocuments", "IInternalDocumentFilterInput", "isDeleted year");
export const LOOKUP_LIABILITIES = lookupQuery("liabilities", "ILiabilityFilterInput", "isDeleted year");
export const LOOKUP_RECEIVABLES = lookupQuery("receivables", "IReceivableFilterInput", "isDeleted year");

/** Order documents (orders, offers, inquiries) share IOrderDocumentFilterInput. */
export const ORDER_DOCUMENT_LOOKUPS = {
  receivedOrders: lookupQuery("receivedOrders", "IOrderDocumentFilterInput", "year"),
  issuedOrders: lookupQuery("issuedOrders", "IOrderDocumentFilterInput", "year"),
  receivedOffers: lookupQuery("receivedOffers", "IOrderDocumentFilterInput", "year"),
  issuedOffers: lookupQuery("issuedOffers", "IOrderDocumentFilterInput", "year"),
  receivedInquiries: lookupQuery("receivedInquiries", "IOrderDocumentFilterInput", "year"),
  issuedInquiries: lookupQuery("issuedInquiries", "IOrderDocumentFilterInput", "year"),
} as const;

/** In-store documents share IInStoreDocumentFilterInput. */
export const IN_STORE_DOCUMENT_LOOKUPS = {
  receivedSlips: lookupQuery("receivedSlips", "IInStoreDocumentFilterInput", "year"),
  issuedSlips: lookupQuery("issuedSlips", "IInStoreDocumentFilterInput", "year"),
  saleSlips: lookupQuery("saleSlips", "IInStoreDocumentFilterInput", "year"),
  transferNotes: lookupQuery("transferNotes", "IInStoreDocumentFilterInput", "year"),
  receivedDeliveryNotes: lookupQuery("receivedDeliveryNotes", "IInStoreDocumentFilterInput", "year"),
  issuedDeliveryNotes: lookupQuery("issuedDeliveryNotes", "IInStoreDocumentFilterInput", "year"),
} as const;

// ── Warehouse ──────────────────────────────────────────────────────────────
export const LOOKUP_ARTICLES = lookupQuery("articles", "IArticleFilterInput", "id guid");
export const LOOKUP_WAREHOUSES = lookupQuery("warehouses", "IWarehouseFilterInput", "id guid code");
export const LOOKUP_WAREHOUSE_STOCKS = lookupQuery("warehouseStocks", "IWarehouseStockFilterInput", "");
export const LOOKUP_STOCK_TAKING_DOCUMENTS = lookupQuery("stockTakingDocuments", "IStockTakingDocumentFilterInput", "year");

/** Every lookup query, for schema validation in tests. */
export const ALL_LOOKUP_QUERIES: readonly string[] = [
  LOOKUP_JOB_ORDERS, LOOKUP_OPERATIONS, LOOKUP_CENTRES, LOOKUP_ACCOUNT_CHARTS,
  LOOKUP_ACCOUNT_MOVEMENTS, LOOKUP_VAT_ACCOUNTING_ACCS, LOOKUP_VAT_ACCOUNTING_TRS,
  LOOKUP_ACCOUNT_ASSIGNMENT_ACCS, LOOKUP_ACCOUNT_ASSIGNMENT_TRS, LOOKUP_BANK_ACCOUNT_CASH_BOXES,
  LOOKUP_VAT_CLASSIFICATIONS, LOOKUP_PARAMETERS, LOOKUP_COMPANIES, LOOKUP_EMPLOYEES,
  LOOKUP_ISSUED_INVOICES, LOOKUP_RECEIVED_INVOICES, LOOKUP_CASH_VOUCHERS, LOOKUP_BANK_STATEMENTS,
  LOOKUP_INTERNAL_DOCUMENTS, LOOKUP_LIABILITIES, LOOKUP_RECEIVABLES,
  ...Object.values(ORDER_DOCUMENT_LOOKUPS), ...Object.values(IN_STORE_DOCUMENT_LOOKUPS),
  LOOKUP_ARTICLES, LOOKUP_WAREHOUSES, LOOKUP_WAREHOUSE_STOCKS, LOOKUP_STOCK_TAKING_DOCUMENTS,
];

/**
 * Articles referenced by GUID in a write (#24): Money S3 pairs an article by
 * catalogue, bar code or PLU, never by GUID — the keys are added before the write.
 */
export const ARTICLE_PAIRING_KEYS = /* GraphQL */ `
  query ArticlePairingKeys($take: Int, $where: IArticleFilterInput) {
    articles(skip: 0, take: $take, where: $where) {
      totalCount
      items { guid catalogue barCode plu }
    }
  }
`;
