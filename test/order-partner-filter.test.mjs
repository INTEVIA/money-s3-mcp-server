// Partner filters on order documents (#15, #33): partnerIco → address-book
// lookup → partnerAddress.company.id (IČO without leading zeros retried padded),
// partnerName → part of the name matched over a scan of the address book →
// partnerAddress.company.id. The real tool handlers from dist/ run
// against the fake Money S3 (scripts/fake-money.mjs); every request is
// validated — document AND variables — against docs/schema.graphql.
// All data is synthetic; nothing talks to a real Money S3. Run with `npm test`.
import { test, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { startFake, AGENDA, defaultResponse } from "../scripts/fake-money.mjs";
import { validateRequest } from "../scripts/contract-lib.mjs";

const OTHER_AGENDA = "00000000-0000-4000-8000-0000000000dd";

let fake;
let partner;

before(async () => {
  fake = await startFake();
  partner = await import(new URL("helpers/partner.js", fake.dist));
});
after(() => fake?.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.respond = () => undefined;
  fake.m3.setAgendaGuid(AGENDA);
  partner.clearCompanyScanCache();
});

const text = (r) => r.content[0].text;
const data = (r) => JSON.parse(text(r));
const isLookup = (req) => /\bFindCompanyIdsByIco\b/.test(req.query);
const isScan = (req) => /\bScanCompanyNames\b/.test(req.query);

/** Answer the company lookup with the given companies (ids), totalCount defaults to their count. */
function companies(ids, totalCount = ids.length) {
  fake.respond = (req) =>
    isLookup(req)
      ? defaultResponse(req.query, req.variables, { companies: { totalCount, items: ids.map((id) => ({ id })) } })
      : undefined;
}

/**
 * Synthetic address book: answers the IČO lookup (eq on identificationNumber)
 * and the name scan (skip/take pages) from the given companies.
 */
function addressBook(list, { totalCount } = {}) {
  fake.respond = (req) => {
    if (isLookup(req)) {
      const ico = req.variables.where.identificationNumber.eq;
      const hits = list.filter((c) => c.identificationNumber === ico).map(({ id }) => ({ id }));
      return defaultResponse(req.query, req.variables, { companies: { totalCount: hits.length, items: hits } });
    }
    if (isScan(req)) {
      const { skip, take } = req.variables;
      const items = list.slice(skip, skip + take).map((c) => ({
        id: c.id,
        identificationNumber: c.identificationNumber ?? null,
        businessAddress: { name: c.name },
      }));
      return defaultResponse(req.query, req.variables, { companies: { totalCount: totalCount ?? list.length, items } });
    }
    return undefined;
  };
}

const BOOK = [
  { id: 1, name: "Novák s.r.o.", identificationNumber: "12345678" },
  { id: 2, name: "ŠKODA AUTO a.s.", identificationNumber: "00177041" },
  { id: 3, name: "Pekárna Novákovi", identificationNumber: "87654321" },
  { id: 4, name: "Jiná firma", identificationNumber: "11111111" },
];

function assertSchemaValid() {
  for (const req of fake.requests) {
    assert.deepEqual(validateRequest(req.query, req.variables).errors, [], req.query);
  }
}

const ORDER_LISTS = [
  "list_received_orders",
  "list_issued_orders",
  "list_received_offers",
  "list_issued_offers",
  "list_received_inquiries",
  "list_issued_inquiries",
  "list_services",
  "list_repairs",
];

test("validator sanity: the old filter (partnerAddress.identificationNumber) is rejected by the schema", () => {
  const query = "query Q($where: IOrderDocumentFilterInput) { receivedOrders(where: $where) { totalCount } }";
  const { errors } = validateRequest(query, { where: { partnerAddress: { identificationNumber: { eq: "12345678" } } } });
  assert.ok(errors.some((m) => m.includes("identificationNumber")), errors.join("; "));
});

test("validator sanity: businessAddress.name accepts eq only (no contains)", () => {
  const query = "query Q($where: IOrderDocumentFilterInput) { receivedOrders(where: $where) { totalCount } }";
  const { errors } = validateRequest(query, { where: { partnerAddress: { businessAddress: { name: { contains: "ABC" } } } } });
  assert.ok(errors.some((m) => m.includes("contains")), errors.join("; "));
});

