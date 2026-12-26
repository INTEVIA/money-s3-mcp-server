// Issue #76 (verified 2026-12-15, TEST agenda 019, FV MCPT76FV1): Money takes the
// partner block (CompanyInput) of a document update as a whole — a partial
// partnerAddress emptied IČO, DIČ, the address, the billing and the delivery
// address. The server merges the stored partner into what the caller sent and
// sends the stored delivery address back. With an IČO of an address-book
// company Money fills the partner from the company card and ignores the name /
// address sent, so such a change is refused before anything is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyReplacedBlocks,
  compareReplacedBlocks,
  unappliedChanges,
  invoiceBlocks,
  partnerBlocks,
  BlockNotPreservableError,
  BlockRefusedError,
} from "../dist/helpers/replaced-blocks.js";

const address = (name, street, municipality, postalCode = "", country = "") => ({ name, street, municipality, postalCode, country });
const EMPTY = address("", "", "");

/** A stored issued invoice without items (only the partner blocks matter here). */
function stored({ ico = "25596641", dic = "CZ25596641", business = address("Partner", "Testovací 76", "Polná", "58813"), billing = EMPTY, contact = "", linkedIco = "", delivery = EMPTY, deliveryContact = "" } = {}) {
  return {
    id: 1, year: 2026, items: [], vatRateSummary: [], userFields: [], paymentMeans: [], proformaItems: [],
    partnerAddress: { identificationNumber: ico, vatIdentificationNumber: dic, contactPersonName: contact, businessAddress: business, billingAddress: billing, company: { identificationNumber: linkedIco } },
    deliveryAddress: { contactPersonName: deliveryContact, address: delivery },
  };
}

const SPEC = { input: "issuedInvoice", blocks: invoiceBlocks("issued") };
const apply = (partnerAddress, record, extra = {}) =>
  applyReplacedBlocks(SPEC, { issuedInvoice: { documentNumber: "FV1", ...(partnerAddress ? { partnerAddress } : {}), ...extra } }, record);

test("a partial partner gets IČO, DIČ and the rest of the stored address", () => {
  const { variables, applied } = apply({ businessAddress: { name: "Nový název" } }, stored());
  assert.deepEqual(variables.issuedInvoice.partnerAddress, {
    businessAddress: { name: "Nový název", street: "Testovací 76", municipality: "Polná", municipalityPostalCode: { postalCode: "58813" } },
    identificationNumber: "25596641",
    vatIdentificationNumber: "CZ25596641",
  });
  assert.equal(applied.preserved.partnerAddress, 1);
});

test("without partnerAddress nothing of the partner is sent (Money keeps it)", () => {
  const { variables, applied } = apply(undefined, stored({ delivery: address("Sklad", "Dodací 2", "Brno", "60200") }), { description: "x" });
  assert.equal(variables.issuedInvoice.partnerAddress, undefined);
  assert.equal(variables.issuedInvoice.deliveryAddress, undefined);
  assert.equal(applied.preserved.partnerAddress, undefined);
});

test("the stored delivery address goes back as deliveryAddress.deliveryAddress", () => {
  const { variables } = apply({ businessAddress: { street: "Nová 5" } }, stored({ delivery: address("Sklad", "Dodací 2", "Brno", "60200", "Česko") }));
  assert.deepEqual(variables.issuedInvoice.deliveryAddress, {
    deliveryAddress: { name: "Sklad", street: "Dodací 2", municipality: "Brno", municipalityPostalCode: { postalCode: "60200" }, countryName: "Česko" },
  });
});

test("received invoices have no delivery address block", () => {
  const spec = { input: "receivedInvoice", blocks: invoiceBlocks("received") };
  const record = stored({ delivery: address("Sklad", "Dodací 2", "Brno") });
  const { variables } = applyReplacedBlocks(spec, { receivedInvoice: { partnerAddress: { businessAddress: { name: "N" } } } }, record);
  assert.equal(variables.receivedInvoice.deliveryAddress, undefined);
  assert.equal(variables.receivedInvoice.partnerAddress.identificationNumber, "25596641");
});

