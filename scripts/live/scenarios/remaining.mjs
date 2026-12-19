// Points of #23 / #24 still open after the first recordings (TEST agenda only):
// an issued invoice with an item linked to a stock (header update, items
// replace, stock movement), the purchase price of a received slip, and the
// real errors of importStatus.
const D = "2026-12-17";
const Y = 2026;
const ARTICLE = "24242424-2424-4242-a424-242424242424";
const STOCK = { description: "MCP rec zboží", warehouseCode: "MCP", articleGuid: ARTICLE, unitPriceHc: 100, vatRate: 21, priceType: "WITHOUT_VAT" };
const first = (r) => r.json?.items?.[0];

const INVOICE_MUTATION = (op, type) =>
  `mutation M($issuedInvoice: ${type}!, $definitionXMLTransfer: DefinitionXMLTransferRefInput!) { ${op}(issuedInvoice: $issuedInvoice, definitionXMLTransfer: $definitionXMLTransfer) { guid isSuccess } }`;
const DEF = { shortCut: "_FP+FV", year: Y };
const stockLine = (amount) => ({
  description: "MCP rec zboží FV",
  amount,
  unitPriceHc: 150,
  vatRate: 21,
  priceType: "WITHOUT_VAT",
  stockItem: { warehouse: { code: "MCP" }, article: { guid: ARTICLE, catalogue: "MCPT24-2" }, amount },
});
const normalLine = { description: "MCP rec služba FV", amount: 1, unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT" };

function show(label, value) {
  console.log(`   ${label}`, JSON.stringify(value).slice(0, Number(process.env.REC_SLICE ?? 1500)));
}

async function raw(setup, label, query, variables) {
  try {
    show(label, await setup(query, variables));
  } catch (e) {
    show(`${label} THROWS`, { message: e.message, status: e.response?.status, errors: e.response?.errors, cause: e.cause?.message });
  }
}

export default async function ({ call, setup }) {
  // ── stock in: received slip with a purchase price ──────────────────────
  await call("get_warehouse_stock", { id: 1 }, { label: "stock before" });
  await call("create_received_slip", { documentNumber: "MCPRPR9", dateOfIssue: D, description: "MCP rec příjem", items: [{ ...STOCK, amount: 5, unitPriceHc: 100, purchasePrice: 80 }] }, { label: "purchase price" });
  const slip = first(await call("list_received_slips", { pageSize: 3, year: Y, documentNumber: "MCPRPR9" }, { label: "find" }));
  if (slip) await call("get_received_slip", { id: slip.id, year: Y });
  await call("get_warehouse_stock", { id: 1 }, { label: "stock after receipt" });

  // ── issued invoice with a stock-linked item (no tool creates one) ──────
  await raw(setup, "create FV with stock item", INVOICE_MUTATION("createIssuedInvoice", "IssuedInvoiceInput"), {
    issuedInvoice: { documentNumber: "MCPRFVS", dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: "MCP rec FV sklad", items: [stockLine(2), normalLine] },
    definitionXMLTransfer: DEF,
  });
  const fv = first(await call("list_issued_invoices", { pageSize: 3, year: Y, documentNumber: "MCPRFVS" }, { label: "find" }));
  if (fv) {
    await call("get_issued_invoice", { id: fv.id, year: Y }, { label: "stock item" });
    await call("get_warehouse_stock", { id: 1 }, { label: "stock after FV" });
    // The tool refuses a header update it cannot resend the items for.
    await call("update_issued_invoice", { documentNumber: "MCPRFVS", year: Y, description: "MCP rec FV sklad 2" }, { label: "header update (guard)" });
    // What Money does with a header-only update of such an invoice.
    await raw(setup, "raw header update without items", INVOICE_MUTATION("updateIssuedInvoice", "UpdateIssuedInvoice"), {
      issuedInvoice: { documentNumber: "MCPRFVS", description: "MCP rec FV sklad raw" },
      definitionXMLTransfer: DEF,
    });
    await call("get_issued_invoice", { id: fv.id, year: Y }, { label: "after raw header update" });
    await call("get_warehouse_stock", { id: 1 }, { label: "stock after raw header update" });
    // Resend the stock item with another amount: replaced, stock moved?
    await raw(setup, "raw update with stock item resent", INVOICE_MUTATION("updateIssuedInvoice", "UpdateIssuedInvoice"), {
      issuedInvoice: { documentNumber: "MCPRFVS", description: "MCP rec FV sklad resend", items: [stockLine(3), normalLine] },
      definitionXMLTransfer: DEF,
    });
    await call("get_issued_invoice", { id: fv.id, year: Y }, { label: "after resend" });
    await call("get_warehouse_stock", { id: 1 }, { label: "stock after resend" });
    await call("delete_issued_invoice", { id: fv.id, year: Y }, { label: "cleanup" });
    await call("get_warehouse_stock", { id: 1 }, { label: "stock after FV delete" });
  }
  if (slip) await call("delete_received_slip", { id: slip.id, year: Y }, { label: "cleanup" });
  await call("get_warehouse_stock", { id: 1 }, { label: "stock after cleanup" });

  // ── #23: real errors of importStatus ───────────────────────────────────
  await raw(setup, "importStatus malformed id", "query Q($g: UUID!) { importStatus(importGuid: $g) { state } }", { g: "not-a-guid" });
  await raw(setup, "importStatus unknown field", "query Q($g: UUID!) { importStatus(importGuid: $g) { nonexistentField } }", { g: "00000000-0000-4000-8000-000000000001" });
  await raw(setup, "importStatus unknown id", "query Q($g: UUID!) { importStatus(importGuid: $g) { state } }", { g: "00000000-0000-4000-8000-000000000001" });
  await call("check_import_status", { guid: "00000000-0000-4000-8000-000000000001" }, { label: "unknown import" });
}
