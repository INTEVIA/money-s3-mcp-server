/**
 * GraphQL queries for financial documents:
 * cash vouchers, bank statements, internal documents, liabilities, receivables.
 */

import { PAYMENT_DETAIL_FIELDS } from "../selections.js";

// ---------------------------------------------------------------------------
// Cash Vouchers
// ---------------------------------------------------------------------------

export const LIST_CASH_VOUCHERS = /* GraphQL */ `
  query ListCashVouchers(
    $skip: Int
    $take: Int
    $where: ICashVoucherFilterInput
    $order: [ICashVoucherSortInput!]
  ) {
    cashVouchers(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        guid
        year
        documentNumber
        description
        variableSymbol
        pairingSymbol
        cancel
        isExpense
        dateOfIssue
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        totalWithVatHc
        totalWithVat
        isDeleted
        isNotAccounting
        lastChangeDate
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          address {
            name
            street
            municipality
            postalCode
            country
          }
        }
        cashBox {
          shortCut
          description
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
      }
    }
  }
`;

export const GET_CASH_VOUCHER = /* GraphQL */ `
  query GetCashVoucher(
    $take: Int
    $where: ICashVoucherFilterInput
  ) {
    cashVouchers(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        guid
        year
        documentNumber
        registrationNumber
        receivedDocumentNumber
        description
        variableSymbol
        pairingSymbol
        barCode
        cancel
        isExpense
        isSimplifiedTaxReceipt
        dateOfIssue
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        dateOfVatApplication
        totalWithVatHc
        totalWithVat
        isDeleted
        isLock
        isNotAccounting
        isPriceCorrection
        isFiscal
        note
        documentType
        phoneNumber
        email
        exchangeRate
        exchangeRateAmount
        lastChangeDate
        lastChangeTime
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          vatIdentificationNumberSk
          address {
            name
            street
            municipality
            postalCode
            country
          }
          company {
            id
            guid
          }
        }
        cashBox {
          shortCut
          description
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
        accountAssignment {
          accountAssignmentAcc {
            shortCut
            type
          }
          accountAssignmentTr {
            shortCut
            type
          }
        }
        centre {
          shortCut
          name
        }
        jobOrder {
          shortCut
          name
        }
        operation {
          shortCut
          name
        }
        vatClassification {
          shortCut
          description
        }
        vatRateSummary {
          vatRate
          totalWithoutVat
          totalVat
        }
        vatRateSummaryHc {
          vatRate
          totalWithoutVat
          totalVat
        }
        normalItems {
          sequence
          description
          unitPriceHc
          unitPrice
          priceType
          vatRate
          amountUnit
          amount
          note
          accountAssignment {
            accountAssignmentAcc {
              shortCut
            }
          }
          vatClassification {
            shortCut
          }
          centre {
            shortCut
          }
          jobOrder {
            shortCut
          }
        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// Bank Statements
// ---------------------------------------------------------------------------

export const LIST_BANK_STATEMENTS = /* GraphQL */ `
  query ListBankStatements(
    $skip: Int
    $take: Int
    $where: IBankStatementFilterInput
    $order: [IBankStatementSortInput!]
  ) {
    bankStatements(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        year
        documentNumber
        bankStatementNumber
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        cancel
        isExpense
        dateOfIssue
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        totalWithVatHc
        totalWithVat
        isDeleted
        isNotAccounting
        lastChangeDate
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          address {
            name
            street
            municipality
            postalCode
            country
          }
        }
        bankAccount {
          shortCut
          description
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
      }
    }
  }
