// #24: invoices with a stock item (TEST agenda only). Money S3 changes only a
// few header fields of such an invoice and keeps its items ("obsahuje skladové
// položky … aktualizace pouze vybraných údajů na hlavičce"; verified with raw
// imports 2026-12-17: issued = description + texts before / after the items,
// received = description + note). No tool creates a stock-linked invoice item,
// so the invoices are written by `setup`; the updates go through the tools.
const D = "2026-12-17";
const Y = 2026;
const ARTICLE = "24242424-2424-4242-a424-242424242424";
const STOCK = { description: "MCP rec zboží", warehouseCode: "MCP", articleGuid: ARTICLE, unitPriceHc: 100, vatRate: 21, priceType: "WITHOUT_VAT" };
const first = (r) => r.json?.items?.[0];
const stockLine = (amount) => ({
  description: "MCP rec zboží FA",
  amount,
  unitPriceHc: 150,
  vatRate: 21,
  priceType: "WITHOUT_VAT",
  stockItem: { warehouse: { code: "MCP" }, article: { guid: ARTICLE, catalogue: "MCPT24-2" }, amount },
});
const normalLine = { description: "MCP rec služba FA", amount: 1, unitPriceHc: 50, vatRate: 21, priceType: "WITHOUT_VAT" };
const partner = { businessAddress: { name: "MCP rec partner", street: "Testovací 2", municipality: "Polná", municipalityPostalCode: { postalCode: "58813" } } };

const KINDS = {
  issued: {
    input: "issuedInvoice",
    create: "createIssuedInvoice",
    createType: "IssuedInvoiceInput",
    no: "MCPRFVS3",
    extra: {},
    allowed: { description: "MCP rec změna", invoiceTextBeforePrices: "Text před", invoiceTextBehindPrices: "Text za" },
    ignored: { dateOfMaturity: "2027-01-15" },
  },
  received: {
    input: "receivedInvoice",
    create: "createReceivedInvoice",
    createType: "ReceivedInvoiceInput",
    no: "MCPRFPS3",
    extra: { receivedDocumentNumber: "DOD-3" },
    allowed: { description: "MCP rec změna", note: "Poznámka změna" },
    ignored: { variableSymbol: "111222" },
  },
};

export default async function ({ call, setup }) {
  await call("create_received_slip", { documentNumber: "MCPRPR7", dateOfIssue: D, description: "MCP rec příjem", items: [{ ...STOCK, amount: 5 }] });
  const slip = first(await call("list_received_slips", { pageSize: 3, year: Y, documentNumber: "MCPRPR7" }, { label: "find" }));
  for (const [kind, k] of Object.entries(KINDS)) {
    const created = await setup(
      `mutation M($rec: ${k.createType}!, $definitionXMLTransfer: DefinitionXMLTransferRefInput!) { ${k.create}(${k.input}: $rec, definitionXMLTransfer: $definitionXMLTransfer) { guid isSuccess } }`,
      {
        rec: { documentNumber: k.no, dateOfIssue: D, dateOfTaxing: D, dateOfMaturity: "2026-12-31", description: `MCP rec ${kind} sklad`, partnerAddress: partner, ...k.extra, items: [stockLine(2), normalLine] },
        definitionXMLTransfer: { shortCut: "_FP+FV", year: Y },
      },
    );
    console.log(`   create ${kind}`, created.state);
    const found = first(await call(`list_${kind}_invoices`, { pageSize: 3, year: Y, documentNumber: k.no }, { label: "find" }));
    if (!found) continue;
    const g = await call(`get_${kind}_invoice`, { id: found.id, year: Y }, { label: "before" });
    const guid = g.json?.guid;
    await call(`update_${kind}_invoice`, { guid, ...k.allowed }, { label: "fields Money changes" });
    await call(`get_${kind}_invoice`, { id: found.id, year: Y }, { label: "after" });
    await call(`update_${kind}_invoice`, { guid, ...k.ignored }, { label: "field Money ignores (refused)" });
    await call(`update_${kind}_invoice`, { guid, items: [{ description: "X", amount: 1, unitPriceHc: 1, vatRate: 21, priceType: "WITHOUT_VAT" }] }, { label: "items (refused)" });
    await call(`delete_${kind}_invoice`, { id: found.id, year: Y }, { label: "cleanup" });
  }
  if (slip) await call("delete_received_slip", { id: slip.id, year: Y }, { label: "cleanup" });
  await call("get_warehouse_stock", { id: 1 }, { label: "stock after cleanup" });
}
