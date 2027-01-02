/**
 * Shared selection sets (field lists, not GraphQL documents) interpolated
 * into the query documents of graphql/queries/. Kept outside queries/ so
 * every export there stays a complete, parseable document.
 */

/**
 * Full selection of a document's payments (`IPayment`, #43): payment document,
 * method, amounts in payment / paid document / home currency, exchange rates,
 * currencies, rate difference, non-monetary payment and note. Shared by every
 * detail query whose type has `payments` (issued / received invoice,
 * liability, receivable) so they never drift apart.
 */
export const PAYMENT_DETAIL_FIELDS = /* GraphQL */ `
          paidDocumentId
          paidDocumentType
          paidDocumentYear
          paymentDocumentId
          paymentDocumentType
          paymentDocumentYear
          paymentMovement
          paymentMethod
          paymentDocumentAmountHc
          paymentDocumentAmount
          paidDocumentAmount
          paidDocumentExchangeRate
          paidDocumentExchangeRateAmount
          paymentDocumentExchangeRate
          paymentDocumentExchangeRateAmount
          paidDocumentCurrency {
            code
          }
          paymentDocumentCurrency {
            code
          }
          revaluation
          rateDifferenceType
          rateDifferenceInternalDocumentId
          nonMonetaryPayment {
            code
            description
          }
          note
`;
