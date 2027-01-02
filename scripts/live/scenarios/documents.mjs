// Documents: create → find → get → update → get → delete → get, numbers MCPR*.
// TEST agenda only (the recorder enforces it). Stock items use the TEST
// warehouse MCP and article MCPT24 (catalogue MCPT24-2).
const D = "2026-12-17";
const Y = 2026;
const ARTICLE = "24242424-2424-4242-a424-242424242424";
const firstItem = (r) => r.json?.items?.[0];

async function cycle(call, { kind, create, listArgs, update }) {
  const c = await call(`create_${kind}`, create);
  const list = kind.replace(/y$/, "ie").replace(/s$/, "") + "s";
  const found = firstItem(await call(`list_${list}`, { pageSize: 3, year: Y, ...listArgs }, { label: "find" }));
  if (!found) return { c };
  const g = await call(`get_${kind}`, { id: found.id, year: Y });
  if (update) {
    await call(`update_${kind}`, update(g.json ?? found));
    await call(`get_${kind}`, { id: found.id, year: Y }, { label: "after update" });
  }
  await call(`delete_${kind}`, { id: found.id, year: Y });
  await call(`get_${kind}`, { id: found.id, year: Y }, { label: "after delete" });
  return { c, found, g };
}

const ITEM = { description: "MCP rec položka", amount: 2, unitPriceHc: 100, vatRate: 21, priceType: "WITHOUT_VAT" };
const PARTNER = { name: "MCP rec partner", street: "Testovací 2", municipality: "Polná", postalCode: "58813", identificationNumber: "78787879" };
const STOCK = { description: "MCP rec zboží", warehouseCode: "MCP", articleGuid: ARTICLE, amount: 1, unitPriceHc: 100, vatRate: 21, priceType: "WITHOUT_VAT" };

