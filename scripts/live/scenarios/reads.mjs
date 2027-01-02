// Every read tool once: list_* (3 records, newest first where sortable), then the
// matching get_* for the first record. Nothing is written.
const LIST_GET = {
  list_job_orders: ["get_job_order", (r) => ({ shortCut: r.shortCut })],
  list_issued_invoices: ["get_issued_invoice"],
  list_received_invoices: ["get_received_invoice"],
  list_companies: ["get_company", (r) => ({ id: r.id })],
  list_cash_vouchers: ["get_cash_voucher"],
  list_bank_statements: ["get_bank_statement"],
  list_internal_documents: ["get_internal_document"],
  list_liabilities: ["get_liability"],
  list_receivables: ["get_receivable"],
  list_articles: ["get_article", (r) => ({ id: r.id })],
  list_warehouse_stocks: ["get_warehouse_stock", (r) => ({ id: r.id })],
  list_stock_taking_documents: ["get_stock_taking_document", (r) => ({ stockTakingId: r.stockTaking?.id ?? r.stockTakingId, stockTakingDocumentId: r.id })],
  list_received_slips: ["get_received_slip"],
  list_issued_slips: ["get_issued_slip"],
  list_sale_slips: ["get_sale_slip"],
  list_transfer_notes: ["get_transfer_note"],
  list_received_delivery_notes: ["get_received_delivery_note"],
  list_issued_delivery_notes: ["get_issued_delivery_note"],
  list_received_orders: ["get_received_order"],
  list_issued_orders: ["get_issued_order"],
  list_received_offers: ["get_received_offer"],
  list_issued_offers: ["get_issued_offer"],
  list_received_inquiries: ["get_received_inquiry"],
  list_issued_inquiries: ["get_issued_inquiry"],
  list_employees: ["get_employee", (r) => ({ id: r.id })],
};
const byYear = (r) => (r.year ? { id: r.id, year: r.year } : { id: r.id });

export default async function ({ call }) {
  await call("get_current_agenda");
  await call("list_agendas", { pageSize: 3 });
  await call("list_years");
  await call("check_xml_transfer_definitions");
  const { tools } = await import("../tool-names.mjs");
  for (const list of tools.filter((t) => t.startsWith("list_") && t !== "list_agendas" && t !== "list_years")) {
    const r = await call(list, { pageSize: 3 });
    const items = r.json?.items ?? r.json?.data ?? [];
    const pair = LIST_GET[list];
    if (!pair) continue;
    if (!items.length) {
      console.log(`   (no records for ${pair[0]})`);
      continue;
    }
    await call(pair[0], (pair[1] ?? byYear)(items[0]));
  }
}