for (const name of ORDER_LISTS) {
  test(`${name}: partnerIco is resolved to company.id, every request is schema-valid`, async () => {
    companies([42]);
    const r = await fake.call(name, { partnerIco: " 12345678 ", dateFrom: "2026-01-01" });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.requests.length, 2);
    const [lookup, list] = fake.requests;
    assert.ok(isLookup(lookup));
    assert.deepEqual(lookup.variables.where, { identificationNumber: { eq: "12345678" } });
    assert.deepEqual(list.variables.where, {
      dateOfIssue: { gte: "2026-01-01" },
      partnerAddress: { company: { id: { eq: 42 } } },
    });
    assertSchemaValid();
  });

  test(`${name}: partnerName (part of the name) is resolved via the address book to company.id`, async () => {
    addressBook(BOOK);
    const r = await fake.call(name, { partnerName: "  škoda " });
    assert.ok(!r.isError, text(r));
    assert.equal(fake.requests.length, 2);
    const [scan, list] = fake.requests;
    assert.ok(isScan(scan));
    assert.deepEqual(list.variables.where, { partnerAddress: { company: { id: { eq: 2 } } } });
    assert.deepEqual(data(r).partnerCompanies, [{ id: 2, name: "ŠKODA AUTO a.s.", identificationNumber: "00177041" }]);
    assertSchemaValid();
  });
}

test("validator sanity: companies businessAddress.name accepts eq only (hence the client-side scan)", () => {
  const query = "query Q($where: ICompanyFilterInput) { companies(where: $where) { totalCount } }";
  const { errors } = validateRequest(query, { where: { businessAddress: { name: { contains: "ABC" } } } });
  assert.ok(errors.some((m) => m.includes("contains")), errors.join("; "));
});

test("partnerName matches case- and diacritics-insensitively; several companies are ORed and listed", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_received_orders", { partnerName: "NOVAK" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests[1].variables.where, {
    partnerAddress: { or: [{ company: { id: { eq: 1 } } }, { company: { id: { eq: 3 } } }] },
  });
  const d = data(r);
  assert.deepEqual(d.partnerCompanies.map((c) => c.id), [1, 3]);
  assert.match(d.message, /odpovídá 2 firmám z adresáře/);
  assert.match(d.message, /Novák s\.r\.o\. \(IČO 12345678, id 1\)/);
  assert.match(d.message, /Pekárna Novákovi/);
  assertSchemaValid();
});

test("partnerName scan reads the whole address book page by page", async () => {
  const big = Array.from({ length: 1203 }, (_, i) => ({ id: i + 1, name: `Firma ${i + 1}`, identificationNumber: null }));
  big[1100].name = "Hledaný Partner s.r.o.";
  addressBook(big);
  const r = await fake.call("list_received_orders", { partnerName: "hledany partner" });
  assert.ok(!r.isError, text(r));
  const scans = fake.requests.filter(isScan);
  assert.deepEqual(scans.map((q) => q.variables.skip), [0, 500, 1000]);
  assert.deepEqual(scans[0].variables.order, [{ id: "ASC" }]);
  assert.deepEqual(fake.requests.at(-1).variables.where, { partnerAddress: { company: { id: { eq: 1101 } } } });
  assertSchemaValid();
});

test("partnerName matching no company returns an empty list with a Czech hint and sends no document query", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_issued_offers", { partnerName: "Neexistuje" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.filter((q) => !isScan(q)).length, 0, "only the address-book scan is sent");
  const d = data(r);
  assert.deepEqual(d.items, []);
  assert.equal(d.totalCount, 0);
  assert.match(d.message, /^Žádná firma v adresáři nemá v názvu „Neexistuje“/);
  assert.match(d.message, /bez vazby na adresář/);
  assert.match(d.message, /list_companies/);
});

test("partnerName matching more companies than the limit is refused with examples", async () => {
  addressBook(Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `Stavby ${i + 1}` })));
  const r = await fake.call("list_received_orders", { partnerName: "stavby" });
  assert.ok(r.isError);
  assert.match(text(r), /odpovídá 21 firmám/);
  assert.match(text(r), /nejvýše 20/);
  assert.match(text(r), /Stavby 1 \(id 1\)/);
  assert.equal(fake.requests.filter((q) => !isScan(q)).length, 0);
});

test("an address book larger than the scan limit is refused before matching", async () => {
  addressBook(BOOK, { totalCount: 20_001 });
  const r = await fake.call("list_received_orders", { partnerName: "Novák" });
  assert.ok(r.isError);
  assert.match(text(r), /20001 firem/);
  assert.match(text(r), /partnerIco/);
  assert.equal(fake.requests.length, 1);
});