export default async function ({ call }) {
  // ── invoices ───────────────────────────────────────────────────────────
  await cycle(call, {
    kind: "issued_invoice",
    create: { documentNumber: "MCPRFV1", dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: "MCP rec FV", variableSymbol: "78781", partnerAddress: PARTNER, items: [ITEM, { ...ITEM, description: "MCP rec položka 2", vatRate: 12 }] },
    listArgs: { documentNumber: "MCPRFV1" },
    update: (g) => ({ guid: g.guid, description: "MCP rec FV 2" }),
  });
  await cycle(call, {
    kind: "received_invoice",
    create: { documentNumber: "MCPRFP1", receivedDocumentNumber: "DOD-78-1", dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: "MCP rec FP", variableSymbol: "78782", partnerAddress: PARTNER, items: [ITEM] },
    listArgs: { documentNumber: "MCPRFP1" },
    update: (g) => ({ guid: g.guid, note: "rec2" }),
  });

  // ── accounting documents ───────────────────────────────────────────────
  const cb = firstItem(await call("list_bank_account_cash_boxes", { pageSize: 50, year: Y }, { label: "boxes" }));
  const boxes = (await call("list_bank_account_cash_boxes", { pageSize: 50, year: Y }, { label: "boxes" })).json?.items ?? [];
  const cash = boxes.find((b) => b.type === "CASH_BOX")?.shortCut;
  const bank = boxes.find((b) => b.type === "BANK_ACCOUNT")?.shortCut;
  console.log("   boxes", cash, bank, cb?.shortCut);
  await cycle(call, {
    kind: "cash_voucher",
    create: { isExpense: false, documentNumber: "MCPRPD1", dateOfIssue: D, dateOfPayment: D, dateOfAccountingEvent: D, dateOfTaxing: D, description: "MCP rec PD", partnerName: "MCP rec partner", cashBoxShortCut: cash },
    listArgs: { documentNumber: "MCPRPD1" },
    update: (g) => ({ guid: g.guid, note: "rec2" }),
  });
  await cycle(call, {
    kind: "bank_statement",
    create: { isExpense: true, documentNumber: "MCPRBV1", dateOfIssue: D, dateOfPayment: D, dateOfAccountingEvent: D, dateOfTaxing: D, description: "MCP rec BV", variableSymbol: "78783", bankAccountShortCut: bank },
    listArgs: { documentNumber: "MCPRBV1" },
    update: () => ({ documentNumber: "MCPRBV1", note: "rec2" }),
  });
  await cycle(call, {
    kind: "internal_document",
    create: { documentNumber: "MCPRID1", year: Y, dateOfAccountingEvent: D, dateOfTaxing: D, description: "MCP rec ID" },
    listArgs: { documentNumber: "MCPRID1" },
    update: () => ({ documentNumber: "MCPRID1", year: Y, note: "rec2" }),
  });
  await cycle(call, {
    kind: "liability",
    create: { documentNumber: "MCPRZV1", year: Y, dateOfIssue: D, dateOfMaturity: "2026-12-31", dateOfAccountingEvent: D, description: "MCP rec ZV", partnerName: "MCP rec partner" },
    listArgs: { documentNumber: "MCPRZV1" },
    update: () => ({ documentNumber: "MCPRZV1", year: Y, note: "rec2" }),
  });
  await cycle(call, {
    kind: "receivable",
    create: { documentNumber: "MCPRPH1", year: Y, dateOfIssue: D, dateOfMaturity: "2026-12-31", dateOfAccountingEvent: D, description: "MCP rec PH", partnerName: "MCP rec partner" },
    listArgs: { documentNumber: "MCPRPH1" },
    update: () => ({ documentNumber: "MCPRPH1", year: Y, note: "rec2" }),
  });

  // ── stock documents (received slip first: the others take the stock out) ─
  const inStore = [
    ["received_slip", "MCPRPR1", {}],
    ["issued_slip", "MCPRVY1", {}],
    ["sale_slip", "MCPRPRO1", {}],
    ["transfer_note", "MCPRPV1", { transferWarehouseCode: "MCP" }],
    ["received_delivery_note", "MCPRDLP1", {}],
    ["issued_delivery_note", "MCPRDLV1", {}],
  ];
  for (const [kind, no, extra] of inStore) {
    await call(`create_${kind}`, { documentNumber: no, dateOfIssue: D, description: `MCP rec ${kind}`, partnerName: "MCP rec partner", items: [STOCK], ...extra });
    const found = firstItem(await call(`list_${kind}s`, { pageSize: 3, year: Y, documentNumber: no }, { label: "find" }));
    if (!found) continue;
    await call(`get_${kind}`, { documentNumber: no, year: Y });
    await call(`update_${kind}`, { documentNumber: no, description: `MCP rec ${kind} 2`, documentTitle: "MCP titulek" });
    await call(`update_${kind}`, { documentNumber: no, note: "x" }, { label: "refused field" });
    await call(`get_${kind}`, { id: found.id, year: Y }, { label: "after update" });
    if (kind !== "received_slip") {
      await call(`delete_${kind}`, { id: found.id, year: Y });
    } else {
      inStore.receivedId = found.id;
    }
  }
  await call("get_warehouse_stock", { id: 1 }, { label: "stock after documents" });
  if (inStore.receivedId) await call("delete_received_slip", { id: inStore.receivedId, year: Y });
  await call("get_warehouse_stock", { id: 1 }, { label: "stock after cleanup" });

  // ── orders, offers, inquiries ──────────────────────────────────────────
  for (const kind of ["received_order", "issued_order", "received_offer", "issued_offer", "received_inquiry", "issued_inquiry"]) {
    const no = "MCPR" + kind.split("_").map((w) => w.slice(0, 2).toUpperCase()).join("");
    for (const [suffix, items] of [["S", [{ ...STOCK }]], ["N", [{ ...ITEM }]]]) {
      await call(`create_${kind}`, { documentNumber: no + suffix, dateOfIssue: D, description: `MCP rec ${kind}`, partnerName: "MCP rec partner", items }, { label: suffix === "S" ? "stock item" : "non-stock item" });
      const list = kind.endsWith("y") ? kind.slice(0, -1) + "ies" : kind + "s";
      const found = firstItem(await call(`list_${list}`, { pageSize: 3, year: Y, documentNumber: no + suffix }, { label: "find" }));
      if (!found) continue;
      await call(`get_${kind}`, { documentNumber: no + suffix, year: Y });
      await call(`update_${kind}`, { documentNumber: no + suffix, note: "rec2", description: `MCP rec ${kind} 2` });
      await call(`update_${kind}`, { documentNumber: no + suffix, variableSymbol: "7878" }, { label: "header field" });
      await call(`get_${kind}`, { documentNumber: no + suffix, year: Y }, { label: "after update" });
      await call(`delete_${kind}`, { id: found.id, year: Y });
    }
  }

  // ── stock taking ───────────────────────────────────────────────────────
  await call("create_stock_taking_document", { stockTakingId: 1, stockTakingDocumentId: 1, description: "MCP rec inventura", year: Y });
}
