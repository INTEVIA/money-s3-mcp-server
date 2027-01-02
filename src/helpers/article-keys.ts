/**
 * Article references in writes (#24, verified 2026-12-17 in the TEST agenda 019).
 *
 * Money S3 pairs an article (KmKarta) of an XML import by its catalogue
 * number, bar code or PLU — never by GUID and never by the shortcut. An item,
 * a warehouse stock or an order line that names its article only by GUID ends
 * with "[-20002] Pro záznamy bez klíče je nastaven režim zpracování chyba"
 * ("Nenalezena skladová zásoba" on orders). Tools keep the `articleGuid`
 * parameter (it is what get_* returns); before the mutation is sent every
 * `article: { guid }` without a pairing key gets the article's own catalogue /
 * bar code / PLU from the agenda. An article that has none of them cannot be
 * referenced by an import at all — the write is refused before anything is sent.
 */

import type { MoneyS3Client } from "../graphql/client.js";
import type { CollectionResponse } from "./types.js";
import { ARTICLE_PAIRING_KEYS } from "../graphql/queries/lookups.js";

/** Fields Money pairs an article by (in this order of preference). */
export const ARTICLE_PAIRING_FIELDS = ["catalogue", "barCode", "plu"] as const;

/** Mutations whose top-level input IS the article (paired by update_article's own guard). */
const ARTICLE_MUTATIONS = new Set(["createArticle", "updateArticle", "deleteArticle"]);

/** Refusal of a write whose article cannot be paired; nothing was sent. */
export class ArticleKeyError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasPairingKey(article: Record<string, unknown>): boolean {
  return ARTICLE_PAIRING_FIELDS.some((f) => typeof article[f] === "string" && (article[f] as string).trim() !== "");
}

/** Every `article` object (at any depth below the top level) that names only a GUID. */
function guidOnlyArticles(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const v of value) guidOnlyArticles(v, out);
  } else if (isObject(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (key === "article" && isObject(v) && typeof v.guid === "string" && !hasPairingKey(v)) out.push(v);
      else guidOnlyArticles(v, out);
    }
  }
  return out;
}

function cloneDeep<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * The variables with the pairing keys added to every GUID-only article
 * reference. Throws ArticleKeyError for an unknown article or one without any
 * key; other errors (the read failed) propagate.
 */
export async function withArticlePairingKeys(
  client: MoneyS3Client,
  variables: Record<string, unknown>,
  mutationKey: string,
  agendaGuid: string | undefined,
): Promise<Record<string, unknown>> {
  if (ARTICLE_MUTATIONS.has(mutationKey)) return variables;
  const copy = cloneDeep(variables);
  const refs = Object.values(copy).flatMap((v) => guidOnlyArticles(v));
  if (refs.length === 0) return variables;
  const guids = [...new Set(refs.map((r) => (r.guid as string).toLowerCase()))];
  const result = await client.query<CollectionResponse>(
    ARTICLE_PAIRING_KEYS,
    { take: guids.length + 1, where: { guid: { in: guids } } },
    { agendaGuid },
  );
  const byGuid = new Map<string, Record<string, unknown>>();
  for (const item of result.articles?.items ?? []) {
    if (typeof item.guid === "string") byGuid.set(item.guid.replace(/[{}]/g, "").toLowerCase(), item);
  }
  for (const ref of refs) {
    const guid = ref.guid as string;
    const article = byGuid.get(guid.toLowerCase());
    if (!article) {
      throw new ArticleKeyError(`Artikl s GUID „${guid}“ v agendě není (list_articles) — nic se do Money neodeslalo.`);
    }
    const keys = ARTICLE_PAIRING_FIELDS.filter((f) => typeof article[f] === "string" && (article[f] as string).trim() !== "");
    if (keys.length === 0) {
      throw new ArticleKeyError(
        `Artikl s GUID „${guid}“ nemá katalogové číslo, čárový kód ani PLU. Money S3 páruje artikl při importu jen ` +
          "podle nich (podle GUID ani zkratky ne), takže ho na doklad ani na zásobu zapsat nejde. Doplň artiklu " +
          "katalogové číslo přímo v Money — nic se do Money neodeslalo.",
      );
    }
    for (const f of keys) ref[f] = article[f];
  }
  return copy;
}
