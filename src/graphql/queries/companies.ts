/**
 * GraphQL queries for companies (address book).
 */

export const LIST_COMPANIES = /* GraphQL */ `
  query ListCompanies(
    $skip: Int
    $take: Int
    $where: ICompanyFilterInput
    $order: [ICompanySortInput!]
  ) {
    companies(skip: $skip, take: $take, where: $where, order: $order) {
      totalCount
      items {
        id
        guid
        identificationNumber
        vatIdentificationNumber
        isVatPayer
        isPerson
        email
        phoneNumber
        mobileNumber
        www
        code
        bankName
        accountNumber
        bankCode
        variableSymbol
        specificSymbol
        discount
        isDiscount
        isCredit
        creditValue
        lastChangeDate
        lastDocumentDateOfIssue
        lastDocumentNumber
        businessAddress {
          name
          street
          municipality
          countryName
        }
        deliveryAddress {
          name
          street
          municipality
          countryName
        }
        addressGroup {
          shortCut
          name
        }
      }
    }
  }
`;

export const GET_COMPANY = /* GraphQL */ `
  query GetCompany(
    $take: Int
    $where: ICompanyFilterInput
  ) {
    companies(skip: 0, take: $take, where: $where) {
      totalCount
      items {
        id
        guid
        identificationNumber
        vatIdentificationNumber
        vatIdentificationNumberSk
        isVatPayer
        isPerson
        email
        emailCopy
        emailHidden
        phonePrefix
        phoneNumber
        phoneClapper
        faxPrefix
        faxNumber
        faxClapper
        mobilePrefix
        mobileNumber
        www
        contact
        code
        bankName
        accountNumber
        bankCode
        variableSymbol
        specificSymbol
        isCredit
        creditValue
        isMaturityReceivables
        isMaturityLiabilities
        maturityReceivablesDays
        maturityLiabilitiesDays
        discount
        isDiscount
        isSendMail
        isSendReminders
        isPaymentMethod
        paymentMethod
        isShippingMethod
        shippingMethod
        isShipping
        insured
        message
        note
        contactPerson
        type
        lastChangeDate
        lastChangeTime
        lastDocumentDateOfIssue
        lastDocumentNumber
        lastSendMail
        dataBoxName
        dataBoxId
        isdocDocumentDesignation
        isdocProductIdentifier
        isdocCatalogue
        isdocPlu
        businessAddress {
          name
          street
          municipality
          countryName
        }
        deliveryAddress {
          name
          street
          municipality
          countryName
        }
        billingAddress {
          name
          street
          municipality
        }
        addressGroup {
          shortCut
          name
        }
        bankAccounts {
          accountNumber
          purpose
        }
        operations {
          shortCut
          name
        }
        priceLevels {
          shortCut
          name
        }
        contactPersons {
          guid
          name
          surname
          position
          email
          phoneNumber
          mobileNumber
        }
        branches {
          guid
          code
        }
      }
    }
  }
`;

/**
 * Minimal lookup of company IDs by IČO. Used to translate a `partnerIco`
 * filter into `partnerAddress.company.id` for documents whose partner
 * filter has no `identificationNumber` (order documents, #15).
 */
export const FIND_COMPANY_IDS_BY_ICO = /* GraphQL */ `
  query FindCompanyIdsByIco($take: Int, $where: ICompanyFilterInput) {
    companies(take: $take, where: $where) {
      totalCount
      items {
        id
      }
    }
  }
`;

/**
 * Address-book scan for the order-document partnerName filter (#33):
 * `ICompanyFilterInput.businessAddress.name` is eq/neq only, so the name is
 * matched client-side over the pages of this query (stable order by id).
 */
export const SCAN_COMPANY_NAMES = /* GraphQL */ `
  query ScanCompanyNames($skip: Int, $take: Int, $order: [ICompanySortInput!]) {
    companies(skip: $skip, take: $take, order: $order) {
      totalCount
      items {
        id
        identificationNumber
        businessAddress {
          name
        }
      }
    }
  }
`;