test("partnerIco and partnerName together intersect the company sets", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_received_orders", { partnerIco: "12345678", partnerName: "Novák" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests.at(-1).variables.where, { partnerAddress: { company: { id: { eq: 1 } } } });
  assert.deepEqual(data(r).partnerCompanies.map((c) => c.id), [1]);
  assertSchemaValid();
});

test("partnerIco and partnerName without a common company return an empty list", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_received_orders", { partnerIco: "11111111", partnerName: "Novák" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.filter((q) => !isLookup(q) && !isScan(q)).length, 0);
  assert.match(data(r).message, /zároveň IČO 11111111 a v názvu „Novák“/);
});

test("IČO without leading zeros is retried padded to 8 digits and the message says so", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_received_orders", { partnerIco: "177041" });
  assert.ok(!r.isError, text(r));
  const lookups = fake.requests.filter(isLookup);
  assert.deepEqual(lookups.map((q) => q.variables.where.identificationNumber.eq), ["177041", "00177041"]);
  assert.deepEqual(fake.requests.at(-1).variables.where, { partnerAddress: { company: { id: { eq: 2 } } } });
  assert.match(data(r).message, /použito IČO 00177041 \(doplněné úvodní nuly\)/);
  assertSchemaValid();
});

test("IČO found as given is not padded", async () => {
  addressBook([{ id: 7, name: "Krátké IČO", identificationNumber: "177041" }]);
  const r = await fake.call("list_received_orders", { partnerIco: "177041" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.filter(isLookup).length, 1);
  assert.equal(data(r).message, undefined);
});

test("short IČO not found even padded names both forms", async () => {
  addressBook(BOOK);
  const r = await fake.call("list_received_orders", { partnerIco: "999" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.filter(isLookup).length, 2);
  assert.match(data(r).message, /^Firma s IČO 999 \(ani 00000999 s doplněnými úvodními nulami\) v adresáři není/);
});

test("several companies with the same IČO are combined with or (IdOperationFilterInput has no `in`)", async () => {
  companies([3, 9]);
  const r = await fake.call("list_received_orders", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests[1].variables.where, {
    partnerAddress: { or: [{ company: { id: { eq: 3 } } }, { company: { id: { eq: 9 } } }] },
  });
  assertSchemaValid();
});

test("unknown IČO returns an empty list with a Czech message and sends no document query", async () => {
  companies([]);
  const r = await fake.call("list_received_orders", { partnerIco: "99999999" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 1, "only the company lookup is sent");
  const d = data(r);
  assert.deepEqual(d.items, []);
  assert.equal(d.totalCount, 0);
  assert.equal(d.totalPages, 1);
  assert.equal(d.hasNextPage, false);
  assert.match(d.message, /^Firma s IČO 99999999 v adresáři není\. /);
  assert.match(d.message, /bez vazby na adresář/);
  assert.match(d.message, /list_companies/);
  assertSchemaValid();
});

for (const [param, blank] of [["partnerIco", ""], ["partnerIco", "   "], ["partnerName", ""], ["partnerName", "  "]]) {
  test(`blank ${param} ${JSON.stringify(blank)} is rejected instead of returning everything unfiltered`, async () => {
    const r = await fake.call("list_received_orders", { [param]: blank });
    assert.ok(r.isError);
    assert.match(text(r), new RegExp(`^Chyba: Parametr ${param} je prázdný`));
    assert.equal(fake.requests.length, 0, "no request is sent");
  });
}

test("whitespace inside the IČO is removed before the lookup", async () => {
  companies([42]);
  await fake.call("list_received_orders", { partnerIco: "123 45 678" });
  assert.deepEqual(fake.requests[0].variables.where, { identificationNumber: { eq: "12345678" } });
});

test("a duplicate id in a complete lookup result is not mistaken for truncation", async () => {
  companies([5, 5]);
  const r = await fake.call("list_received_orders", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests[1].variables.where, { partnerAddress: { company: { id: { eq: 5 } } } });
});

test("an IČO shared by more companies than the lookup limit is reported, not silently truncated", async () => {
  companies(Array.from({ length: 50 }, (_, i) => i + 1), 51);
  const r = await fake.call("list_received_orders", { partnerIco: "12345678" });
  assert.ok(r.isError);
  assert.match(text(r), /51 firem/);
  assert.equal(fake.requests.length, 1);
});

test("without partner filters no company lookup is sent", async () => {
  const r = await fake.call("list_issued_offers", { documentNumber: "NV0001" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(fake.requests[0].variables.where, { documentNumber: { eq: "NV0001" } });
});

test("company lookup and document query stay in the agenda active at the start of the call", async () => {
  // switch_agenda lands between the lookup and the document query: company IDs
  // are agenda-specific, so the document query must still go to AGENDA.
  fake.respond = (req) => {
    if (!isLookup(req)) return undefined;
    fake.m3.setAgendaGuid(OTHER_AGENDA);
    return defaultResponse(req.query, req.variables, { companies: { totalCount: 1, items: [{ id: 42 }] } });
  };
  const r = await fake.call("list_received_orders", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 2);
  assert.deepEqual(fake.requests.map((req) => req.headers.agendaid), [AGENDA, AGENDA]);
});

test("without an active agenda the tool refuses before sending anything", async () => {
  fake.m3.setAgendaGuid(undefined);
  const r = await fake.call("list_received_orders", { partnerIco: "12345678" });
  assert.ok(r.isError);
  assert.match(text(r), /Agenda není nastavena/);
  assert.equal(fake.requests.length, 0);
});

test("warehouse documents keep filtering on partnerAddress.identificationNumber (unchanged)", async () => {
  const r = await fake.call("list_received_delivery_notes", { partnerIco: "12345678" });
  assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.length, 1, "no company lookup for in-store documents");
  assert.deepEqual(fake.requests[0].variables.where, { partnerAddress: { identificationNumber: { eq: "12345678" } } });
  assertSchemaValid();
});

// --- MR !33 review fixes -----------------------------------------------------

test("partnerIco + partnerName: the name limit applies to the intersection, not to the whole address book", async () => {
  // 30 companies named "Stavby …", only two of them carry the IČO.
  const book = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    name: `Stavby ${i + 1}`,
    identificationNumber: i < 2 ? "22222222" : `3${String(i).padStart(7, "0")}`,
  }));
  addressBook(book);
  const r = await fake.call("list_received_orders", { partnerIco: "22222222", partnerName: "stavby" });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(fake.requests.at(-1).variables.where, {
    partnerAddress: { or: [{ company: { id: { eq: 1 } } }, { company: { id: { eq: 2 } } }] },
  });
  assert.deepEqual(data(r).partnerCompanies.map((c) => c.id), [1, 2]);
  assertSchemaValid();
});

test("partnerIco + partnerName over the limit: the error does not advise partnerIco, which is already given", async () => {
  const book = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `Stavby ${i + 1}`, identificationNumber: "22222222" }));
  addressBook(book);
  const r = await fake.call("list_received_orders", { partnerIco: "22222222", partnerName: "stavby" });
  assert.ok(r.isError);
  assert.match(text(r), /odpovídá 21 firmám z adresáře s IČO 22222222/);
  assert.match(text(r), /nejvýše 20/);
  assert.doesNotMatch(text(r), /použij partnerIco/);
  assert.equal(fake.requests.filter((q) => !isLookup(q) && !isScan(q)).length, 0);
});

