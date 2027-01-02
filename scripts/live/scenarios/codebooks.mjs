// Codebooks: create → find → update → read back → delete, every record named MCPR*.
// TEST agenda only (the recorder enforces it).
const Y = 2026;
const find = async (call, list, args, pick = (i) => i) => {
  const r = await call(list, { pageSize: 5, ...args }, { label: "find" });
  return (r.json?.items ?? []).map(pick)[0];
};

export default async function ({ call }) {
  // shortCut-keyed, delete by id
  for (const [kind, list, filter] of [
    ["job_order", "list_job_orders", "shortCut"],
    ["operation", "list_operations", "shortCut"],
    ["centre", "list_centres", "shortCut"],
  ]) {
    const sc = "MCPR" + kind.slice(0, 2).toUpperCase();
    await call(`create_${kind}`, { shortCut: sc, name: `MCP rec ${kind}`, note: "rec", year: Y });
    await call(`create_${kind}`, { shortCut: sc, name: `MCP rec ${kind}`, year: Y }, { label: "duplicate" });
    await call(`update_${kind}`, { shortCut: sc, name: `MCP rec ${kind} 2`, note: "rec2", year: Y });
    const rec = await find(call, list, { [filter]: sc, year: Y });
    console.log("   found", JSON.stringify(rec)?.slice(0, 400));
    if (rec) await call(`delete_${kind}`, { id: rec.id, year: Y });
    await call(`delete_${kind}`, { id: rec?.id ?? 999999, year: Y }, { label: "again" });
  }

  // vat accounting acc/tr: id delete
  for (const [kind, list] of [["vat_accounting_acc", "list_vat_accounting_accs"], ["vat_accounting_tr", "list_vat_accounting_trs"]]) {
    const sc = kind.endsWith("acc") ? "MCPRVA" : "MCPRVT";
    await call(`create_${kind}`, { shortCut: sc, description: "MCP rec", note: "rec", year: Y });
    await call(`update_${kind}`, { shortCut: sc, description: "MCP rec 2", year: Y });
    const r = await call(list, { pageSize: 50, year: Y }, { label: "find" });
    const rec = (r.json?.items ?? []).find((i) => i.shortCut === sc);
    console.log("   found", JSON.stringify(rec)?.slice(0, 400));
    if (rec) await call(`delete_${kind}`, { id: rec.id, year: Y });
  }

  // shortCut delete
  for (const [kind, list, args, upd] of [
    ["account_assignment_acc", "list_account_assignments_acc", { shortCut: "MCPRAA", description: "MCP rec", type: "INVOICES_ISSUED", accountDebits: "311000", accountCredits: "604000" }, { description: "MCP rec 2" }],
    ["account_assignment_tr", "list_account_assignments_tr", { shortCut: "MCPRAT", description: "MCP rec" }, { description: "MCP rec 2" }],
    ["account_movement", "list_account_movements", { shortCut: "MCPRAM", description: "MCP rec" }, { description: "MCP rec 2" }],
    ["bank_account_cash_box", "list_bank_account_cash_boxes", { shortCut: "MCPRBK", description: "MCP rec pokladna" }, { description: "MCP rec 2" }],
  ]) {
    await call(`create_${kind}`, { ...args, note: "rec", year: Y });
    await call(`update_${kind}`, { shortCut: args.shortCut, ...upd, year: Y });
    const r = await call(list, { pageSize: 50, year: Y, ...(kind === "bank_account_cash_box" ? { shortCut: args.shortCut } : {}) }, { label: "find" });
    const rec = (r.json?.items ?? []).find((i) => i.shortCut === args.shortCut);
    console.log("   found", JSON.stringify(rec)?.slice(0, 400));
    await call(`delete_${kind}`, { shortCut: args.shortCut, year: Y });
  }

  // account chart
  await call("create_account_chart", { account: "549900", name: "MCP rec účet", type: "PROFIT_LOSS", subtype1: "EXPENSE", subtype2: "AFFECTS_TAX", note: "rec", year: Y });
  await call("update_account_chart", { account: "549900", name: "MCP rec účet 2", year: Y });
  console.log("   found", JSON.stringify(await find(call, "list_account_charts", { account: "549900", year: Y }))?.slice(0, 400));
  await call("delete_account_chart", { account: "549900", year: Y });

  // vat classification (shortCut + dateFrom)
  await call("create_vat_classification", { shortCut: "MCPRVC", dateFrom: "2026-01-01", description: "MCP rec", note: "rec" });
  await call("update_vat_classification", { shortCut: "MCPRVC", dateFrom: "2026-01-01", description: "MCP rec 2" });
  console.log("   found", JSON.stringify(await find(call, "list_vat_classifications", { shortCut: "MCPRVC" }))?.slice(0, 400));
  await call("delete_vat_classification", { shortCut: "MCPRVC", dateFrom: "2026-01-01" });

  // parameter
  await call("create_parameter", { name: "MCP rec parametr" });
  await call("update_parameter", { name: "MCP rec parametr", measureUnit: "ks" });
  const p = await call("list_parameters", { pageSize: 50 }, { label: "find" });
  const par = (p.json?.items ?? []).find((i) => i.name === "MCP rec parametr");
  console.log("   found", JSON.stringify(par)?.slice(0, 400));
  if (par) await call("delete_parameter", { id: par.id });

  // company
  await call("create_company", { name: "MCP rec firma s.r.o.", street: "Testovací 1", municipality: "Polná", identificationNumber: "78787878", email: "rec@example.invalid", code: "MCPRFI", note: "rec" });
  const c = await find(call, "list_companies", { code: "MCPRFI" });
  console.log("   found", JSON.stringify(c)?.slice(0, 400));
  if (c) {
    const g = await call("get_company", { id: c.id });
    await call("update_company", { guid: g.json.guid, note: "rec2", phoneNumber: "+420 600 000 000" });
    await call("get_company", { id: c.id }, { label: "after update" });
    await call("delete_company", { id: c.id });
  }

  // article (+ stock on warehouse MCP)
  await call("create_article", { description: "MCP rec artikl", shortCut: "MCPRAR", catalogue: "MCPR-1", mainMeasureUnit: "ks", note: "rec" });
  const a = await find(call, "list_articles", { catalogue: "MCPR-1" });
  console.log("   found", JSON.stringify(a)?.slice(0, 400));
  if (a) {
    await call("update_article", { guid: a.guid, note: "rec2" });
    await call("create_warehouse_stock", { articleGuid: a.guid, warehouseCode: "MCP", note: "rec", lastPurchasePrice: 10 });
    await call("update_warehouse_stock", { articleGuid: a.guid, warehouseCode: "MCP", note: "rec2" });
    const s = await find(call, "list_warehouse_stocks", { catalogue: "MCPR-1" });
    if (s) {
      await call("get_warehouse_stock", { id: s.id });
      await call("delete_warehouse_stock", { id: s.id });
    }
    await call("get_article", { id: a.id });
    await call("delete_article", { id: a.id });
  }
}