`;

export const GET_BANK_STATEMENT = /* GraphQL */ `
  query GetBankStatement(
    $take: Int
    $where: IBankStatementFilterInput
  ) {
    bankStatements(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        year
        documentNumber
        registrationNumber
        receivedDocumentNumber
        bankStatementNumber
        bankStatementId
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        cancel
        isExpense
        dateOfIssue
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        dateOfVatApplication
        totalWithVatHc
        totalWithVat
        isDeleted
        isLock
        isNotAccounting
        isPriceCorrection
        issuedUser
        note
        documentType
        phoneNumber
        email
        exchangeRate
        exchangeRateAmount
        lastChangeDate
        lastChangeTime
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          vatIdentificationNumberSk
          address {
            name
            street
            municipality
            postalCode
            country
          }
          company {
            id
            guid
          }
        }
        bankAccount {
          shortCut
          description
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
        accountAssignment {
          accountAssignmentAcc {
            shortCut
            type
          }
          accountAssignmentTr {
            shortCut
            type
          }
        }
        centre {
          shortCut
          name
        }
        jobOrder {
          shortCut
          name
        }
        operation {
          shortCut
          name
        }
        vatClassification {
          shortCut
          description
        }
        vatRateSummary {
          vatRate
          totalWithoutVat
          totalVat
        }
        vatRateSummaryHc {
          vatRate
          totalWithoutVat
          totalVat
        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// Internal Documents
// ---------------------------------------------------------------------------

export const LIST_INTERNAL_DOCUMENTS = /* GraphQL */ `
  query ListInternalDocuments(
    $skip: Int
    $take: Int
    $where: IInternalDocumentFilterInput
    $order: [IInternalDocumentSortInput!]
  ) {
    internalDocuments(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        year
        documentNumber
        description
        variableSymbol
        pairingSymbol
        cancel
        dateOfAccountingEvent
        dateOfTaxing
        dateOfVatApplication
        creditNumber
        totalWithVatHc
        totalWithVat
        isDeleted
        isNotAccounting
        lastChangeDate
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          address {
            name
            street
            municipality
            postalCode
            country
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
      }
    }
  }
`;

export const GET_INTERNAL_DOCUMENT = /* GraphQL */ `
  query GetInternalDocument(
    $take: Int
    $where: IInternalDocumentFilterInput
  ) {
    internalDocuments(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        year
        documentNumber
        receivedDocumentNumber
        description
        variableSymbol
        pairingSymbol
        cancel
        dateOfAccountingEvent
        dateOfTaxing
        dateOfControlReport
        dateOfVatApplication
        creditNumber
        totalWithVatHc
        totalWithVat
        isDeleted
        isLock
        isNotAccounting
        isPriceCorrection
        issuedUser
        note
        documentType
        wagePostingDocument
        wagePostingYear
        wagePostingMonth
        phoneNumber
        email
        exchangeRate
        exchangeRateAmount
        lastChangeDate
        lastChangeTime
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          vatIdentificationNumberSk
          address {
            name
            street
            municipality
            postalCode
            country
          }
          company {
            id
            guid
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
        accountAssignment {
          accountAssignmentAcc {
            shortCut
            type
          }
          accountAssignmentTr {
            shortCut
            type
          }
        }
        centre {
          shortCut
          name
        }
        jobOrder {
          shortCut
          name
        }
        operation {
          shortCut
          name
        }
        vatClassification {
          shortCut
          description
        }
        vatRateSummary {
          vatRate
          totalWithoutVat
          totalVat
        }
        vatRateSummaryHc {
          vatRate
          totalWithoutVat
          totalVat
        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// Liabilities
// ---------------------------------------------------------------------------

export const LIST_LIABILITIES = /* GraphQL */ `
  query ListLiabilities(
    $skip: Int
    $take: Int
    $where: ILiabilityFilterInput
    $order: [ILiabilitySortInput!]
  ) {
    liabilities(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        year
        documentNumber
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        cancel
        isCreditNote
        dateOfIssue
        dateOfMaturity
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        totalWithVatHc
        totalWithVat
        remainingAmountToPayHc
        remainingAmountToPay
        isDeleted
        isNotAccounting
        lastChangeDate
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          address {
            name
            street
            municipality
            postalCode
            country
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
      }
    }
  }
`;

export const GET_LIABILITY = /* GraphQL */ `
  query GetLiability(
    $take: Int
    $where: ILiabilityFilterInput
  ) {
    liabilities(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        year
        documentNumber
        receivedDocumentNumber
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        barCode
        cancel
        isCreditNote
        dateOfIssue
        dateOfMaturity
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        dateOfVatApplication
        dateOfCreditNote
        totalWithVatHc
        totalWithVat
        remainingAmountToPayHc
        remainingAmountToPay
        paymentDocumentNumber
        isDeleted
        isLock
        isNotAccounting
        isPriceCorrection
        issuedUser
        note
        documentType
        phoneNumber
        email
        exchangeRate
        exchangeRateAmount
        originalDocumentNumber
        lastChangeDate
        lastChangeTime
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          vatIdentificationNumberSk
          address {
            name
            street
            municipality
            postalCode
            country
          }
          company {
            id
            guid
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
        accountAssignment {
          accountAssignmentAcc {
            shortCut
            type
          }
          accountAssignmentTr {
            shortCut
            type
          }
        }
        centre {
          shortCut
          name
        }
        jobOrder {
          shortCut
          name
        }
        operation {
          shortCut
          name
        }
        vatClassification {
          shortCut
          description
        }
        vatRateSummary {
          vatRate
          totalWithoutVat
          totalVat
        }
        vatRateSummaryHc {
          vatRate
          totalWithoutVat
          totalVat
        }
        payments {
${PAYMENT_DETAIL_FIELDS}        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// Receivables
// ---------------------------------------------------------------------------

export const LIST_RECEIVABLES = /* GraphQL */ `
  query ListReceivables(
    $skip: Int
    $take: Int
    $where: IReceivableFilterInput
    $order: [IReceivableSortInput!]
  ) {
    receivables(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        year
        documentNumber
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        orderNumber
        cancel
        isCreditNote
        dateOfIssue
        dateOfMaturity
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        totalWithVatHc
        totalWithVat
        remainingAmountToPayHc
        remainingAmountToPay
        isDeleted
        isNotAccounting
        lastChangeDate
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          address {
            name
            street
            municipality
            postalCode
            country
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
      }
    }
  }
`;

export const GET_RECEIVABLE = /* GraphQL */ `
  query GetReceivable(
    $take: Int
    $where: IReceivableFilterInput
  ) {
    receivables(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        year
        documentNumber
        description
        variableSymbol
        pairingSymbol
        constantSymbol
        specificSymbol
        orderNumber
        barCode
        cancel
        isCreditNote
        dateOfIssue
        dateOfMaturity
        dateOfPayment
        dateOfAccountingEvent
        dateOfTaxing
        dateOfVatApplication
        dateOfCreditNote
        totalWithVatHc
        totalWithVat
        remainingAmountToPayHc
        remainingAmountToPay
        paymentDocumentNumber
        isDeleted
        isLock
        isNotAccounting
        isPriceCorrection
        issuedUser
        note
        documentType
        phoneNumber
        email
        exchangeRate
        exchangeRateAmount
        originalDocumentNumber
        lastChangeDate
        lastChangeTime
        partnerAddress {
          identificationNumber
          vatIdentificationNumber
          vatIdentificationNumberSk
          address {
            name
            street
            municipality
            postalCode
            country
          }
          company {
            id
            guid
          }
        }
        currency {
          code
          exchangeRateAmount
        }
        numericalSerie {
          prefix
          number
        }
        accountAssignment {
          accountAssignmentAcc {
            shortCut
            type
          }
          accountAssignmentTr {
            shortCut
            type
          }
        }
        centre {
          shortCut
          name
        }
        jobOrder {
          shortCut
          name
        }
        operation {
          shortCut
          name
        }
        vatClassification {
          shortCut
          description
        }
        vatRateSummary {
          vatRate
          totalWithoutVat
          totalVat
        }
        vatRateSummaryHc {
          vatRate
          totalWithoutVat
          totalVat
        }
        payments {
${PAYMENT_DETAIL_FIELDS}        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// Registered sales (EET, evidence tržeb) — read only (#43)
// ---------------------------------------------------------------------------

/**
 * Registered sales (EET records) of the agenda. `certificate` and the raw
 * `sendingHistory.response` XML are deliberately not selected: they are large
 * and useless to an agent; the sending history keeps status, errors and
 * warnings.
 */
export const LIST_REGISTERED_SALES = /* GraphQL */ `
  query ListRegisteredSales(
    $skip: Int
    $take: Int
    $where: IRegisteredSaleFilterInput
    $order: [IRegisteredSaleSortInput!]
  ) {
    registeredSales(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        lastChange
        documentYear
        documentType
        documentId
        cancel
        statusDocument
        uuid
        dateTimeSubmission
        firstSending
        registeredIdentificationNumber
        registeredNumberAuthTaxPayer
        isMultiTaxpayerAuthorization
        registratingUnitId
        cashRegisterId
        salesTransactionNumber
        dateTimeTransactionOccured
        totalAmountSale
        totalAmountPaymentSettlement
        totalAmountPaymentSettled
        acknowledgementCode
        version
        registeredSalePoint {
          id
          shortCut
          description
          registratingUnitId
          cashRegisterId
        }
        sendingHistory {
          dateTimeSubmission
          dateTimeResponse
          statusCommunication
          Errors {
            code
            message
          }
          Warnings {
            code
            message
          }
        }
      }
    }
  }
`;