test("partnerName alone over the limit still advises partnerIco", async () => {
  addressBook(Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `Stavby ${i + 1}` })));
  const r = await fake.call("list_received_orders", { partnerName: "stavby" });
  assert.ok(r.isError);
  assert.match(text(r), /použij partnerIco/);
});

test("normalizePartnerName: dots, commas and spacing of legal forms compare equal", () => {
  const n = partner.normalizePartnerName;
  assert.equal(n("Novák s.r.o."), n("Novák s. r. o."));
  assert.equal(n("Novák s.r.o."), n("NOVÁK,  s r o"));
  assert.equal(n("ŠKODA AUTO a.s."), n("Škoda Auto a. s."));
  assert.equal(n("ŠKODA AUTO a.s."), "skoda auto as");
  assert.equal(n("  Pekárna\tNovákovi  "), "pekarna novakovi");
  assert.equal(n(" . , "), "");
});

for (const [needle, id] of [["novák s. r. o.", 1], ["Novák, s.r.o", 1], ["auto a. s.", 2], ["AUTO A.S", 2]]) {
  test(`partnerName ${JSON.stringify(needle)} finds the company regardless of how the legal form is written`, async () => {
    addressBook(BOOK);
    const r = await fake.call("list_received_orders", { partnerName: needle });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(data(r).partnerCompanies.map((c) => c.id), [id]);
  });
}

