// Live check of the fixes of #78 (TEST agenda only).
const Y = 2026;
const D = "2026-12-17";
const ARTICLE = "24242424-2424-4242-a424-242424242424";
export default async function ({ call, setup }) {
  // Nothing imported (definition filter) → error, not success.
  await call("create_vat_accounting_tr", { shortCut: "MCPRVT", description: "MCP rec", year: Y });
  await call("create_account_assignment_tr", { shortCut: "MCPRAT", description: "MCP rec", type: "INCOMES", year: Y });

  // ERROR import that still stores the record → POZOR; then cleanup.
  await call("create_account_assignment_acc", { shortCut: "MCPRAA", description: "MCP rec bez účtů", type: "INVOICES_ISSUED", year: Y }, { label: "without accounts" });
  await call("delete_account_assignment_acc", { shortCut: "MCPRAA", year: Y }, { label: "cleanup" });

  // Account assignment with accounts → written.
  await call("create_account_assignment_acc", { shortCut: "MCPRAB", description: "MCP rec s účty", type: "INVOICES_ISSUED", accountDebits: "311000", accountCredits: "604000", year: Y }, { label: "with accounts" });
  await call("update_account_assignment_acc", { shortCut: "MCPRAB", accountCredits: "602000", year: Y });
  await call("delete_account_assignment_acc", { shortCut: "MCPRAB", year: Y });

  // A broken record (no tool can make one now: create_account_chart requires `type`).
  console.log("   setup", JSON.stringify(await setup(
    "mutation CreateAccountChart($accountChart: AccountChartInput!, $definitionXMLTransfer: DefinitionXMLTransferRefInput) { createAccountChart(accountChart: $accountChart, definitionXMLTransfer: $definitionXMLTransfer) { guid isSuccess } }",
    { accountChart: { account: "549900", name: "MCP rec bez druhu", year: Y }, definitionXMLTransfer: { shortCut: "_UCOSN+POH", year: Y } },
  )).slice(0, 200));
  await call("list_account_charts", { account: "549900", year: Y }, { label: "broken record" });
  await call("list_account_charts", { pageSize: 3, year: Y, sortBy: "account", sortDirection: "DESC" }, { label: "page with broken record" });
  await call("delete_account_chart", { account: "549900", year: Y }, { label: "cleanup" });
  await call("create_account_chart", { account: "549900", name: "MCP rec účet", year: Y }, { label: "type required" });

  // Transfer note to the same warehouse → refused before sending.
  await call("create_transfer_note", { dateOfIssue: D, transferWarehouseCode: "MCP", items: [{ description: "MCP rec", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 1 }] }, { label: "same warehouse" });

  // Non-stock order item → hint.
  await call("create_issued_order", { documentNumber: "MCPRHINT", dateOfIssue: D, items: [{ description: "MCP rec", amount: 1, unitPriceHc: 1, vatRate: 21, priceType: "WITHOUT_VAT" }] }, { label: "non-stock hint" });

  // Deleted documents: lists drop them, get_* warns.
  const inv = await call("list_issued_invoices", { pageSize: 5, year: Y, includeDeleted: true }, { label: "with deleted" });
  await call("list_issued_invoices", { pageSize: 5, year: Y }, { label: "without deleted" });
  const del = (inv.json?.items ?? []).find((i) => i.isDeleted);
  if (del) await call("get_issued_invoice", { id: del.id, year: Y }, { label: "deleted" });
  await call("list_cash_vouchers", { pageSize: 5, year: Y, includeDeleted: true }, { label: "with deleted" });
  await call("list_journal_accs", { pageSize: 5, year: Y }, { label: "without deleted" });
}
