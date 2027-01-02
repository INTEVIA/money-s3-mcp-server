/**
 * Money S3 import report (#75).
 *
 * `importStatus.stateInfo` only says "podrobnosti – viz výstupní zpráva
 * importu". The real errors and warnings are in `ReportXmlString`, an XML
 * document like:
 *
 *   <MoneyReport><Status>WarningError</Status><SeznamFaktVyd><FaktVyd>
 *     <Status>WarningError</Status>
 *     <Action IdentifyResult="ExistingValue" ImportMode="Update">Update</Action>
 *     <Reference><ID keyName="Doklad">FV26001</ID></Reference>
 *     <ErrorInfo><ErrorTypeCoded>BusinessError</ErrorTypeCoded>
 *       <ErrorCode>37006</ErrorCode><ErrorDescription>…</ErrorDescription></ErrorInfo>
 *     <Data>…the XML Money generated from the request…</Data>
 *   </FaktVyd></SeznamFaktVyd></MoneyReport>
 *
 * This module reads only what an agent can act on — per imported record its
 * status, the action Money took (Add = new record, Update = existing record
 * overwritten) and the messages — and never the `<Data>` echo. Parsing is a
 * tolerant regex scan, not a full XML parser: a report it does not understand
 * yields no messages, never an error.
 */

import type { ImportStatusClient } from "./import-poller.js";

/** One error / warning Money reported for an imported record. */
export interface ImportMessage {
  /** Money error code, e.g. "-50001" or "37006". */
  code: string;
  /** Message text from Money (Czech). */
  text: string;
}

/** One imported record of the report. */
export interface ImportRecord {
  /** XML element of the record, e.g. "FaktVyd", "PokDokl", "Firma". */
  kind: string;
  /** List element the record is in, e.g. "SeznamFaktVyd" (the first list holds the written record). */
  list: string;
  /** Status of the record: OK, WarningError, FatalError, … */
  status?: string;
  /** What Money did: "Add" (new record), "Update" (existing record changed), … */
  action?: string;
  /** How Money paired the record: "NoValue" (nothing found) or "ExistingValue". */
  identifyResult?: string;
  /** Identification Money reports (key name → value), e.g. { Doklad: "FV26001" }. */
  reference?: Record<string, string>;
  messages: ImportMessage[];
}

export interface ImportReport {
  /** Overall report status. */
  status?: string;
  records: ImportRecord[];
  /**
   * Messages of the report's `<Control>` block — about the import as a whole,
   * not a record. Verified 2026-12-17 (TEST agenda): an entity the definition's
   * filter does not tick ends WARNING with no record and
   * `<Control><NoEntity>…[99999] Nebyl proveden import žádného záznamu…`.
   */
  control?: ImportMessage[];
}

/** Report query: separate from IMPORT_STATUS_QUERY so the poll stays small. */
export const IMPORT_REPORT_QUERY = /* GraphQL */ `
  query ImportReport($importGuid: UUID!) {
    importStatus(importGuid: $importGuid) {
      ReportXmlString
    }
  }
`;

/** Limits keeping the report small in a tool response. */
const MAX_RECORDS = 20;
const MAX_MESSAGES_PER_RECORD = 20;
const MAX_TEXT_LENGTH = 500;
/** Messages of the whole report returned by reportMessages(). */
const MAX_MESSAGES = 30;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
      if (entity[0] === "#") {
        const cp = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      return ENTITIES[entity.toLowerCase()] ?? match;
    })
    .trim();
}

function clip(text: string): string {
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text;
}

/** Text of the first `<tag>` directly in `xml` (no nested same-name element expected). */
function firstTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? decodeXml(match[1]) : undefined;
}

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match ? decodeXml(match[1]) : undefined;
}

/**
 * Parse `ReportXmlString`. Returns undefined for an empty or unrecognisable
 * report.
 */
