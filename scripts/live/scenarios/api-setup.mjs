// #79: what of the agenda-019 leftovers can be prepared through the API alone
// (TEST agenda only). The API has no mutation for XML transfer definitions,
// stock takings or warehouses, so those stay in #79. What it can write:
//   - an order item with `remainAmount` (partially fulfilled item), then what
//     the tools do with such an order;
//   - an issued invoice with an explicit payment account (payOn) that does not
//     exist / is blank, to reach -37120 although `_FP+FV` presets an account;
//   - non-stock order item variants not tried by `documents` (warehouse only,
//     no warehouse with the item marked by description only).
const D = "2026-12-18";
const Y = 2026;
const ARTICLE = "24242424-2424-4242-a424-242424242424";
const first = (r) => r.json?.items?.[0];

function show(label, value) {
  console.log(`   ${label}`, JSON.stringify(value).slice(0, Number(process.env.REC_SLICE ?? 1500)));
}

async function raw(setup, label, query, variables) {
  try {
    const r = await setup(query, variables);
    show(label, r);
    return r;
  } catch (e) {
    show(`${label} THROWS`, { message: e.message, status: e.response?.status, errors: e.response?.errors });
    return undefined;
  }
}

const stockLine = (amount, remainAmount) => ({
  description: "MCP rec zboží OBJ",
  amount,
  ...(remainAmount === undefined ? {} : { remainAmount }),
  unitPriceHc: 100,
  vatRate: 21,
  priceType: "WITHOUT_VAT",
  warehouse: { code: "MCP" },
  article: { guid: ARTICLE, catalogue: "MCPT24-2" },
});

const ORDERS = {
  issued: { input: "issuedOrder", type: "IssuedOrderInput", op: "createIssuedOrder", no: "MCPRVOPART" },
  received: { input: "receivedOrder", type: "ReceivedOrderInput", op: "createReceivedOrder", no: "MCPRPOPART" },
};
const orderMutation = (k) =>
  `mutation M($rec: ${k.type}!, $definitionXMLTransfer: DefinitionXMLTransferRefInput!) { ${k.op}(${k.input}: $rec, definitionXMLTransfer: $definitionXMLTransfer) { guid isSuccess } }`;
const DEF_O = { shortCut: "_O+P+N", year: Y };

export default async function ({ call, setup }) {
  // ── partially fulfilled order items ───────────────────────────────────
  for (const [kind, k] of Object.entries(ORDERS)) {
    // A previous run may have left the order behind (the API dropped mid-run).
    const left = first(await call(`list_${kind}_orders`, { pageSize: 3, year: Y, documentNumber: k.no }, { label: "leftover" }));
    if (left) await call(`delete_${kind}_order`, { id: left.id, year: Y }, { label: "cleanup leftover" });
    const created = await raw(setup, `create ${kind} order with remainAmount`, orderMutation(k), {
      rec: { documentNumber: k.no, dateOfIssue: D, description: `MCP rec ${kind} částečně`, items: [stockLine(5, 2)] },
      definitionXMLTransfer: DEF_O,
    });
    console.log(`   create ${kind}`, created?.state);
    const found = first(await call(`list_${kind}_orders`, { pageSize: 3, year: Y, documentNumber: k.no }, { label: "find" }));
    if (!found) continue;
    await call(`get_${kind}_order`, { id: found.id, year: Y }, { label: "partially fulfilled" });
    await call(`update_${kind}_order`, { documentNumber: k.no, description: `MCP rec ${kind} částečně 2`, note: "rec" }, { label: "header update" });
    await call(`get_${kind}_order`, { id: found.id, year: Y }, { label: "after header update" });
    // Raw: resend the items with another remainAmount — does Money take it?
    await raw(setup, `raw update ${kind} with remainAmount changed`, orderMutation({ ...k, type: k.type.replace(/^/, "Update").replace("Input", ""), op: k.op.replace("create", "update") }), {
      rec: { documentNumber: k.no, items: [stockLine(5, 1)] },
      definitionXMLTransfer: DEF_O,
    });
    await call(`get_${kind}_order`, { id: found.id, year: Y }, { label: "after raw items update" });
    await call(`delete_${kind}_order`, { id: found.id, year: Y }, { label: "cleanup" });
  }

  // ── non-stock order item variants ─────────────────────────────────────
  const ns = ORDERS.issued;
  for (const [label, item] of [
    ["item with warehouse, no article", { description: "MCP rec služba", amount: 1, unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT", warehouse: { code: "MCP" } }],
    ["item with price only (no amount)", { description: "MCP rec text", unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT" }],
    ["item with description only", { description: "MCP rec jen text" }],
  ]) {
    const r = await raw(setup, `non-stock: ${label}`, orderMutation(ns), {
      rec: { documentNumber: "MCPRVONS", dateOfIssue: D, description: "MCP rec neskladová", items: [item] },
      definitionXMLTransfer: DEF_O,
    });
    console.log(`   ${label}`, r?.state);
    const found = first(await call("list_issued_orders", { pageSize: 3, year: Y, documentNumber: "MCPRVONS" }, { label: "find" }));
    if (found) {
      await call("get_issued_order", { id: found.id, year: Y }, { label: `non-stock created: ${label}` });
      await call("delete_issued_order", { id: found.id, year: Y }, { label: "cleanup" });
    }
  }

  // ── -37120: issued invoice with a missing / blank payment account ─────
  const INV = "mutation M($rec: IssuedInvoiceInput!, $definitionXMLTransfer: DefinitionXMLTransferRefInput!) { createIssuedInvoice(issuedInvoice: $rec, definitionXMLTransfer: $definitionXMLTransfer) { guid isSuccess } }";
  for (const [label, payOn] of [["payOn unknown", { shortCut: "MCPNEEX" }], ["payOn blank", { shortCut: "" }]]) {
    const r = await raw(setup, `invoice ${label}`, INV, {
      rec: { documentNumber: "MCPRFV37", dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: "MCP rec -37120", payOn, items: [{ description: "MCP rec služba", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" }] },
      definitionXMLTransfer: { shortCut: "_FP+FV", year: Y },
    });
    console.log(`   ${label}`, r?.state);
    const found = first(await call("list_issued_invoices", { pageSize: 3, year: Y, documentNumber: "MCPRFV37" }, { label: "find" }));
    if (found) {
      await call("get_issued_invoice", { id: found.id, year: Y }, { label: `written despite ${label}` });
      await call("delete_issued_invoice", { id: found.id, year: Y }, { label: "cleanup" });
    }
  }
  // Same through the tool: what does it say?
  await call("create_issued_invoice", { documentNumber: "MCPRFV38", dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: "MCP rec -37120 tool", paymentAccountShortCut: "MCPNEEX", items: [{ description: "MCP rec služba", amount: 1, unitPriceHc: 10, vatRate: 21, priceType: "WITHOUT_VAT" }] }, { label: "tool: payOn unknown" });
  const t = first(await call("list_issued_invoices", { pageSize: 3, year: Y, documentNumber: "MCPRFV38" }, { label: "find" }));
  if (t) await call("delete_issued_invoice", { id: t.id, year: Y }, { label: "cleanup" });
}
