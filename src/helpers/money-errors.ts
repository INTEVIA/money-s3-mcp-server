/**
 * Translate known Money S3 import errors (importStatus.stateInfo) into
 * actionable Czech hints that name the tool parameter to fill in.
 *
 * Error codes come from a live test against a demo agenda documented in
 * hlebtkachenko/moneys3-mcp, MIT (CHANGELOG 2.1.2).
 *
 * Matching is deliberately narrow: only the numeric error codes (with digit
 * boundaries, so "FV-500012" does not count as -50001) and the one exact
 * rejection phrase we know. Generic words like "číselná řada" or "členění DPH"
 * also appear in unrelated errors (duplicate number, unknown prefix, unknown
 * členění DPH), where a hint would tell the agent the opposite of what went
 * wrong. The hints are worded conditionally for the same reason.
 */

interface ImportErrorHint {
  pattern: RegExp;
  hint: string;
  /** True for a warning of an import that succeeded (shown only with warningsToo). */
  warning?: boolean;
}

/** Match a Money error code as a whole number, e.g. code(50001) → /(?<!\d)-50001(?!\d)/. */
function code(n: number): string {
  return `(?<!\\d)-${n}(?!\\d)`;
}

/** A report message with this exact code, as reportMessages() writes it: "[37006] …" (#75). */
function reportCode(n: number): string {
  return `\\[${n}\\]`;
}

const HINTS: ImportErrorHint[] = [
  {
    // -37120 issued invoice, -35500 liability / received invoice: "musíte uvést zkratku účtu nebo pokladny"
    // (none given, none preset) or "Uvedli jste neplatnou zkratku účtu nebo pokladny" (the shortcut given
    // does not exist in the agenda; verified live 2026-12-18 in the TEST agenda, #79).
    pattern: new RegExp(`${code(37120)}|${code(35500)}|zkratku\\s+účtu\\s+nebo\\s+pokladny`, "i"),
    hint:
      "Zkratka účtu úhrady nebo pokladny chybí, nebo v agendě neexistuje. Ověřte ji v " +
      "list_bank_account_cash_boxes (v účetním roce dokladu) a zadejte paymentAccountShortCut (faktury, " +
      "závazky), cashBoxShortCut (pokladní doklad) nebo bankAccountShortCut (bankovní doklad); bez ní se " +
      "použije účet z XML definice přenosu, pokud ho přednastavuje.",
  },
  {
    pattern: new RegExp(code(50001)),
    hint:
      "Pokud doklad nemá číselnou řadu a XML definice přenosu žádnou nepřednastavuje, zadejte " +
      "numericalSeriePrefix — prefixy viz list_numerical_series.",
  },
  {
    pattern: new RegExp(code(37094)),
    hint:
      "Pokud má doklad předkontaci bez členění DPH, zadejte i vatClassificationShortCut — " +
      "zkratky viz list_vat_classifications.",
  },
  {
    // Verified 2026-12-15 (agenda 019): update of a cash voucher that pays an invoice.
    pattern: new RegExp(`${code(37069)}|Doklad vytváří úhrady`),
    hint:
      "Money nedovolí importem opravit doklad, který vytváří úhrady (např. pokladní doklad " +
      "hradící fakturu). Opravu je nutné udělat přímo v Money S3; zápis neopakuj.",
  },
  {
    // Verified 2026-12-15: create_company without IČO and code, update by GUID only.
    pattern: new RegExp(`${code(20002)}|Pro záznamy bez klíče`),
    hint:
      "Záznam nemá klíč, podle kterého Money S3 páruje import (u firmy IČO nebo kód partnera, u dokladu číslo). " +
      "U firmy bez IČO zadej code (kód partnera).",
  },
  {
    // Verified 2026-12-15: received order in an agenda without a warehouse. Verified
    // 2026-12-17 (#78) in the TEST agenda WITH a warehouse: every one of the six order /
    // offer / inquiry types refuses a non-stock item the same way (Money gets
    // <NesklPolozka/>), with definition _O+P+N; with a warehouse but no article it is
    // „Nenalezena skladová zásoba“.
    pattern: /Nenalezen sklad/,
    hint:
      "Money nenašlo sklad dokladu. Agenda musí mít aspoň jeden sklad (list_warehouses). Objednávky, nabídky a " +
      "poptávky v agendě se skladem Money s položkou bez skladu a artiklu (neskladovou) může odmítnout takto i tak — " +
      "zadej u položky warehouseCode a articleGuid skladové zásoby (list_warehouse_stocks), nebo doklad pořiď přímo v Money.",
  },
  {
    // Verified 2026-12-17 (#78): order item with warehouseCode but no article.
    pattern: /Nenalezena skladová zásoba/,
    hint:
      "Money nenašlo skladovou zásobu položky: položka se skladem musí mít i artikl, který na tom skladu má zásobu " +
      "(articleGuid z list_warehouse_stocks / list_articles; zásobu založí create_warehouse_stock).",
  },
  {
    // Verified 2026-12-15: 37006 (vydaná faktura), 37111 (pokladní doklad, závazek…).
    // The codes carry several texts, so only the wording counts.
    pattern: /zrušit původní zaúčtování[^\n]*vytvořit zaúčtování nové/,
    warning: true,
    hint:
      "Money doklad po změně znovu zaúčtovalo (původní zápisy v účetním deníku nahradilo novými). " +
      "Je to běžné varování opravy zaúčtovaného dokladu.",
  },
  {
    // Verified 2026-12-15 (37006 / -37095): a document without předkontace is not posted.
    pattern: /zruší se zaúčtování dokladu|není vyplněna předkontace/,
    warning: true,
    hint:
      "Doklad nemá předkontaci, a proto není zaúčtovaný (u opravy zaúčtovaného dokladu to znamená, že se " +
      "jeho zaúčtování v účetním deníku zrušilo). " +
      "Pokud se má účtovat, zadej accountAssignmentShortCut — zkratky viz list_account_assignments_acc.",
  },
  {
    // Verified 2026-12-15: edit of a document in a VAT period already filed.
    pattern: new RegExp(`${reportCode(30048)}|${reportCode(30050)}`),
    warning: true,
    hint:
      "Doklad patří do období DPH, které už bylo uzavřeno (podané přiznání). Změna se do Money " +
      "zapsala, ale může vyžadovat opravné / dodatečné přiznání — upozorni na to uživatele.",
  },
  {
    // Verified 2026-12-15: a document without some date gets it filled in (37000, 37001, 37002,
    // 37050 …; the same code names different dates per document type, so the wording counts).
    pattern: /Importovaný doklad neobsahuje datum/,
    warning: true,
    hint:
      "Doklad neměl některé datum (které — viz moneyMessages) a Money ho doplnilo (dnešní datum, " +
      "splatnost z konfigurace). Zkontroluj data dokladu.",
  },
];

/**
 * Return the hints matching an import error text, joined into one string,
 * or `undefined` when no known error is recognised. With `warningsToo` the
 * hints for warnings of a successful import are included as well.
 */
export function explainImportError(
  stateInfo: string | undefined | null,
  options: { warningsToo?: boolean } = {},
): string | undefined {
  if (!stateInfo) return undefined;
  const hints = HINTS
    .filter((h) => (options.warningsToo ? true : !h.warning) && h.pattern.test(stateInfo))
    .map((h) => h.hint);
  return hints.length > 0 ? hints.join(" ") : undefined;
}
