// GENERATED FILE — do not edit by hand.
// Regenerate: node scripts/generate-sk-fields.mjs <schema.graphql>
// Source schema: schema.graphql (Money S3 GraphQL schema from a live S3Api (GET /graphql/?sdl), 2026-10-18.)
//
// Output fields marked @legislationDirective in the Money S3 schema, keyed by
// the parent type (SK-only and CZ-only), and a pruned field → return type map
// covering only the types from which such a field is reachable.
// Derived from the Money S3 26.900 schema published with
// hlebtkachenko/moneys3-mcp (MIT); regenerate from the production API
// introspection once available (#6).

/** Root operation type names. */
export const ROOT_TYPES = {
  "query": "Query",
  "mutation": "Mutation",
  "subscription": "Subscription"
} as const;

/** (type → fields) marked @legislationDirective(legislationType: SK). */
export const SK_ONLY_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "BankStatementPartnerAddress": [
    "vatIdentificationNumberSk"
  ],
  "CashVoucherPartnerAddress": [
    "vatIdentificationNumberSk"
  ],
  "IArticle": [
    "itemTypeKasaClient"
  ],
  "IBankStatement": [
    "vatPurpose"
  ],
  "ICashVoucher": [
    "isFiscal",
    "isFiscalSent",
    "roundingOfPayment",
    "vatPurpose"
  ],
  "ICompany": [
    "insured",
    "shippingClass",
    "shippingListServices",
    "shippingPayment",
    "shippingPayroll",
    "vatIdentificationNumberSk"
  ],
  "IInStoreDocument": [
    "insured",
    "shippingClass",
    "shippingListServices",
    "shippingPayment",
    "shippingPayroll"
  ],
  "IInternalDocument": [
    "dateOfControlReport",
    "vatPurpose"
  ],
  "IIssuedInvoice": [
    "insured",
    "originalDocumentNumber",
    "shippingClass",
    "shippingListServices",
    "shippingPayment",
    "shippingPayroll",
    "vatMode",
    "withoutVatIdentificationNumber"
  ],
  "ILiability": [
    "isSimplifiedTaxReceipt",
    "originalDocumentNumber",
    "vatMode",
    "vatPurpose"
  ],
  "InvoicingMyAddress": [
    "vatIdentificationNumberSk"
  ],
  "InvoicingPartnerAddress": [
    "vatIdentificationNumberSk"
  ],
  "IOrderDocument": [
    "insured",
    "shippingClass",
    "shippingListServices",
    "shippingPayment",
    "shippingPayroll",
    "withoutVatIdentificationNumber"
  ],
  "IOrderDocumentItemPartnerAddress": [
    "vatIdentificationNumberSk"
  ],
  "IPartnerAddress": [
    "vatIdentificationNumberSk"
  ],
  "IReceivable": [
    "isSimplifiedTaxReceipt",
    "originalDocumentNumber",
    "vatMode"
  ],
  "IReceivedInvoice": [
    "isSimplifiedTaxReceipt",
    "originalDocumentNumber",
    "vatMode",
    "vatPurpose",
    "withoutVatIdentificationNumber"
  ],
  "IShipping": [
    "adds",
    "shippingCode"
  ],
  "IVatClassification": [
    "creditNoteVatClassification"
  ],
  "IWarehouse": [
    "itemTypeKasaClient"
  ],
  "IWarehouseGroup": [
    "itemTypeKasaClient"
  ],
  "IWarehouseStock": [
    "itemTypeKasaClient"
  ],
  "OrderDocumentServiceRepair": [
    "insured",
    "shippingClass",
    "shippingListServices",
    "shippingPayment",
    "shippingPayroll",
    "withoutVatIdentificationNumber"
  ],
  "Query": [
    "vatPurposes"
  ]
};

/** (type → fields) marked @legislationDirective(legislationType: CZ). */
export const CZ_ONLY_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "IEmployee": [
    "idReport"
  ],
  "IEmploymentRelationship": [
    "idReport"
  ],
  "Query": [
    "employmentCode"
  ]
};

/**
 * type → field → named return type, only for types from which a
 * legislation-restricted field is reachable (fields whose subtree can contain
 * a restricted field). See OTHER_FIELDS for the rest of those types' fields.
 */