for (const blank of [".", " . , ", ",,"]) {
  test(`partnerName ${JSON.stringify(blank)} empty after normalization is rejected like a blank one`, async () => {
    addressBook(BOOK);
    const r = await fake.call("list_received_orders", { partnerName: blank });
    assert.ok(r.isError);
    assert.match(text(r), /^Chyba: Parametr partnerName je prázdný/);
    assert.equal(fake.requests.length, 0, "no request is sent");
  });
}

test("resolvePartnerName refuses an empty needle when called directly", async () => {
  await assert.rejects(partner.resolvePartnerName(fake.m3, " . "), /Parametr partnerName je prázdný/);
});

test("paging documents with the same partnerName reuses the address-book scan", async () => {
  addressBook(BOOK);
  const r1 = await fake.call("list_received_orders", { partnerName: "Novák", page: 1 });
  const r2 = await fake.call("list_received_orders", { partnerName: "Novák", page: 2 });
  const r3 = await fake.call("list_issued_offers", { partnerName: "škoda", page: 3 });
  for (const r of [r1, r2, r3]) assert.ok(!r.isError, text(r));
  assert.equal(fake.requests.filter(isScan).length, 1, "one scan serves all pages and lists of the agenda");
  assert.deepEqual(fake.requests.at(-1).variables.where, { partnerAddress: { company: { id: { eq: 2 } } } });
});

test("the scan cache is per agenda", async () => {
  addressBook(BOOK);
  await fake.call("list_received_orders", { partnerName: "Novák" });
  fake.m3.setAgendaGuid(OTHER_AGENDA);
  await fake.call("list_received_orders", { partnerName: "Novák" });
  const scans = fake.requests.filter(isScan);
  assert.equal(scans.length, 2);
  assert.deepEqual(scans.map((q) => q.headers.agendaid), [AGENDA, OTHER_AGENDA]);
});

test("the scan cache expires after COMPANY_SCAN_CACHE_TTL_MS", async (t) => {
  assert.equal(partner.COMPANY_SCAN_CACHE_TTL_MS, 60_000);
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.after(() => mock.timers.reset());
  addressBook(BOOK);
  await fake.call("list_received_orders", { partnerName: "Novák" });
  mock.timers.tick(partner.COMPANY_SCAN_CACHE_TTL_MS - 1_000);
  await fake.call("list_received_orders", { partnerName: "Novák" });
  assert.equal(fake.requests.filter(isScan).length, 1, "still cached");
  mock.timers.tick(2_000);
  await fake.call("list_received_orders", { partnerName: "Novák" });
  assert.equal(fake.requests.filter(isScan).length, 2, "expired → scanned again");
});

test("the scan cache is per client (session) and cleared by clearCompanyScanCache(client)", async () => {
  // Stub clients stand in for two HTTP sessions (each has its own MoneyS3Client).
  const stub = () => {
    const c = { scans: 0 };
    c.query = async () => {
      c.scans++;
      return { companies: { totalCount: 1, items: [{ id: 1, identificationNumber: null, businessAddress: { name: "Novák s.r.o." } }] } };
    };
    return c;
  };
  const a = stub();
  const b = stub();
  const opts = { agendaGuid: AGENDA };
  await partner.resolvePartnerName(a, "Novák", opts);
  await partner.resolvePartnerName(a, "Novák", opts);
  await partner.resolvePartnerName(b, "Novák", opts);
  assert.deepEqual([a.scans, b.scans], [1, 1]);
  partner.clearCompanyScanCache(a);
  await partner.resolvePartnerName(a, "Novák", opts);
  await partner.resolvePartnerName(b, "Novák", opts);
  assert.deepEqual([a.scans, b.scans], [2, 1], "clearing one client keeps the other's cache");
});

test("a company created in the session is found by partnerName at once (create_company clears the cache)", async () => {
  let book = BOOK;
  addressBook(book);
  const before = await fake.call("list_received_orders", { partnerName: "Nová firma" });
  assert.ok(!before.isError, text(before));
  assert.equal(data(before).totalCount, 0);
  fake.respond = (req) => {
    if (/\bcreateCompany\b/.test(req.query)) book = [...BOOK, { id: 99, name: "Nová firma s.r.o." }];
    return undefined;
  };
  const created = await fake.call("create_company", { name: "Nová firma s.r.o." });
  assert.ok(!created.isError, text(created));
  addressBook(book);
  const after = await fake.call("list_received_orders", { partnerName: "Nová firma" });
  assert.ok(!after.isError, text(after));
  assert.deepEqual(data(after).partnerCompanies.map((c) => c.id), [99]);
  assert.equal(fake.requests.filter(isScan).length, 2);
});