test("a partner from the address book (guid) or with another IČO replaces the partner: nothing merged, delivery address kept", () => {
  for (const partner of [{ guid: "11111111-1111-1111-1111-111111111111" }, { identificationNumber: "27082440", businessAddress: { name: "Jiná" } }]) {
    const { variables } = apply(partner, stored({ delivery: address("Sklad", "Dodací 2", "Brno") }));
    assert.deepEqual(variables.issuedInvoice.partnerAddress, partner);
    // Money would wipe the final recipient with the partner; it changes only explicitly (review !70).
    assert.equal(variables.issuedInvoice.deliveryAddress.deliveryAddress.name, "Sklad");
  }
  // A delivery contact person does not block replacing the partner (only a warning).
  apply({ guid: "11111111-1111-1111-1111-111111111111" }, stored({ deliveryContact: "Petr" }));
});

test("a stored null IČO counts as none: adding one picks a partner (no merge)", () => {
  const record = stored();
  record.partnerAddress.identificationNumber = null;
  const { variables } = apply({ identificationNumber: "25596641" }, record);
  assert.deepEqual(variables.issuedInvoice.partnerAddress, { identificationNumber: "25596641" });
});

test("adding an IČO to a partner without one picks a partner too (no merge)", () => {
  const { variables } = apply({ identificationNumber: "25596641" }, stored({ ico: "" }));
  assert.deepEqual(variables.issuedInvoice.partnerAddress, { identificationNumber: "25596641" });
});

test("a name change of a partner linked to the address-book company with its IČO → refused (Money would ignore it)", () => {
  assert.throws(() => apply({ businessAddress: { name: "Nový" } }, stored({ linkedIco: "25596641" })), (e) => {
    assert.ok(e instanceof BlockRefusedError);
    assert.match(e.message, /firma z adresáře s IČO 25596641/);
    assert.match(e.message, /update_company/);
    return true;
  });
});

test("a get_* copy of a linked partner (same values) is not refused", () => {
  const { variables } = apply(
    { identificationNumber: "25596641", vatIdentificationNumber: "CZ25596641", businessAddress: { name: "Partner", street: "Testovací 76", municipality: "Polná" } },
    stored({ linkedIco: "25596641" }),
  );
  assert.equal(variables.issuedInvoice.partnerAddress.businessAddress.municipalityPostalCode.postalCode, "58813");
});

test("a contact person or an own billing address cannot be written back → refused", () => {
  assert.throws(() => apply({ businessAddress: { name: "N" } }, stored({ contact: "Jan Novák" })), BlockNotPreservableError);
  assert.throws(() => apply({ businessAddress: { name: "N" } }, stored({ deliveryContact: "Petr" })), BlockNotPreservableError);
  assert.throws(
    () => apply({ businessAddress: { name: "N" } }, stored({ billing: address("Fakturace", "Jiná 1", "Jihlava") })),
    (e) => e instanceof BlockNotPreservableError && /fakturační adresu/.test(e.message),
  );
  // A billing address equal to the business one is Money's own copy: fine.
  apply({ businessAddress: { name: "N" } }, stored({ billing: address("Partner", "Testovací 76", "Polná", "58813") }));
});

test("verification compares only what the caller left out; the caller's change is checked to have landed", () => {
  const before = stored({ delivery: address("Sklad", "Dodací 2", "Brno") });
  const { applied } = apply({ businessAddress: { name: "Nový název" } }, before);
  const landed = stored({ business: address("Nový název", "Testovací 76", "Polná", "58813"), delivery: address("Sklad", "Dodací 2", "Brno") });
  assert.deepEqual(compareReplacedBlocks(SPEC, applied, landed), []);
  assert.deepEqual(unappliedChanges(SPEC, applied, landed), []);

  // Money ignored the name (address-book card): nothing lost, but the change is reported.
  assert.deepEqual(compareReplacedBlocks(SPEC, applied, before), []);
  assert.deepEqual(unappliedChanges(SPEC, applied, before), ['partner – název: požadováno "Nový název", v Money je "Partner"']);

  // Money wiped the IČO / the delivery address anyway: a difference.
  const wiped = stored({ ico: "", business: address("Nový název", "Testovací 76", "Polná", "58813") });
  const diffs = compareReplacedBlocks(SPEC, applied, wiped);
  assert.equal(diffs.length, 2);
  assert.match(diffs.join("\n"), /partner dokladu/);
  assert.match(diffs.join("\n"), /adresa konečného příjemce/);
});

test("partnerBlocks for order documents include the delivery address", () => {
  assert.deepEqual(partnerBlocks({ delivery: true }).map((b) => b.field), ["partnerAddress", "deliveryAddress"]);
  assert.deepEqual(partnerBlocks({ delivery: false }).map((b) => b.field), ["partnerAddress"]);
});