export const FIELD_TYPES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "Accessory": {
    "article": "IArticle",
    "warehouse": "IWarehouse"
  },
  "AccountAssignmentAccsCollectionSegment": {
    "items": "IAccountAssignmentAcc"
  },
  "AccountAssignmentTrsCollectionSegment": {
    "items": "IAccountAssignmentTr"
  },
  "ActivitiesCollectionSegment": {
    "items": "IActivity"
  },
  "Alternative": {
    "article": "IArticle",
    "warehouse": "IWarehouse"
  },
  "ArticlesCollectionSegment": {
    "items": "IArticle"
  },
  "BankStatementAccountingItemAccType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "BankStatementAccountingItemTrType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "BankStatementNormalItemType": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "vatClassification": "IVatClassification"
  },
  "BankStatementPartnerAddress": {
    "company": "ICompany"
  },
  "BankStatementsCollectionSegment": {
    "items": "IBankStatement"
  },
  "CashVoucherAccountingItemAccType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "CashVoucherAccountingItemTrType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "CashVoucherNormalItemType": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "vatClassification": "IVatClassification"
  },
  "CashVoucherPartnerAddress": {
    "company": "ICompany"
  },
  "CashVouchersCollectionSegment": {
    "items": "ICashVoucher"
  },
  "CategoryWarehouseStocks": {
    "article": "IArticle",
    "warehouse": "IWarehouse"
  },
  "CompaniesCollectionSegment": {
    "items": "ICompany"
  },
  "EmployeesCollectionSegment": {
    "items": "IEmployee"
  },
  "EshopsCollectionSegment": {
    "items": "IEshop"
  },
  "IAccountAssignment": {
    "accountAssignmentAcc": "IAccountAssignmentAcc",
    "accountAssignmentTr": "IAccountAssignmentTr"
  },
  "IAccountAssignmentAcc": {
    "vatClassification": "IVatClassification"
  },
  "IAccountAssignmentTr": {
    "vatClassification": "IVatClassification"
  },
  "IActivity": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "IAddressGroup": {
    "shipping": "IShipping"
  },
  "IArticle": {
    "accountAssignmentPurchaseAcc": "IAccountAssignmentAcc",
    "accountAssignmentPurchaseTr": "IAccountAssignmentTr",
    "accountAssignmentSaleAcc": "IAccountAssignmentAcc",
    "accountAssignmentSaleTr": "IAccountAssignmentTr",
    "charges": "ICharge",
    "components": "IComponent",
    "serialNumbersPrepared": "ISerialNumberPrepared"
  },
  "IBankStatement": {
    "accountAssignment": "IAccountAssignment",
    "accountingItemsAcc": "BankStatementAccountingItemAccType",
    "accountingItemsTr": "BankStatementAccountingItemTrType",
    "jobOrder": "IJobOrder",
    "normalItems": "BankStatementNormalItemType",
    "partnerAddress": "BankStatementPartnerAddress",
    "payments": "IPayment",
    "vatClassification": "IVatClassification"
  },
  "ICashVoucher": {
    "accountAssignment": "IAccountAssignment",
    "accountingItemsAcc": "CashVoucherAccountingItemAccType",
    "accountingItemsTr": "CashVoucherAccountingItemTrType",
    "jobOrder": "IJobOrder",
    "normalItems": "CashVoucherNormalItemType",
    "partnerAddress": "CashVoucherPartnerAddress",
    "payments": "IPayment",
    "vatClassification": "IVatClassification"
  },
  "ICharge": {
    "article": "IArticle",
    "warehouse": "IWarehouse"
  },
  "ICompany": {
    "activities": "IActivity",
    "addressGroup": "IAddressGroup",
    "jobOrders": "IJobOrder",
    "priceLists": "IWarehouse",
    "shipping": "IShipping"
  },
  "IComponent": {
    "article": "IArticle",
    "warehouse": "IWarehouse"
  },
  "IDeliveryAddress": {
    "company": "ICompany"
  },
  "IEmployee": {
    "company": "ICompany",
    "employeeTimePeriods": "IEmployeeTimePeriod",
    "employmentRelationships": "IEmploymentRelationship"
  },
  "IEmployeeTimePeriod": {
    "healthInsuranceCompany": "ICompany"
  },
  "IEshop": {
    "categories": "IEshopCategory"
  },
  "IEshopCategory": {
    "categoryWarehouseStocks": "CategoryWarehouseStocks",
    "eshop": "IEshop",
    "parent": "IEshopCategory",
    "warehouseGroup": "IWarehouseGroup"
  },
  "IEshopItemCategory": {
    "category": "IEshopCategory",
    "eshop": "IEshop"
  },
  "IInStoreDocument": {
    "deliveryAddress": "IDeliveryAddress",
    "jobOrder": "IJobOrder",
    "partnerAddress": "IPartnerAddress",
    "paymentMeans": "IPaymentMean",
    "shipping": "IShipping",
    "stockItems": "IStockItem",
    "transferWarehouse": "IWarehouse"
  },
  "IInternalDocument": {
    "accountAssignment": "IAccountAssignment",
    "accountingItemsAcc": "InternalDocumentAccountingItemAccType",
    "jobOrder": "IJobOrder",
    "normalItems": "InternalDocumentNormalItemType",
    "partnerAddress": "IInternalDocumentPartnerAddress",
    "payments": "IPayment",
    "vatClassification": "IVatClassification"
  },
  "IInternalDocumentPartnerAddress": {
    "company": "ICompany"
  },
  "IIssuedInvoice": {
    "accountAssignment": "IAccountAssignment",
    "deliveryAddress": "IDeliveryAddress",
    "eshop": "invoicingEshop",
    "items": "IIssuedInvoiceItem",
    "jobOrder": "IJobOrder",
    "myAddress": "InvoicingMyAddress",
    "partnerAddress": "InvoicingPartnerAddress",
    "paymentMeans": "IPaymentMean",
    "payments": "IPayment",
    "proformaItems": "IProformaItem",
    "shipping": "IShipping",
    "vatClassification": "IVatClassification"
  },
  "IIssuedInvoiceItem": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "stockItem": "IStockItem",
    "supplier": "ICompany",
    "vatClassification": "IVatClassification"
  },
  "IJobOrder": {
    "activities": "IActivity",
    "company": "ICompany"
  },
  "IJournalAcc": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "IJournalTr": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "ILiability": {
    "accountAssignment": "IAccountAssignment",
    "accountingItemsAcc": "LiabilityAccountingItemAccType",
    "jobOrder": "IJobOrder",
    "normalItems": "LiabilityNormalItemType",
    "partnerAddress": "IReceivableLiabilityPartnerAddress",
    "payments": "IPayment",
    "vatClassification": "IVatClassification"
  },
  "INonMonetaryPayment": {
    "issuer": "ICompany"
  },
  "InternalDocumentAccountingItemAccType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "InternalDocumentNormalItemType": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "vatClassification": "IVatClassification"
  },
  "InternalDocumentsCollectionSegment": {
    "items": "IInternalDocument"
  },
  "invoicingEshop": {
    "eshop": "IEshop"
  },
  "InvoicingPartnerAddress": {
    "company": "ICompany"
  },
  "IOrderDocument": {
    "deliveryAddress": "IDeliveryAddress",
    "eshop": "orderEshop",
    "items": "IOrderDocumentItem",
    "jobOrder": "IJobOrder",
    "partnerAddress": "IPartnerAddress",
    "repairSupplier": "ICompany",
    "shipping": "IShipping"
  },
  "IOrderDocumentItem": {
    "article": "IArticle",
    "jobOrder": "IJobOrder",
    "partnerAddress": "IOrderDocumentItemPartnerAddress",
    "priceList": "IWarehouse",
    "subStockItems": "IOrderDocumentItem",
    "supplier": "ICompany",
    "warehouse": "IWarehouse"
  },
  "IOrderDocumentItemPartnerAddress": {
    "company": "ICompany"
  },
  "IPartnerAddress": {
    "company": "ICompany"
  },
  "IPayment": {
    "nonMonetaryPayment": "INonMonetaryPayment",
    "paymentsTr": "IPaymentTr"
  },
  "IPaymentMean": {
    "nonMonetaryPayment": "INonMonetaryPayment"
  },
  "IPaymentTr": {
    "accountAssignmentTr": "IAccountAssignmentTr",
    "jobOrder": "IJobOrder"
  },
  "IProformaItem": {
    "article": "IArticle",
    "jobOrder": "IJobOrder",
    "priceList": "IWarehouse",
    "subItems": "IProformaItem",
    "supplier": "ICompany",
    "warehouse": "IWarehouse"
  },
  "IReceivable": {
    "accountAssignment": "IAccountAssignment",
    "accountingItemsAcc": "ReceivableAccountingItemAccType",
    "jobOrder": "IJobOrder",
    "normalItems": "ReceivableNormalItemType",
    "partnerAddress": "IReceivableLiabilityPartnerAddress",
    "payments": "IPayment",
    "vatClassification": "IVatClassification"
  },
  "IReceivableLiabilityPartnerAddress": {
    "company": "ICompany"
  },
  "IReceivedInvoice": {
    "accountAssignment": "IAccountAssignment",
    "items": "IReceivedInvoiceItem",
    "jobOrder": "IJobOrder",
    "partnerAddress": "InvoicingPartnerAddress",
    "payments": "IPayment",
    "proformaItems": "IProformaItem",
    "vatClassification": "IVatClassification"
  },
  "IReceivedInvoiceItem": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "stockItem": "IStockItem",
    "vatClassification": "IVatClassification"
  },
  "ISerialNumberPrepared": {
    "jobOrder": "IJobOrder"
  },
  "IssuedDeliveryNotesCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "IssuedInquiriesCollectionSegment": {
    "items": "IOrderDocument"
  },
  "IssuedInvoicesCollectionSegment": {
    "items": "IIssuedInvoice"
  },
  "IssuedOffersCollectionSegment": {
    "items": "IOrderDocument"
  },
  "IssuedOrdersCollectionSegment": {
    "items": "IOrderDocument"
  },
  "IssuedSlipsCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "IStockItem": {
    "article": "IArticle",
    "jobOrder": "IJobOrder",
    "priceList": "IWarehouse",
    "subStockItems": "IStockItem",
    "warehouse": "IWarehouse"
  },
  "IStockTaking": {
    "filters": "IStockTakingFilter",
    "stockTakingDocuments": "IStockTakingDocument",
    "warehouseStocks": "IStockTakingWarehouseStock"
  },
  "IStockTakingDocument": {
    "items": "IStockTakingDocumentItem"
  },
  "IStockTakingDocumentItem": {
    "article": "IArticle",
    "subItems": "IStockTakingDocumentItem",
    "warehouse": "IWarehouse",
    "warehouseGroup": "IWarehouseGroup"
  },
  "IStockTakingFilter": {
    "warehouse": "IWarehouse",
    "warehouseGroup": "IWarehouseGroup"
  },
  "IStockTakingWarehouseStock": {
    "article": "IArticle",
    "warehouse": "IWarehouse",
    "warehouseGroup": "IWarehouseGroup"
  },
  "IWarehouse": {
    "accountAssignmentPurchaseAcc": "IAccountAssignmentAcc",
    "accountAssignmentPurchaseTr": "IAccountAssignmentTr",
    "accountAssignmentSaleAcc": "IAccountAssignmentAcc",
    "accountAssignmentSaleTr": "IAccountAssignmentTr",
    "warehouseGroups": "IWarehouseGroup"
  },
  "IWarehouseGroup": {
    "accountAssignmentPurchaseAcc": "IAccountAssignmentAcc",
    "accountAssignmentPurchaseTr": "IAccountAssignmentTr",
    "accountAssignmentSaleAcc": "IAccountAssignmentAcc",
    "accountAssignmentSaleTr": "IAccountAssignmentTr",
    "parentWarehouseGroup": "IWarehouseGroup",
    "warehouseGroups": "IWarehouseGroup"
  },
  "IWarehouseStock": {
    "accessories": "Accessory",
    "accountAssignmentPurchaseAcc": "IAccountAssignmentAcc",
    "accountAssignmentPurchaseTr": "IAccountAssignmentTr",
    "accountAssignmentSaleAcc": "IAccountAssignmentAcc",
    "accountAssignmentSaleTr": "IAccountAssignmentTr",
    "alternatives": "Alternative",
    "article": "IArticle",
    "eshopCategories": "IEshopItemCategory",
    "lastSupplier": "ICompany",
    "warehouse": "IWarehouse",
    "warehouseGroup": "IWarehouseGroup"
  },
  "JobOrdersCollectionSegment": {
    "items": "IJobOrder"
  },
  "JournalAccsCollectionSegment": {
    "items": "IJournalAcc"
  },
  "JournalTrsCollectionSegment": {
    "items": "IJournalTr"
  },
  "LiabilitiesCollectionSegment": {
    "items": "ILiability"
  },
  "LiabilityAccountingItemAccType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "LiabilityNormalItemType": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "vatClassification": "IVatClassification"
  },
  "NonMonetaryPaymentsCollectionSegment": {
    "items": "INonMonetaryPayment"
  },
  "OrderDocumentServiceRepair": {
    "deliveryAddress": "IDeliveryAddress",
    "eshop": "orderEshop",
    "items": "OrderDocumentServiceRepairItem",
    "jobOrder": "IJobOrder",
    "partnerAddress": "IPartnerAddress",
    "repairSupplier": "ICompany",
    "shipping": "IShipping"
  },
  "OrderDocumentServiceRepairItem": {
    "accountAssignmentAcc": "IAccountAssignmentAcc",
    "accountAssignmentTr": "IAccountAssignmentAcc",
    "article": "IArticle",
    "jobOrder": "IJobOrder",
    "partnerAddress": "IOrderDocumentItemPartnerAddress",
    "priceList": "IWarehouse",
    "subStockItems": "IOrderDocumentItem",
    "supplier": "ICompany",
    "vatClassification": "IVatClassification",
    "warehouse": "IWarehouse"
  },
  "orderEshop": {
    "eshop": "IEshop"
  },
  "ProductionNotesCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "Query": {
    "accountAssignmentAccs": "AccountAssignmentAccsCollectionSegment",
    "accountAssignmentTrs": "AccountAssignmentTrsCollectionSegment",
    "activities": "ActivitiesCollectionSegment",
    "articles": "ArticlesCollectionSegment",
    "bankStatements": "BankStatementsCollectionSegment",
    "cashVouchers": "CashVouchersCollectionSegment",
    "companies": "CompaniesCollectionSegment",
    "employees": "EmployeesCollectionSegment",
    "eshops": "EshopsCollectionSegment",
    "internalDocuments": "InternalDocumentsCollectionSegment",
    "issuedDeliveryNotes": "IssuedDeliveryNotesCollectionSegment",
    "issuedInquiries": "IssuedInquiriesCollectionSegment",
    "issuedInvoices": "IssuedInvoicesCollectionSegment",
    "issuedOffers": "IssuedOffersCollectionSegment",
    "issuedOrders": "IssuedOrdersCollectionSegment",
    "issuedSlips": "IssuedSlipsCollectionSegment",
    "jobOrders": "JobOrdersCollectionSegment",
    "journalAccs": "JournalAccsCollectionSegment",
    "journalTrs": "JournalTrsCollectionSegment",
    "liabilities": "LiabilitiesCollectionSegment",
    "nonMonetaryPayments": "NonMonetaryPaymentsCollectionSegment",
    "productionNotes": "ProductionNotesCollectionSegment",
    "receivables": "ReceivablesCollectionSegment",
    "receivedDeliveryNotes": "ReceivedDeliveryNotesCollectionSegment",
    "receivedInquiries": "ReceivedInquiriesCollectionSegment",
    "receivedInvoices": "ReceivedInvoicesCollectionSegment",
    "receivedOffers": "ReceivedOffersCollectionSegment",
    "receivedOrders": "ReceivedOrdersCollectionSegment",
    "receivedSlips": "ReceivedSlipsCollectionSegment",
    "repairs": "RepairsCollectionSegment",
    "saleSlips": "SaleSlipsCollectionSegment",
    "services": "ServicesCollectionSegment",
    "shippings": "ShippingsCollectionSegment",
    "stockTakingDocuments": "StockTakingDocumentsCollectionSegment",
    "stockTakings": "StockTakingsCollectionSegment",
    "transferNotes": "TransferNotesCollectionSegment",
    "vatClassifications": "VatClassificationsCollectionSegment",
    "warehouses": "WarehousesCollectionSegment",
    "warehouseStocks": "WarehouseStocksCollectionSegment"
  },
  "ReceivableAccountingItemAccType": {
    "company": "ICompany",
    "jobOrder": "IJobOrder"
  },
  "ReceivableNormalItemType": {
    "accountAssignment": "IAccountAssignment",
    "jobOrder": "IJobOrder",
    "vatClassification": "IVatClassification"
  },
  "ReceivablesCollectionSegment": {
    "items": "IReceivable"
  },
  "ReceivedDeliveryNotesCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "ReceivedInquiriesCollectionSegment": {
    "items": "IOrderDocument"
  },
  "ReceivedInvoicesCollectionSegment": {
    "items": "IReceivedInvoice"
  },
  "ReceivedOffersCollectionSegment": {
    "items": "IOrderDocument"
  },
  "ReceivedOrdersCollectionSegment": {
    "items": "IOrderDocument"
  },
  "ReceivedSlipsCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "RepairsCollectionSegment": {
    "items": "OrderDocumentServiceRepair"
  },
  "SaleSlipsCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "ServicesCollectionSegment": {
    "items": "OrderDocumentServiceRepair"
  },
  "ShippingsCollectionSegment": {
    "items": "IShipping"
  },
  "StockTakingDocumentsCollectionSegment": {
    "items": "IStockTakingDocument"
  },
  "StockTakingsCollectionSegment": {
    "items": "IStockTaking"
  },
  "TransferNotesCollectionSegment": {
    "items": "IInStoreDocument"
  },
  "VatClassificationsCollectionSegment": {
    "items": "IVatClassification"
  },
  "WarehousesCollectionSegment": {
    "items": "IWarehouse"
  },
  "WarehouseStocksCollectionSegment": {
    "items": "IWarehouseStock"
  }
};

