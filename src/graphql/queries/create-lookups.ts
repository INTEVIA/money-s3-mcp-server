/**
 * Read-before-create lookups of document numbers (#64, decision 19).
 *
 * A create_* that carries `documentNumber` (typically a copy of a get_* record)
 * first reads whether a document with that number already exists in the target
 * accounting year. The document number is the matching key of Money S3's XML
 * import (update_* of order and in-store documents identify the document by
 * it), so such a create could overwrite the original or found a duplicate;
 * helpers/document-number-check.ts refuses it before anything is sent.
 *
 * Each query takes a single `$where` (documentNumber + year) and reads one
 * small page: the check needs only to know whether a live match exists.
 * `isDeleted` is selected only where the item type has it (invoices, cash,
 * bank and internal documents, liabilities, receivables — checked against
 * docs/schema.graphql); order and in-store documents have no such field.
 * create_stock_taking_document reads its own key the same way (#68).
 *
 * The operation is named `CreateNumberCheck_<root>`: the fake Money of the
 * contract check (scripts/fake-money.mjs) answers it with an empty collection,
 * so a create with all arguments goes through.
 */

/** How many matches the check reads (one is enough to refuse). */
export const CREATE_NUMBER_CHECK_TAKE = 5;

/** A document-number check query and the collection root it reads. */
export interface CreateNumberLookup {
  query: string;
  /** Collection root in the response, e.g. "receivedOrders". */
  root: string;
}

function numberCheck(root: string, filterType: string, withIsDeleted: boolean, keyFields = "documentNumber"): CreateNumberLookup {
  return {
    root,
    query: /* GraphQL */ `
  query CreateNumberCheck_${root}($where: ${filterType}) {
    ${root}(skip: 0, take: ${CREATE_NUMBER_CHECK_TAKE}, where: $where) {
      totalCount
      items {
        id year ${keyFields}${withIsDeleted ? " isDeleted" : ""}
      }
    }
  }
`,
  };
}

// --- Invoices and accounting documents --------------------------------------

export const CREATE_NUMBER_CHECK_ISSUED_INVOICE = numberCheck("issuedInvoices", "IIssuedInvoiceFilterInput", true);
export const CREATE_NUMBER_CHECK_RECEIVED_INVOICE = numberCheck("receivedInvoices", "IReceivedInvoiceFilterInput", true);
export const CREATE_NUMBER_CHECK_CASH_VOUCHER = numberCheck("cashVouchers", "ICashVoucherFilterInput", true);
export const CREATE_NUMBER_CHECK_BANK_STATEMENT = numberCheck("bankStatements", "IBankStatementFilterInput", true);
export const CREATE_NUMBER_CHECK_INTERNAL_DOCUMENT = numberCheck("internalDocuments", "IInternalDocumentFilterInput", true);
export const CREATE_NUMBER_CHECK_LIABILITY = numberCheck("liabilities", "ILiabilityFilterInput", true);
export const CREATE_NUMBER_CHECK_RECEIVABLE = numberCheck("receivables", "IReceivableFilterInput", true);

// --- Order documents ---------------------------------------------------------

