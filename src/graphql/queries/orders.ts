/**
 * GraphQL query strings for order domain:
 * orders, offers, and inquiries (received + issued).
 */

// ── Order document fields (shared across all order document types) ──────────

const ORDER_DOCUMENT_LIST_FIELDS = /* GraphQL */ `
  id
  year
  type
  documentNumber
  description
  dateOfIssue
  dateOfSettleBy
  dateOfSettled
  dateOfSettleFirst
  note
  totalWithVatHc
  totalWithVat
  variableSymbol
  receivedDocumentNumber
  paymentMethod
  shippingMethod
  percentageDiscount
  lastChangeDate
  partnerAddress {
    company { id }
    identificationNumber
    businessAddress { name street municipality }
  }
  numericalSerie { prefix }
  currency { code }
`;


// ── Queries ─────────────────────────────────────────────────────────────────

export const LIST_RECEIVED_ORDERS = /* GraphQL */ `
  query ListReceivedOrders($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    receivedOrders(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_ISSUED_ORDERS = /* GraphQL */ `
  query ListIssuedOrders($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    issuedOrders(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_RECEIVED_OFFERS = /* GraphQL */ `
  query ListReceivedOffers($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    receivedOffers(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_ISSUED_OFFERS = /* GraphQL */ `
  query ListIssuedOffers($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    issuedOffers(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_RECEIVED_INQUIRIES = /* GraphQL */ `
  query ListReceivedInquiries($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    receivedInquiries(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_ISSUED_INQUIRIES = /* GraphQL */ `
  query ListIssuedInquiries($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    issuedInquiries(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_SERVICES = /* GraphQL */ `
  query ListServices($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    services(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

export const LIST_REPAIRS = /* GraphQL */ `
  query ListRepairs($skip: Int, $take: Int, $where: IOrderDocumentFilterInput, $order: [IOrderDocumentSortInput!]) {
    repairs(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage }
      items {
        ${ORDER_DOCUMENT_LIST_FIELDS}
      }
    }
  }
`;

// ── Detail queries (get_*, #20) ─────────────────────────────────────────────

// Item fields cover everything update_* sends back (update replaces the items
// as a whole), plus read-only data the agent needs to see what would be lost.
const ORDER_DOCUMENT_ITEM_FIELDS = /* GraphQL */ `
  sequence
  description
  note
  amount
  remainAmount
  amountUnit
  unitPriceHc
  unitPrice
  vatRate
  priceType
  discountPercentage
  estimatedPurchasePrice
  dateOfSettleFirst
  dateOfSettleBy
  dateOfSettled
  shortCut
  catalogue
  barCode
  plu
  serialNumber
  warrantyType
  warranty
  vatSpecialRegime
  vatRateSpecialRegime
  year
  warehouse { id name code }
  article { id guid description shortcut }
  centre { shortCut name }
  jobOrder { shortCut name }
  operation { shortCut name }
  priceLevel { shortCut name }
`;

const ORDER_DOCUMENT_DETAIL_FIELDS = /* GraphQL */ `
  id
  type
  year
  documentNumber
  description
  documentTitle
  documentType
  dateOfIssue
  dateOfSettleBy
  dateOfSettled
  dateOfSettleFirst
  note
  textBeforePrices
  textBehindPrices
  phoneNumber
  email
  issuedUser
  totalWithVatHc
  totalWithVat
  percentageDiscount
  numericalSerieSequence
  isNotReserved
  isFixedPrices
  paymentMethod
  shippingMethod
  variableSymbol
  receivedDocumentNumber
  barCode
  exchangeRate
  exchangeRateAmount
  userField1
  userField2
  userField3
  lastChangeDate
  lastChangeTime
  partnerAddress {
    company { id }
    identificationNumber
    vatIdentificationNumber
    businessAddress { name street municipality postalCode country }
  }
  deliveryAddress {
    address { name street municipality postalCode country }
  }
  numericalSerie { prefix }
  currency { code }
  centre { shortCut name }
  jobOrder { shortCut name }
  operation { shortCut name }
  items {
    ${ORDER_DOCUMENT_ITEM_FIELDS}
  }
`;

/**
 * Detail query of one order document collection. `take` is 2 so the tool can
 * refuse an ambiguous key (document number / ID repeated across years).
 */
function orderDocumentDetailQuery(operation: string, root: string): string {
  return /* GraphQL */ `
  query ${operation}($take: Int, $where: IOrderDocumentFilterInput) {
    ${root}(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        ${ORDER_DOCUMENT_DETAIL_FIELDS}
      }
    }
  }
`;
}

export const GET_RECEIVED_ORDER = orderDocumentDetailQuery("GetReceivedOrder", "receivedOrders");
export const GET_ISSUED_ORDER = orderDocumentDetailQuery("GetIssuedOrder", "issuedOrders");
export const GET_RECEIVED_OFFER = orderDocumentDetailQuery("GetReceivedOffer", "receivedOffers");
export const GET_ISSUED_OFFER = orderDocumentDetailQuery("GetIssuedOffer", "issuedOffers");
export const GET_RECEIVED_INQUIRY = orderDocumentDetailQuery("GetReceivedInquiry", "receivedInquiries");
export const GET_ISSUED_INQUIRY = orderDocumentDetailQuery("GetIssuedInquiry", "issuedInquiries");