/**
 * type → space-separated names of the remaining (non-restricted) fields of the
 * types in FIELD_TYPES whose subtree cannot contain a restricted field. A field
 * that is in none of the maps is unknown to this schema version (newer API);
 * the stripper then falls back to matching restricted field names.
 */
export const OTHER_FIELDS: Readonly<Record<string, string>> = {
  "Accessory": "alternativeType componentAmount description isSymetric sequence",
  "AccountAssignmentAccsCollectionSegment": "pageInfo totalCount",
  "AccountAssignmentTrsCollectionSegment": "pageInfo totalCount",
  "ActivitiesCollectionSegment": "pageInfo totalCount",
  "Alternative": "alternativeType componentAmount description isSymetric sequence",
  "ArticlesCollectionSegment": "pageInfo totalCount",
  "BankStatementAccountingItemAccType": "accountCredits accountDebits amount centre description identificationNumber note operation pairingSymbol priceType vatRate",
  "BankStatementAccountingItemTrType": "accountMovement amount centre description identificationNumber note operation priceType variableSymbol vatRate",
  "BankStatementNormalItemType": "amount amountUnit centre description note operation priceType reverseChargeCode reverseChargeRange sequence unitPrice unitPriceHc vatRate",
  "BankStatementPartnerAddress": "address bankAccount identificationNumber vatIdentificationNumber",
  "BankStatementsCollectionSegment": "pageInfo totalCount",
  "CashVoucherAccountingItemAccType": "accountCredits accountDebits amount centre description identificationNumber note operation pairingSymbol priceType vatRate",
  "CashVoucherAccountingItemTrType": "accountMovement amount centre description identificationNumber note operation priceType variableSymbol vatRate",
  "CashVoucherNormalItemType": "amount amountUnit centre description note operation priceType reverseChargeCode reverseChargeRange sequence unitPrice unitPriceHc vatRate",
  "CashVoucherPartnerAddress": "address identificationNumber vatIdentificationNumber",
  "CashVouchersCollectionSegment": "pageInfo totalCount",
  "CategoryWarehouseStocks": "isDeleted isNoPublic lastChange",
  "CompaniesCollectionSegment": "pageInfo totalCount",
  "EmployeesCollectionSegment": "pageInfo totalCount",
  "EshopsCollectionSegment": "pageInfo totalCount",
  "IAccountAssignmentAcc": "accountCredits accountDebits description lastChangeDate lastChangeTime note shortCut type vatAccounting year",
  "IAccountAssignmentTr": "accountMovement description lastChangeDate lastChangeTime note shortCut type vatAccountingTr year",
  "IActivity": "activityName activityTerm activityType centre dateOfEnd dateOfStart description documentNumber documentTotalAmount documentType employee isActivity isDone lastChange note operation timeOfEnd timeOfStart user yearFolder",
  "IAddressGroup": "addressKeys creditValue dealerGroup discount id individualDiscount insured isCredit isDiscount isMaturityLiabilities isMaturityReceivables isPaymentMethod isPrivatePerson isSendMail isSendReminders isShipping isShippingMethod maturityLiabilitiesDays maturityReceivablesDays name note operations paymentMethod priceLevels priceLists shippingClass shippingListServices shippingMethod shippingPayment shippingPayroll shippingType shortCut userFields",
  "IArticle": "articleItemType attachedDocuments barCode barCodeType calculationSalePrice catalogue coefficientMinorMeasureUnit1 coefficientMinorMeasureUnit2 combinedNomenclature countryOfOrigin decimalPlacesMeasureUnit description eetRegime extendedDescription1 extendedDescription2 extendedDescription3 guid id isCheckMaximumQuantity isCheckMinimumQuantity isGoodsKitchen isRecordSerialNumber isSettingFromArticle language1 language1_MainMeasureUnit language1_MinorMeasureUnit1 language1_MinorMeasureUnit2 language2 language2_MainMeasureUnit language2_MinorMeasureUnit1 language2_MinorMeasureUnit2 language3 language3_MainMeasureUnit language3_MinorMeasureUnit1 language3_MinorMeasureUnit2 largePicture lastChange mainMeasureUnit maximumQuantity minimumQuantity minorMeasureUnit1 minorMeasureUnit2 note note1 note2 note3 operations parameters plu priceLevels purchaseMeasureUnit purchaseVatRate reverseChargeCode salesMeasureUnit salesVatRate shortcut smallPicture vatRateSpecialRegime vatSpecialRegime volume warehouseStockType warranty warrantyType weight",
  "IBankStatement": "attachedDocuments bankAccount bankStatementId bankStatementNumber cancel centre constantSymbol currency dateOfAccountingEvent dateOfIssue dateOfPayment dateOfTaxing dateOfVatApplication description documentNumber documentType email exchangeRate exchangeRateAmount flagLinks id isDeleted isExpense isLock isNotAccounting isPaymentPayroll isPriceCorrection issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation ossCountry pairingSymbol phoneNumber receivedDocumentNumber registrationNumber relatedDocuments specificSymbol totalWithVat totalWithVatHc variableSymbol vatRateSummary vatRateSummaryHc year",
  "ICashVoucher": "attachedDocuments barCode cancel cashBox centre currency dateOfAccountingEvent dateOfIssue dateOfPayment dateOfTaxing dateOfVatApplication description documentNumber documentType email exchangeRate exchangeRateAmount flagLinks guid id isDeleted isExpense isLock isNotAccounting isPaymentPayroll isPriceCorrection isSimplifiedTaxReceipt issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation ossCountry pairingSymbol phoneNumber receivedDocumentNumber registrationNumber relatedDocuments stateReverseCharge totalWithVat totalWithVatHc variableSymbol vatRateSummary vatRateSummaryHc year",
  "ICharge": "chargeAmount sequence",
  "ICompany": "accountNumber addressKeys attachedDocuments bankAccount bankAccounts bankCode bankName billingAddress branches businessAddress code contact contactPerson contactPersons creditValue dataBoxId dataBoxName deliveryAddress discount email emailCopy emailHidden eshop executiveSecretary faxClapper faxNumber faxPrefix flagLinks guid id identificationNumber isCredit isDiscount isdocCatalogue isdocDocumentDesignation isdocPlu isdocProductIdentifier isMaturityLiabilities isMaturityReceivables isPaymentMethod isPerson isSendMail isSendReminders isShipping isShippingMethod isVatPayer lastChangeDate lastChangeTime lastDocumentDateOfIssue lastDocumentNumber lastSendMail maturityLiabilitiesDays maturityReceivablesDays message mobileNumber mobilePrefix note operations paymentMethod phoneClapper phoneNumber phonePrefix priceLevels shippingMethod shippingType specificSymbol type userFields variableSymbol vatIdentificationNumber www",
  "IComponent": "componentAmount sequence",
  "IDeliveryAddress": "address branch contactPersonName",
  "IEmployee": "birthNumber contactPerson firstName id lastChange lastName note personalNumber titleAfter titleBefore",
  "IEmployeeTimePeriod": "bankAccount birthNumber citizenshipState citizenshipStateName contactAddress dateFrom dateOfBirth dateTo education email employmentCodeChar2 employmentCodeChar3 firstName id isTaxNonResident lastName maidenName maritalStatus mobile nationality otherLastNames personalDocumentNumber personalDocumentType phone placeOfBirth residenceAddress sex specificSymbol stateNameOfBirth stateOfBirth titleAfter titleBefore variableSymbol",
  "IEmploymentRelationship": "centre dateOfEnd dateOfEntry dateOfStart description employmentRelationshipTimePeriods employmentType id lastChange",
  "IEshop": "basicPrice dealerA dealerB dealerC dealerD email emailCopy emailHidden emailOptions emailSubject exportMaxRecords ftpDirImpRep ftpExpApl ftpImpApl ftpImpAplRep ftpPort ftpRmExpDataDir ftpRmExpPicDir ftpRmImpDir ftpServerName ftpUserName ftpUserPassword guid invoiceForeignType invoiceOssType invoiceRchType isAllPriceLevels isBlueLabels isFtpExpApl isFtpImpApl isFtpImpAplRep isFtpPassive isLogFileEnabled isSendResult isShowEntity isZip lastChange logFile pictureName realStockQuantity sendStock shopId shopName shopSequence shoptet_Email shoptet_Id shoptet_LastGetCredit shoptet_LastGetInvoice shoptet_LastGetOrder shoptet_LastGetProforma shoptet_LastPostOrder shopType unc uncExpDataDir uncExpName uncExpPicDir uncImpDir uncImpName uncRemImpAppAft uncRemImpRep",
  "IEshopCategory": "description eshopCategoryGuid isNoPublic lastChange name note type",
  "IEshopItemCategory": "isDeleted isNoPublic lastChange",
  "IInStoreDocument": "attachedDocuments barCode cashVoucherId cashVoucherNumber centre currency dateOfIntrastat dateOfIssue dateOfStockMovement deliveryTerm description destinationDispatchCountry differentVatIdentificationNumber documentNumber documentTitle documentType domesticTransport email exchangeRate exchangeRateAmount fiscalDeadline fiscalDocumentId fiscalTotalWithVat fiscalType flagLinks foreignTransport guid id idokladAgenda idokladDocumentId invoiceDocumentNumber isFiscal isLock isNotAccounting isSentToFiscal issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation orderNumber ossCountry pairingSymbol percentageDiscount phoneNumber receivedDocumentNumber relatedDocuments shippingType textBeforePrices textBehindPrices totalPurchasePrice totalPurchasePriceProduction totalRoundingMode totalRoundingSystem totalWithVat totalWithVatHc transactionType typeOfTransport userFields variableSymbol vatRateSummary vatRateSummaryHc vatRoundingMode vatRoundingSystem withoutVatIdentificationNumber year",
  "IInternalDocument": "attachedDocuments cancel centre creditNumber currency dateOfAccountingEvent dateOfTaxing dateOfVatApplication description documentNumber documentType email exchangeRate exchangeRateAmount flagLinks id isDeleted isLock isNotAccounting isPriceCorrection issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation ossCountry pairingSymbol phoneNumber receivedDocumentNumber relatedDocuments totalWithVat totalWithVatHc variableSymbol vatRateSummary vatRateSummaryHc wagePostingDocument wagePostingItem wagePostingMonth wagePostingYear year",
  "IInternalDocumentPartnerAddress": "address identificationNumber vatIdentificationNumber vatIdentificationNumberSk",
  "IIssuedInvoice": "amountOfAdvances amountOfAdvancesHc amountToPay amountToPayHc attachedDocuments barCode cancel centre constantSymbol currency dateOfAccountingEvent dateOfCreditNote dateOfFirstReminder dateOfIntrastat dateOfIssue dateOfLastReminder dateOfMaturity dateOfPayment dateOfSecondReminder dateOfSettleBy dateOfSettled dateOfSettleFirst dateOfStockMovement dateOfTaxing dateOfVatApplication deliveryNoteTextBeforePrices deliveryNoteTextBehindPrices deliveryTerm description destinationCountry differentVatIdentificationNumber documentNumber documentType domesticTransport email exchangeRate exchangeRateAmount flagLinks foreignTransport guid id idokladAgenda idokladDocumentId invoiceTextBeforePrices invoiceTextBehindPrices invoiceType isBilled isCreditNote isDeleted isLock isNotAccounting isPriceCorrection isSimplifiedTaxReceipt issuedUser isTextBeforePricesFromInvoice isTextBehindPricesFromInvoice lastChangeDate lastChangeTime maxReminderCount numericalSerie numericalSerieSequence operation orderNumber ossCountry pairingSymbol paymentDocumentNumber paymentMethod payOn percentageDiscount phoneNumber registrationNumber relatedDocuments remainingAmountToPay remainingAmountToPayHc shippingMethod shippingType specificSymbol totalWithVatHc transactionType typeOfTransport userFields variableSymbol vatRateSummary vatRateSummaryHc year",
  "IIssuedInvoiceItem": "amount amountUnit barCode catalogue centre countryOfOrigin dateOfDepositTax dateOfExpiration dateOfPurchase depositItem description discountPercentage docIdDepositRateDifference isCosts isDeposit isInverse isNotDepositRateDifference isTaxed isUserPrice note operation plu priceType reverseChargeCode sequence serialNumber shortCut transactionType type unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "IJobOrder": "attachedDocuments companyName dateOfHandOver dateOfPlannedHandOver dateOfPlannedStart dateOfStart flags id isBusinessCase isWarranty jobOrderType lastChange name note numericalSerie numericalSerieSequence orderNumber rating responsibleEmployee shortCut state user warrantyTo year",
  "IJournalAcc": "accountCredits accountDebits amount amountHc centre currency date dateOfTaxing description exchangeRate exchangeRateAmount flagLinks id identificationNumber isDeleted isFree issuedUser lastChangeDate lastChangeTime note operation pairingSymbol srcDocumentId srcDocumentNumber srcDocumentType year",
  "IJournalTr": "accountMovement amount amountHc centre currency date description exchangeRate exchangeRateAmount flagLinks id identificationNumber isClosingRepair isDeleted isFree issuedUser lastChangeDate lastChangeTime note operation paidDocumentId paidDocumentType paidDocumentYearDirectory srcDocumentId srcDocumentNumber srcDocumentType type variableSymbol year",
  "ILiability": "attachedDocuments barCode cancel centre constantSymbol currency dateOfAccountingEvent dateOfCreditNote dateOfFirstReminder dateOfIssue dateOfLastReminder dateOfMaturity dateOfPayment dateOfSecondReminder dateOfTaxing dateOfVatApplication description documentNumber documentType email exchangeRate exchangeRateAmount flagLinks id isCreditNote isDeleted isLock isNotAccounting isPriceCorrection isRestraining issuedUser lastChangeDate lastChangeTime maxReminderCount note numericalSerie numericalSerieSequence operation pairingSymbol payFrom paymentDocumentNumber phoneNumber receivedDocumentNumber relatedDocuments remainingAmountToPay remainingAmountToPayHc specificSymbol totalWithVat totalWithVatHc variableSymbol vatRateSummary vatRateSummaryHc wagePostingDocument wagePostingItem wagePostingMonth wagePostingYear year",
  "INonMonetaryPayment": "amount code description documentTypeCashout documentTypeDeposit documentTypeInversion documentTypePayment hotKeyNumber lastChange qrPayment type variableSymbol",
  "InternalDocumentAccountingItemAccType": "accountCredits accountDebits amount centre description identificationNumber note operation pairingSymbol priceType vatRate",
  "InternalDocumentNormalItemType": "amount amountUnit centre description note operation priceType reverseChargeCode reverseChargeRange sequence unitPrice unitPriceHc vatRate",
  "InternalDocumentsCollectionSegment": "pageInfo totalCount",
  "invoicingEshop": "documentId isNew isRequestCancel note shopId",
  "InvoicingMyAddress": "accountNumber bankCode bankName billingAddress businessAddress email faxClapper faxNumber faxPrefix identificationNumber mobileNumber mobilePrefix phoneClapper phoneNumber phonePrefix vatIdentificationNumber www",
  "InvoicingPartnerAddress": "bankAccount billingAddress businessAddress contactPerson contactPersonName identificationNumber vatIdentificationNumber",
  "IOrderDocument": "assumedPriceRepair attachedDocuments barCode centre currency dateOfIssue dateOfSettleBy dateOfSettled dateOfSettleFirst deliveryMethod deliveryTerm depositAmount description destinationDispatchCountry differentVatIdentificationNumber documentNumber documentTitle documentType email exchangeRate exchangeRateAmount fault flagLinks id isFixedPrices isNoteDisplayed isNotReserved issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation ossCountry paymentMethod percentageDiscount phoneNumber receivedDocumentNumber receptionMethod receptionStatus relatedDocuments removalMethod repairTotalWithVat repairTotalWithVatHc repairVatRateSummary repairVatRateSummaryHc serviceMode serviceRepairType shippingMethod shippingType textBeforePrices textBehindPrices totalRoundingMode totalRoundingSystem totalWithVat totalWithVatHc transactionType type typeOfTransport userField1 userField2 userField3 userFields variableSymbol vatRateSummary vatRateSummaryHc vatRoundingMode vatRoundingSystem year",
  "IOrderDocumentItem": "amount amountMovementUnit amountUnit barCode barCodeType catalogue centre coefficientMovementUnit countryOfOrigin dateOfExpiration dateOfIssue dateOfPurchase dateOfSettleBy dateOfSettled dateOfSettleFirst decimalPlacesMeasureUnit description discountPercentage estimatedPurchasePrice isNotReserved isUserPrice itemSerialNumbers movementUnit note operation plu priceLevel priceMovementUnit priceType remainAmount sequence serialNumber shortCut subItemAmount transactionType unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "IOrderDocumentItemPartnerAddress": "billingAddress contactPersonName identificationNumber vatIdentificationNumber",
  "IPartnerAddress": "billingAddress businessAddress contactPerson contactPersonName identificationNumber vatIdentificationNumber",
  "IPayment": "note paidDocumentAmount paidDocumentCurrency paidDocumentExchangeRate paidDocumentExchangeRateAmount paidDocumentId paidDocumentType paidDocumentYear paymentDocumentAmount paymentDocumentAmountHc paymentDocumentCurrency paymentDocumentExchangeRate paymentDocumentExchangeRateAmount paymentDocumentId paymentDocumentType paymentDocumentYear paymentMethod paymentMovement rateDifferenceInternalDocumentId rateDifferenceType revaluation",
  "IPaymentMean": "amount price year",
  "IPaymentTr": "baseAmount centre operation rateDifferenceBaseAmount rateDifferenceVat_3 rateDifferenceVat_4 rateDifferenceVat_5 rateDifferenceVat_6 rateDifferenceVatBasic rateDifferenceVatReduced vat_3 vat_4 vat_5 vat_6 vatBasic vatReduced",
  "IProformaItem": "amount amountMovementUnit amountUnit barCode barCodeType catalogue centre coefficientMovementUnit countryOfOrigin dateOfExpiration dateOfIssue dateOfPurchase dateOfSettleBy dateOfSettled dateOfSettleFirst decimalPlacesMeasureUnit description discountPercentage estimatedPurchasePrice isNotReserved isUserPrice itemSerialNumbers movementUnit note operation plu priceLevel priceMovementUnit priceType remainAmount sequence serialNumber shortCut subItemAmount transactionType unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "IReceivable": "attachedDocuments barCode cancel centre constantSymbol currency dateOfAccountingEvent dateOfCreditNote dateOfFirstReminder dateOfIssue dateOfLastReminder dateOfMaturity dateOfPayment dateOfSecondReminder dateOfTaxing dateOfVatApplication description documentNumber documentType email exchangeRate exchangeRateAmount flagLinks id isCreditNote isDeleted isLock isNotAccounting isPriceCorrection isRestraining issuedUser lastChangeDate lastChangeTime maxReminderCount note numericalSerie numericalSerieSequence operation orderNumber ossCountry pairingSymbol paymentDocumentNumber payOn phoneNumber registrationNumber relatedDocuments remainingAmountToPay remainingAmountToPayHc specificSymbol totalWithVat totalWithVatHc variableSymbol vatRateSummary vatRateSummaryHc year",
  "IReceivableLiabilityPartnerAddress": "address bankAccount identificationNumber vatIdentificationNumber vatIdentificationNumberSk",
  "IReceivedInvoice": "amountOfAdvances amountOfAdvancesHc amountToPay amountToPayHc attachedDocuments barCode cancel centre constantSymbol currency dateOfAccountingEvent dateOfCreditNote dateOfFirstReminder dateOfIntrastat dateOfIssue dateOfLastReminder dateOfMaturity dateOfPayment dateOfSecondReminder dateOfSettleBy dateOfSettled dateOfSettleFirst dateOfStockMovement dateOfTaxing dateOfVatApplication deliveryTerm description dispatchCountry documentNumber documentType domecticTransport email exchangeRate exchangeRateAmount flagLinks foreignTransport guid id idokladAgenda idokladDocumentId invoiceType isBilled isCreditNote isDeleted isLock isNotAccounting isPriceCorrection issuedUser lastChangeDate lastChangeTime maxReminderCount note numericalSerie numericalSerieSequence operation pairingSymbol payFrom paymentDocumentNumber paymentMethod percentageDiscount phoneNumber receivedDocumentNumber relatedDocuments remainingAmountToPay remainingAmountToPayHc specificSymbol stateReverseCharge totalWithVatHc transactionType typeOfTransport userFields variableSymbol vatRateSummary vatRateSummaryHc year",
  "IReceivedInvoiceItem": "amount amountUnit barCode catalogue centre countryOfOrigin dateOfDepositTax dateOfExpiration depositItem description discountPercentage docIdDepositRateDifference isCosts isDeposit isInverse isNotDepositRateDifference isTaxed isUserPrice note operation plu priceType reverseChargeCode sequence serialNumber shortCut transactionType type unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "ISerialNumberPrepared": "barCode note serialNumber",
  "IShipping": "name note shortCut types",
  "IssuedDeliveryNotesCollectionSegment": "pageInfo totalCount",
  "IssuedInquiriesCollectionSegment": "pageInfo totalCount",
  "IssuedInvoicesCollectionSegment": "pageInfo totalCount",
  "IssuedOffersCollectionSegment": "pageInfo totalCount",
  "IssuedOrdersCollectionSegment": "pageInfo totalCount",
  "IssuedSlipsCollectionSegment": "pageInfo totalCount",
  "IStockItem": "accountCredits accountDebits amount amountMovementUnit amountUnit barCode barCodeType catalogue centre coefficientMovementUnit countryOfOrigin dateOfStockMovement decimalPlacesMeasureUnit description discountPercentage documentId documentType eetRegime intrastatCorrectionPrice isCosts isReverse isUserPrice itemSerialNumbers movementUnit note operation plu priceLevel priceMovementUnit priceType sequence shortCut stockItemType subItemAmount transactionType unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "IStockTaking": "attachedDocuments committeeMembers correctionDocumentType dateOfClosed dateOfLastLoading dateOfSettlement dateOfStockTaking description filter id issuedDocumentId issuedDocumentNumber note receivedDocumentId receivedDocumentNumber salePriceDeficiency salePriceRecordStatus salePriceStockTakingStatus salePriceSurplus state stockPriceDeficiency stockPriceRecordStatus stockPriceStockTakingStatus stockPriceSurplus stockTakingNumber stockTakingType year",
  "IStockTakingDocument": "checkedByEmployee description id issuedByEmployee lastChangeDate lastChangeTime note stockTakingDocumentId stockTakingId year",
  "IStockTakingDocumentItem": "componentAmount description inventoryAmount itemSerialNumbers measureUnit serialNumbersAmount shortCut type year",
  "IStockTakingFilter": "filterType",
  "IStockTakingWarehouseStock": "barCode catalogue description differenceQuantity differenceStockPrice isDocument isStockTaking mainMeasureUnit plu recordQuantity salePrice shortCut stockPrice stockTakingQuantity type warehouseGroupName warehouseName",
  "IVatClassification": "assetsInfluence controlReportInsolvency controlReportLimit controlReportOtherPersons controlReportRatio controlReportRegime controlReportVatPersons dateFrom description fulfillmentCode isCsw isNoCoefficient isWithoutReduce lastChangeDate lastChangeTime measureUnit moss note reverseChargeCode shortCut shortCutPredecessor shortCutSuccesor type vatPeriod vatReturnRow",
  "IWarehouse": "accountDeficiencyGoods accountDeficiencyMaterial accountDeficiencyOther accountDeficiencyProduction accountIssuedDeliveryNoteGoods accountIssuedDeliveryNoteMaterial accountIssuedDeliveryNoteOther accountIssuedDeliveryNoteProduction accountIssuedDeliveryNotesOption accountIssueSlipGoods accountIssueSlipMaterial accountIssueSlipOther accountIssueSlipProduction accountProductionNoteGoods accountProductionNoteMaterial accountProductionNoteOther accountProductionNoteProductionIncome accountProductionNoteProductionIssue accountReceivedDeliveryNoteGoods accountReceivedDeliveryNoteMaterial accountReceivedDeliveryNoteOther accountReceivedDeliveryNoteProduction accountReceivedDeliveryNotesOption accountReceivedSlipGoods accountReceivedSlipMaterial accountReceivedSlipOther accountReceivedSlipProduction accountSaleSlipGoods accountSaleSlipMaterial accountSaleSlipOther accountSaleSlipProduction accountSaleSlipsOption accountSurplusGoods accountSurplusMaterial accountSurplusOther accountSurplusProduction calculationSalePrice centre choiceSalePrice choiceSupply code eetRegime guid id isAllowedNegativeQuantity isCheckMaximumQuantity isCheckMinimumQuantity isNotAlert isPreferred isSalesPriceList lastChange maximumQuantity minimumQuantity name operations priceLevels purchaseMeasureUnit purchaseVatRate recalculation salesMeasureUnit salesVatRate stockAccountGoods stockAccountMaterial stockAccountOther stockAccountProduction validFrom validTo valuationMethod vatRateSpecialRegime vatSpecialRegime warehouseStockType warehouseType",
  "IWarehouseGroup": "accountDeficiencyGoods accountDeficiencyMaterial accountDeficiencyOther accountDeficiencyProduction accountIssuedDeliveryNoteGoods accountIssuedDeliveryNoteMaterial accountIssuedDeliveryNoteOther accountIssuedDeliveryNoteProduction accountIssuedDeliveryNotesOption accountIssueSlipGoods accountIssueSlipMaterial accountIssueSlipOther accountIssueSlipProduction accountProductionIssueSlipGoods accountProductionIssueSlipMaterial accountProductionIssueSlipOther accountProductionIssueSlipProduction accountProductionNoteGoods accountProductionNoteMaterial accountProductionNoteOther accountProductionNoteProductionIncome accountProductionNoteProductionIssue accountProductionReceivedSlipGoods accountProductionReceivedSlipMaterial accountProductionReceivedSlipOther accountProductionReceivedSlipProduction accountReceivedDeliveryNoteGoods accountReceivedDeliveryNoteMaterial accountReceivedDeliveryNoteOther accountReceivedDeliveryNoteProduction accountReceivedDeliveryNotesOption accountReceivedSlipGoods accountReceivedSlipMaterial accountReceivedSlipOther accountReceivedSlipProduction accountSaleSlipGoods accountSaleSlipMaterial accountSaleSlipOther accountSaleSlipProduction accountSaleSlipsOption accountSurplusGoods accountSurplusMaterial accountSurplusOther accountSurplusProduction calculationSalePrice eetRegime id isCheckMaximumQuantity isCheckMinimumQuantity isHiddenGroup isRangeOnPlu isSettingFromWarehouse isUnassignedGroup maximumQuantity minimumQuantity name note operations pluMax pluMin pluPrefixGroupId priceLevels purchaseMeasureUnit purchaseVatRate salesMeasureUnit salesVatRate shortCut stockAccountGoods stockAccountMaterial stockAccountOther stockAccountProduction uniqueId userFields vatRateSpecialRegime vatSpecialRegime warehouseStockType",
  "IWarehouseStock": "accountDeficiency accountIssuedDeliveryNote accountIssueSlip accountProductionNoteIncome accountProductionNoteIssue accountReceivedDeliveryNote accountReceivedSlip accountSaleSlip accountSurplus articleId attachedDocuments barCode catalogue dateLastInventory dateLastPurchase dateLastSale definitionBasicSalePrice definitionSalePrices description discount eetRegime flagLinks id isCheckMaximumQuantity isCheckMinimumQuantity isFixedPurchasePrice isNotPercentageDiscount isNotSell isNovelty isPermanentSupllier isPreparing isSale lastChangeDate lastChangeTime lastPurchasePrice mainMeasureUnit maximumQuantity minimumQuantity note operations ordered plu producer purchaseMeasureUnit purchasePrice purchaseVatRate quantityLastInventory reserved salesMeasureUnit salesVatRate serialNumbers shortCut stockAccount stockQuantity userFields vatRateSpecialRegime vatSpecialRegime warehouseStockType wwwDescription wwwDetailedDescription",
  "JobOrdersCollectionSegment": "pageInfo totalCount",
  "JournalAccsCollectionSegment": "pageInfo totalCount",
  "JournalTrsCollectionSegment": "pageInfo totalCount",
  "LiabilitiesCollectionSegment": "pageInfo totalCount",
  "LiabilityAccountingItemAccType": "accountCredits accountDebits amount centre description identificationNumber note operation pairingSymbol priceType vatRate",
  "LiabilityNormalItemType": "amount amountUnit centre description note operation priceType reverseChargeCode reverseChargeRange sequence unitPrice unitPriceHc vatRate",
  "NonMonetaryPaymentsCollectionSegment": "pageInfo totalCount",
  "OrderDocumentServiceRepair": "assumedPriceRepair attachedDocuments barCode centre currency dateOfIssue dateOfSettleBy dateOfSettled dateOfSettleFirst deliveryMethod deliveryTerm depositAmount description destinationDispatchCountry differentVatIdentificationNumber documentNumber documentTitle documentType email exchangeRate exchangeRateAmount fault flagLinks id isFixedPrices isNoteDisplayed isNotReserved issuedUser lastChangeDate lastChangeTime note numericalSerie numericalSerieSequence operation ossCountry paymentMethod percentageDiscount phoneNumber receivedDocumentNumber receptionMethod receptionStatus relatedDocuments removalMethod repairTotalWithVat repairTotalWithVatHc repairVatRateSummary repairVatRateSummaryHc serviceMode serviceRepairType shippingMethod shippingType textBeforePrices textBehindPrices totalRoundingMode totalRoundingSystem totalWithVat totalWithVatHc transactionType type typeOfTransport userField1 userField2 userField3 userFields variableSymbol vatRateSummary vatRateSummaryHc vatRoundingMode vatRoundingSystem year",
  "OrderDocumentServiceRepairItem": "accountCredits accountDebits amount amountMovementUnit amountUnit amountUnitCounter barCode barCodeType catalogue centre coefficientMovementUnit counter countryOfOrigin dateOfExpiration dateOfIssue dateOfPurchase dateOfSettleBy dateOfSettled dateOfSettleFirst decimalPlacesMeasureUnit description discountPercentage estimatedPurchasePrice isNotReserved isSettled isUserPrice itemSerialNumbers movementUnit note operation plu priceLevel priceMovementUnit priceType purchaseDocumentId remainAmount sequence serialNumber settlementMethod shortCut subItemAmount transactionType unitPrice unitPriceHc vatRate vatRateSpecialRegime vatSpecialRegime warranty warrantyType weight year",
  "orderEshop": "documentId isConfirmCancel isNew isRequestCancel note state",
  "ProductionNotesCollectionSegment": "pageInfo totalCount",
  "Query": "accountCharts accountMovements addressKeys agendas bankAccountCashBoxes banks centres combinedNomenclatures constantSymbols countries currencies definitionXMLTransfers employmentType exchangeLists importStatus jobOrderTypes municipalityPostalCodes numericalSeries operations parameters priceLevels stockTakingTypes vatAccountingAccs vatAccountingTrs years",
  "ReceivableAccountingItemAccType": "accountCredits accountDebits amount centre description identificationNumber note operation pairingSymbol priceType vatRate",
  "ReceivableNormalItemType": "amount amountUnit centre description note operation priceType reverseChargeCode reverseChargeRange sequence unitPrice unitPriceHc vatRate",
  "ReceivablesCollectionSegment": "pageInfo totalCount",
  "ReceivedDeliveryNotesCollectionSegment": "pageInfo totalCount",
  "ReceivedInquiriesCollectionSegment": "pageInfo totalCount",
  "ReceivedInvoicesCollectionSegment": "pageInfo totalCount",
  "ReceivedOffersCollectionSegment": "pageInfo totalCount",
  "ReceivedOrdersCollectionSegment": "pageInfo totalCount",
  "ReceivedSlipsCollectionSegment": "pageInfo totalCount",
  "RepairsCollectionSegment": "pageInfo totalCount",
  "SaleSlipsCollectionSegment": "pageInfo totalCount",
  "ServicesCollectionSegment": "pageInfo totalCount",
  "ShippingsCollectionSegment": "pageInfo totalCount",
  "StockTakingDocumentsCollectionSegment": "pageInfo totalCount",
  "StockTakingsCollectionSegment": "pageInfo totalCount",
  "TransferNotesCollectionSegment": "pageInfo totalCount",
  "VatClassificationsCollectionSegment": "pageInfo totalCount",
  "WarehousesCollectionSegment": "pageInfo totalCount",
  "WarehouseStocksCollectionSegment": "pageInfo totalCount"
};