export const CREATE_NUMBER_CHECK_RECEIVED_ORDER = numberCheck("receivedOrders", "IOrderDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_ISSUED_ORDER = numberCheck("issuedOrders", "IOrderDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_RECEIVED_OFFER = numberCheck("receivedOffers", "IOrderDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_ISSUED_OFFER = numberCheck("issuedOffers", "IOrderDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_RECEIVED_INQUIRY = numberCheck("receivedInquiries", "IOrderDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_ISSUED_INQUIRY = numberCheck("issuedInquiries", "IOrderDocumentFilterInput", false);

// --- In-store documents ------------------------------------------------------

export const CREATE_NUMBER_CHECK_RECEIVED_SLIP = numberCheck("receivedSlips", "IInStoreDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_ISSUED_SLIP = numberCheck("issuedSlips", "IInStoreDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_SALE_SLIP = numberCheck("saleSlips", "IInStoreDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_TRANSFER_NOTE = numberCheck("transferNotes", "IInStoreDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_RECEIVED_DELIVERY_NOTE = numberCheck("receivedDeliveryNotes", "IInStoreDocumentFilterInput", false);
export const CREATE_NUMBER_CHECK_ISSUED_DELIVERY_NOTE = numberCheck("issuedDeliveryNotes", "IInStoreDocumentFilterInput", false);

// --- Stock-taking documents (#68) ---------------------------------------------

/**
 * create_stock_taking_document: the import key is stockTakingId +
 * stockTakingDocumentId (the key update_stock_taking_document finds the record
 * by), filtered with the target year; IStockTakingDocument has no isDeleted.
 */
export const CREATE_KEY_CHECK_STOCK_TAKING_DOCUMENT = numberCheck(
  "stockTakingDocuments",
  "IStockTakingDocumentFilterInput",
  false,
  "stockTakingId stockTakingDocumentId",
);

// --- Codebooks, address book, articles, warehouse stocks (#69, decision 21) ----

/** How many matches a key check reads when part of the key is matched client-side (VAT classification dateFrom). */
export const CREATE_KEY_CHECK_WIDE_TAKE = 50;

/**
 * A key check of a create_* other than a document number (#69): operation
 * `CreateKeyCheck_<root>` with a single `$where` (the key, plus `year` for
 * yearly codebooks); the contract fake answers it with an empty collection.
 * `fields` must exist on the item type (none of these types has `isDeleted`).
 */
function keyCheck(root: string, filterType: string, fields: string, take: number = CREATE_NUMBER_CHECK_TAKE): CreateNumberLookup {
  return {
    root,
    query: /* GraphQL */ `
  query CreateKeyCheck_${root}($where: ${filterType}) {
    ${root}(skip: 0, take: ${take}, where: $where) {
      totalCount
      items {
        ${fields}
      }
    }
  }
`,
  };
}

// Codebooks kept per accounting year: shortcut (account) + year.
export const CREATE_KEY_CHECK_CENTRE = keyCheck("centres", "ICentreFilterInput", "id year shortCut");
export const CREATE_KEY_CHECK_OPERATION = keyCheck("operations", "IOperationFilterInput", "id year shortCut");
export const CREATE_KEY_CHECK_JOB_ORDER = keyCheck("jobOrders", "IJobOrderFilterInput", "id year shortCut");
export const CREATE_KEY_CHECK_VAT_ACCOUNTING_ACC = keyCheck("vatAccountingAccs", "IVatAccountingAccFilterInput", "id year shortCut");
export const CREATE_KEY_CHECK_VAT_ACCOUNTING_TR = keyCheck("vatAccountingTrs", "IVatAccountingTrFilterInput", "id year shortCut");
export const CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_ACC = keyCheck("accountAssignmentAccs", "IAccountAssignmentAccFilterInput", "year shortCut");
export const CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_TR = keyCheck("accountAssignmentTrs", "IAccountAssignmentTrFilterInput", "year shortCut");
export const CREATE_KEY_CHECK_ACCOUNT_CHART = keyCheck("accountCharts", "IAccountChartFilterInput", "year account");
export const CREATE_KEY_CHECK_ACCOUNT_MOVEMENT = keyCheck("accountMovements", "IAccountMovementFilterInput", "year shortCut");
export const CREATE_KEY_CHECK_BANK_ACCOUNT_CASH_BOX = keyCheck("bankAccountCashBoxes", "IBankAccountCashBoxFilterInput", "year shortCut");

// Codebooks without a year.
/** shortCut is filtered, dateFrom (the second half of the key) is matched client-side, hence the wider page. */
export const CREATE_KEY_CHECK_VAT_CLASSIFICATION = keyCheck(
  "vatClassifications",
  "IVatClassificationFilterInput",
  "shortCut dateFrom",
  CREATE_KEY_CHECK_WIDE_TAKE,
);
export const CREATE_KEY_CHECK_PARAMETER = keyCheck("parameters", "IParameterFilterInput", "id name");

// Address book, articles, warehouses, warehouse stocks.
export const CREATE_KEY_CHECK_COMPANY = keyCheck("companies", "ICompanyFilterInput", "id guid identificationNumber code");
export const CREATE_KEY_CHECK_ARTICLE = keyCheck("articles", "IArticleFilterInput", "id guid shortcut barCode catalogue plu");
export const CREATE_KEY_CHECK_WAREHOUSE = keyCheck("warehouses", "IWarehouseFilterInput", "id code");
export const CREATE_KEY_CHECK_WAREHOUSE_STOCK = keyCheck("warehouseStocks", "IWarehouseStockFilterInput", "id");

/** Every create check query (document numbers and keys), for schema validation in tests. */
export const ALL_CREATE_CHECK_QUERIES: readonly CreateNumberLookup[] = [
  CREATE_NUMBER_CHECK_ISSUED_INVOICE, CREATE_NUMBER_CHECK_RECEIVED_INVOICE, CREATE_NUMBER_CHECK_CASH_VOUCHER,
  CREATE_NUMBER_CHECK_BANK_STATEMENT, CREATE_NUMBER_CHECK_INTERNAL_DOCUMENT, CREATE_NUMBER_CHECK_LIABILITY,
  CREATE_NUMBER_CHECK_RECEIVABLE, CREATE_NUMBER_CHECK_RECEIVED_ORDER, CREATE_NUMBER_CHECK_ISSUED_ORDER,
  CREATE_NUMBER_CHECK_RECEIVED_OFFER, CREATE_NUMBER_CHECK_ISSUED_OFFER, CREATE_NUMBER_CHECK_RECEIVED_INQUIRY,
  CREATE_NUMBER_CHECK_ISSUED_INQUIRY, CREATE_NUMBER_CHECK_RECEIVED_SLIP, CREATE_NUMBER_CHECK_ISSUED_SLIP,
  CREATE_NUMBER_CHECK_SALE_SLIP, CREATE_NUMBER_CHECK_TRANSFER_NOTE, CREATE_NUMBER_CHECK_RECEIVED_DELIVERY_NOTE,
  CREATE_NUMBER_CHECK_ISSUED_DELIVERY_NOTE, CREATE_KEY_CHECK_STOCK_TAKING_DOCUMENT,
  CREATE_KEY_CHECK_CENTRE, CREATE_KEY_CHECK_OPERATION, CREATE_KEY_CHECK_JOB_ORDER, CREATE_KEY_CHECK_VAT_ACCOUNTING_ACC,
  CREATE_KEY_CHECK_VAT_ACCOUNTING_TR, CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_ACC, CREATE_KEY_CHECK_ACCOUNT_ASSIGNMENT_TR,
  CREATE_KEY_CHECK_ACCOUNT_CHART, CREATE_KEY_CHECK_ACCOUNT_MOVEMENT, CREATE_KEY_CHECK_BANK_ACCOUNT_CASH_BOX,
  CREATE_KEY_CHECK_VAT_CLASSIFICATION, CREATE_KEY_CHECK_PARAMETER, CREATE_KEY_CHECK_COMPANY, CREATE_KEY_CHECK_ARTICLE,
  CREATE_KEY_CHECK_WAREHOUSE, CREATE_KEY_CHECK_WAREHOUSE_STOCK,
];