export function parseImportReport(xml: string | null | undefined): ImportReport | undefined {
  if (typeof xml !== "string" || !xml.includes("<MoneyReport")) return undefined;
  // The <Data> echo can contain the same tag names (and is large) — drop it first.
  const body = xml.replace(/<Data>[\s\S]*?<\/Data>/g, "");
  const overall = /<MoneyReport[^>]*>\s*<Status>([^<]*)<\/Status>/.exec(body)?.[1];
  const records: ImportRecord[] = [];
  // A record is an element holding its own <Status> and an <Action> or <ErrorInfo>:
  // <Seznam…><Kind>…</Kind></Seznam…>. Scan list containers, then their children.
  const listRe = /<(Seznam\w+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  for (const list of body.matchAll(listRe)) {
    const recordRe = /<(\w+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
    for (const rec of list[2].matchAll(recordRe)) {
      if (records.length >= MAX_RECORDS) break;
      const [, kind, inner] = rec;
      if (!/<Status>|<Action[\s>]|<ErrorInfo>/.test(inner)) continue;
      const actionMatch = /<Action([^>]*)>([^<]*)<\/Action>/.exec(inner);
      const reference: Record<string, string> = {};
      const refBlock = firstTagRaw(inner, "Reference");
      if (refBlock) {
        for (const id of refBlock.matchAll(/<ID([^>]*)>([^<]*)<\/ID>/g)) {
          const key = attribute(id[1], "keyName");
          const value = decodeXml(id[2]);
          if (key && value) reference[key] = value;
        }
      }
      const messages: ImportMessage[] = [];
      for (const info of inner.matchAll(/<ErrorInfo>([\s\S]*?)<\/ErrorInfo>/g)) {
        if (messages.length >= MAX_MESSAGES_PER_RECORD) break;
        const text = firstTag(info[1], "ErrorDescription") ?? "";
        const errorCode = firstTag(info[1], "ErrorCode") ?? "";
        if (text || errorCode) messages.push({ code: errorCode, text: clip(text) });
      }
      const status = firstTagBeforeChildren(inner);
      records.push({
        kind,
        list: list[1],
        ...(status !== undefined ? { status } : {}),
        ...(actionMatch ? { action: decodeXml(actionMatch[2]) } : {}),
        ...(actionMatch && attribute(actionMatch[1], "IdentifyResult") !== undefined
          ? { identifyResult: attribute(actionMatch[1], "IdentifyResult") }
          : {}),
        ...(Object.keys(reference).length > 0 ? { reference } : {}),
        messages,
      });
    }
  }
  const control: ImportMessage[] = [];
  for (const block of body.matchAll(/<Control>([\s\S]*?)<\/Control>/g)) {
    for (const info of block[1].matchAll(/<ErrorInfo>([\s\S]*?)<\/ErrorInfo>/g)) {
      if (control.length >= MAX_MESSAGES_PER_RECORD) break;
      const text = firstTag(info[1], "ErrorDescription") ?? "";
      const errorCode = firstTag(info[1], "ErrorCode") ?? "";
      if (text || errorCode) control.push({ code: errorCode, text: clip(text) });
    }
  }
  if (overall === undefined && records.length === 0 && control.length === 0) return undefined;
  return {
    ...(overall !== undefined ? { status: decodeXml(overall) } : {}),
    records,
    ...(control.length > 0 ? { control } : {}),
  };
}

function firstTagRaw(xml: string, tag: string): string | undefined {
  return new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1];
}

/** The record's own <Status> (the first one, before any nested element's). */
function firstTagBeforeChildren(inner: string): string | undefined {
  const match = /^\s*<Status>([^<]*)<\/Status>/.exec(inner) ?? /<Status>([^<]*)<\/Status>/.exec(inner);
  return match ? decodeXml(match[1]) : undefined;
}

/** All messages of a report, flattened ("[code] text"), without duplicates. */
export function reportMessages(report: ImportReport | undefined): string[] {
  if (!report) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rec of [{ messages: report.control ?? [] }, ...report.records]) {
    for (const m of rec.messages) {
      const line = m.code ? `[${m.code}] ${m.text}` : m.text;
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
        if (out.length >= MAX_MESSAGES) return [...out, "… další hlášky vynechány"];
      }
    }
  }
  return out;
}

/**
 * Compact form for a tool response: per record the action and messages.
 * Returns undefined when there is nothing worth showing.
 */
export function reportSummary(report: ImportReport | undefined): Array<Record<string, unknown>> | undefined {
  if (!report) return undefined;
  if (report.records.length === 0) {
    if (!report.control?.length) return undefined;
    return [{ ...(report.status !== undefined ? { status: report.status } : {}), messages: reportMessages(report) }];
  }
  return report.records.map((rec) => ({
    ...(rec.action !== undefined ? { action: rec.action } : {}),
    ...(rec.reference !== undefined ? { reference: rec.reference } : {}),
    ...(rec.status !== undefined ? { status: rec.status } : {}),
    ...(rec.messages.length > 0 ? { messages: rec.messages.map((m) => (m.code ? `[${m.code}] ${m.text}` : m.text)) } : {}),
  }));
}

/**
 * Read and parse the report of an import. Never throws: a failed query or an
 * unreadable report gives undefined (the report is a diagnostic extra, the
 * import state is already known).
 */
export async function fetchImportReport(
  client: ImportStatusClient,
  guid: string,
  agendaGuid?: string,
): Promise<ImportReport | undefined> {
  try {
    const result = await client.query<{ importStatus: { ReportXmlString?: string | null } | null }>(
      IMPORT_REPORT_QUERY,
      { importGuid: guid },
      { agendaGuid },
    );
    return parseImportReport(result?.importStatus?.ReportXmlString);
  } catch {
    return undefined;
  }
}

/**
 * The import wrote nothing: the report has no record at all, only messages
 * about the import as a whole (`<Control>`). Money ends such an import with
 * WARNING (verified 2026-12-17: create_vat_accounting_tr and
 * create_account_assignment_tr in an agenda whose import definitions do not
 * tick the entity — "[99999] Nebyl proveden import žádného záznamu …").
 */
export function nothingImported(report: ImportReport | undefined): boolean {
  return report !== undefined && report.records.length === 0 && (report.control?.length ?? 0) > 0;
}

/**
 * Records Money paired with an existing record ("Update" / "ExistingValue").
 * For a create_* that means an existing record was overwritten (#73).
 */
export function overwrittenRecords(report: ImportReport | undefined): ImportRecord[] {
  return ownRecords(report).filter((r) => r.action === "Update" || r.identifyResult === "ExistingValue");
}

/**
 * Records Money founded ("Add" / "NewValue"). For an update_* that means the
 * update was not paired with the existing record and a new one was made (#74).
 */
export function foundedRecords(report: ImportReport | undefined): ImportRecord[] {
  return ownRecords(report).filter((r) => r.action === "Add" || r.identifyResult === "NewValue");
}

/**
 * Records of the written entity itself: the first list of the report. Other
 * lists (e.g. a partner Money added to the address book along with an
 * invoice) must not count as the write's overwrite / new record (review !70).
 */
function ownRecords(report: ImportReport | undefined): ImportRecord[] {
  if (!report || report.records.length === 0) return [];
  const list = report.records[0].list;
  return report.records.filter((r) => r.list === list);
}
