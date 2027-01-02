import { AsyncLocalStorage } from "node:async_hooks";
import { GraphQLClient } from "graphql-request";
import type { Config } from "../config.js";
import type { OAuthManager } from "../auth/oauth.js";
import { waitForImport, type ImportResult } from "../helpers/import-poller.js";
import {
  getLegislation,
  setLegislation,
  classifyLegislationError,
  stripSkFields,
  stripSkFieldsByName,
  stripCzFields,
  czOnlyRootMessage,
  skOnlyRootMessage,
  normalizeQuery,
  pruneVariables,
  CZ_ONLY_GENERIC_MESSAGE,
  INCOMPLETE_DATA_WARNING,
  type LegislationErrorKind,
  type LegislationType,
} from "../helpers/legislation.js";
import { addToolWarning } from "../helpers/warnings.js";

/** Default request timeout: 30 seconds. */
const REQUEST_TIMEOUT_MS = 30_000;

/** The part of OAuthManager the client needs — lets tests inject a fake. */
export type TokenProvider = Pick<OAuthManager, "getToken">;

export interface MoneyS3ClientOptions {
  /** Custom fetch implementation (tests use a fake Money S3 API). */
  fetch?: typeof fetch;
}

/** Per-request options. */
export interface RequestOptions {
  /**
   * Run the request against this agenda instead of the session's active one.
   * Used to pin a mutation and its import polling to the same agenda even if
   * switch_agenda is called concurrently.
   */
  agendaGuid?: string;
}

/**
 * Czech message for a mutation Money S3 rejected with a legislation error.
 * The write is not resent (#26); the agent is told how to proceed safely.
 */
export function mutationLegislationMessage(kind: LegislationErrorKind, detail: string): string {
  const what =
    kind === "SK_ONLY"
      ? "pole dostupné jen pro agendy se slovenskou legislativou (SK) — agenda je zřejmě česká (CZ)"
      : "pole dostupné jen pro agendy s českou legislativou (CZ) — agenda je zřejmě slovenská (SK)";
  return (
    `Money odmítlo zápis: požadavek obsahuje ${what}. ` +
    "Zápis se automaticky neopakuje (mohl by se provést dvakrát). Pokud Money chybu ohlásilo až při " +
    "zpracování, mohl už být proveden — před dalším pokusem ověř stav příslušným list_/get_ nástrojem " +
    `a zápis pošli bez tohoto pole. Detail: ${detail}`
  );
}

/** A mutation failed in transit; Money S3 may or may not have queued it. */
export class MutationOutcomeUnknownError extends Error {
  override name = "MutationOutcomeUnknownError";
}

/**
 * True when a failed request may still have been processed by the server:
 * no HTTP response at all (timeout, abort, network error) or a 5xx response —
 * except a 5xx carrying a GraphQL request error (`errors`, no `data`): that
 * request never ran. A 4xx or a GraphQL error payload means the request was rejected.
 */
export function isOutcomeUnknown(error: unknown): boolean {
  if (error && typeof error === "object" && "response" in error) {
    const response = (error as { response?: { status?: number; errors?: unknown; body?: unknown } }).response;
    const status = response?.status;
    if (typeof status !== "number" || status < 500) return false;
    // A request error (validation of the document / variables) is raised before
    // execution: per the GraphQL spec the response then has `errors` and NO `data`
    // entry (an execution error has `data: null`). Hot Chocolate answers it with
    // HTTP 500 (verified 2026-12-15: a mutation with an unknown input field) — the
    // request never ran, so the outcome is known: rejected (#23 point 3).
    // Only HTTP 500 from the GraphQL server itself, with Hot Chocolate's error
    // `extensions` on every error: a gateway 502/503/504 may come after the
    // backend already processed the write.
    if (status === 500 && Array.isArray(response?.errors) && response.errors.length > 0 && typeof response.body === "string") {
      try {
        const body = JSON.parse(response.body) as Record<string, unknown>;
        const errors = body && typeof body === "object" && Array.isArray(body.errors) ? (body.errors as unknown[]) : [];
        const requestErrors =
          errors.length > 0 &&
          errors.every((e) => e !== null && typeof e === "object" && typeof (e as { extensions?: unknown }).extensions === "object");
        if (!("data" in body) && requestErrors) return false;
      } catch {
        // Not JSON: unknown.
      }
    }
    return true;
  }
  return true;
}

/**
 * Money S3 GraphQL client.
 *
 * Holds the *active agenda* of one MCP session. In HTTP mode every session gets
 * its own instance (see createSessionServer in src/server.ts) so switch_agenda
 * never affects other connected clients; the OAuth token cache (OAuthManager)
 * is shared. Headers are built per request — the client keeps no mutable
 * header state, so concurrent requests cannot leak an AgendaId to each other.
 */
export class MoneyS3Client {
  private graphqlClient: GraphQLClient;
  private config: Config;
  private auth: TokenProvider;
  private activeAgendaGuid: string | undefined;
  /**
   * Agenda pinned for the tool call running in the current async context
   * (see runWithPinnedAgenda). Scoped to this client = this MCP session.
   */
  private readonly pinnedAgenda = new AsyncLocalStorage<{ agendaGuid: string | undefined }>();

  constructor(config: Config, auth: TokenProvider, options: MoneyS3ClientOptions = {}) {
    this.config = config;
    this.auth = auth;
    this.activeAgendaGuid = config.agendaGuid;
    this.graphqlClient = new GraphQLClient(
      this.getEndpoint(),
      options.fetch ? { fetch: options.fetch } : {},
    );
  }

  /**
   * Switch the active agenda of this client (= this MCP session).
   * All subsequent requests of this session will use this GUID.
   */
  setAgendaGuid(guid: string): void {
    this.activeAgendaGuid = guid;
  }

  /**
   * Get the agenda GUID requests of the current call go to, or undefined if
   * not set. Inside runWithPinnedAgenda() this is the agenda pinned at the
   * start of the tool call, otherwise the session's active agenda.
   */
  getAgendaGuid(): string | undefined {
    const pin = this.pinnedAgenda.getStore();
    return pin ? pin.agendaGuid : this.activeAgendaGuid;
  }

  /**
   * Run `fn` (one whole tool call) with the agenda pinned to the session's
   * active agenda as it is right now. Every request made inside — including
   * multi-step handlers (lookup → list, read → write → import polling) — goes
   * to that agenda, even if switch_agenda runs concurrently in the same
   * session (#25). A nested call keeps the outer pin. An explicit
   * RequestOptions.agendaGuid still wins.
   */
  runWithPinnedAgenda<T>(fn: () => T): T {
    if (this.pinnedAgenda.getStore()) return fn();
    return this.pinnedAgenda.run({ agendaGuid: this.activeAgendaGuid }, fn);
  }

  /**
   * Get the detected legislation type for the agenda of the current call.
   */
  getLegislationType(): LegislationType | undefined {
    const agendaGuid = this.getAgendaGuid();
    if (!agendaGuid) return undefined;
    return getLegislation(agendaGuid);
  }

  /**
   * Execute a GraphQL query with automatic auth, timeout, retry on 401,
   * and legislation-aware field stripping.
   *
   * The agenda is resolved once at the start of the call and sent as a
   * per-request header, so a concurrent switch_agenda cannot redirect a
   * request (or its retries) mid-flight. Legislation is detected and cached
   * for exactly that agenda.
   *
   * On first call for an agenda, assumes SK (full fields). If the API answers
   * that an SK-only field is not available, SK fields are stripped and the
   * request is retried; the agenda is cached as CZ only once that retry
   * succeeds. A CZ-only error (agenda is SK) never touches the cache.
   */
  async query<T>(
    queryStr: string,
    variables?: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<T> {
    return this.request<T>(queryStr, variables, options, false);
  }

  private async request<T>(
    queryStr: string,
    variables: Record<string, unknown> | undefined,
    options: RequestOptions,
    isMutation: boolean,
  ): Promise<T> {
    const agendaGuid = options.agendaGuid ?? this.getAgendaGuid();
    if (!agendaGuid) {
      throw new Error(
        "Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID.",
      );
    }
    const effectiveQuery = this.applyLegislationFilter(queryStr, agendaGuid);
    return this.executeRequest<T>(effectiveQuery, queryStr, variables, agendaGuid, true, isMutation);
  }

  /**
   * Execute a GraphQL query without an AgendaId header (agenda selection).
   * Used for agenda-listing queries that must work before an agenda is
   * selected; the header is never sent, even when an agenda is active (#25).
   */
  async queryWithoutAgenda<T>(
    queryStr: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    return this.executeRequest<T>(queryStr, queryStr, variables, undefined, false);
  }

  /**
   * Adapt the query to the known legislation of the given agenda:
   * CZ → refuse SK-only root queries (e.g. vatPurposes) and strip SK-only
   * (type, field) pairs; SK → refuse CZ-only root queries and strip nested
   * CZ-only fields. Unknown (first call) → full query (try SK first).
   */
  private applyLegislationFilter(queryStr: string, agendaGuid: string): string {
    const leg = getLegislation(agendaGuid);
    if (leg === "CZ") {
      const rootMessage = skOnlyRootMessage(queryStr);
      if (rootMessage) throw new Error(rootMessage);
      return stripSkFields(queryStr);
    }
    if (leg === "SK") {
      const rootMessage = czOnlyRootMessage(queryStr);
      if (rootMessage) throw new Error(rootMessage);
      return stripCzFields(queryStr);
    }
    return queryStr;
  }

  /**
   * Send a request; on failure retry at most once per kind:
   * - 401 → refresh the token and resend the same document,
   * - SK-only legislation error (queries only) → readable error for an SK-only root query,
   *   otherwise resend without SK-only (type, field) pairs (agenda is CZ); if
   *   the API still rejects an SK field (generated map out of date), resend
   *   once more without every SK-only field name,
   * - CZ-only legislation error (queries only) → readable error for a CZ-only root query,
   *   otherwise resend without nested CZ-only fields (agenda is SK).
   * A retry goes through the same handling as the first attempt, so e.g.
   * 401 → token refresh → SK-only error still triggers CZ detection. Every
   * error leaving this method has passed through formatError() (or is a
   * readable Czech legislation message). The AgendaId header and the
   * legislation cache entry are always those of `agendaGuid`.
   *
   * Only rejections are retried (401, legislation validation error): Money S3
   * certainly did not process the request. A timeout, network error or 5xx is
   * never retried; for a mutation it becomes a MutationOutcomeUnknownError.
   * A mutation is retried only after 401 — never after a legislation error
   * (#26), which becomes a readable Czech error instead.
   */
  private async executeRequest<T>(
    queryStr: string,
    originalQueryStr: string,
    variables: Record<string, unknown> | undefined,
    agendaGuid: string | undefined,
    legislationAware: boolean,
    isMutation = false,
  ): Promise<T> {
    const legislationAgenda = legislationAware ? agendaGuid : undefined;
    let document = queryStr;
    let forceRefresh = false;
    let authRetried = false;
    let legislationRetried = false;
    let skByNameRetried = false;
    let detectedCz = false;
    let incomplete = false;

    for (;;) {
      try {
        // A stripped document may no longer declare some variables (#30).
        const sentVariables = document === originalQueryStr ? variables : pruneVariables(originalQueryStr, document, variables);
        const result = await this.send<T>(document, sentVariables, agendaGuid, forceRefresh);
        // Cache CZ only after the request without SK fields succeeded.
        if (detectedCz && legislationAgenda) {
          setLegislation(legislationAgenda, "CZ");
          console.error(
            `Agenda ${legislationAgenda} detekována jako CZ legislativa, další dotazy půjdou bez SK polí`,
          );
        }
        if (incomplete) addToolWarning(INCOMPLETE_DATA_WARNING);
        return result;
      } catch (error: unknown) {
        forceRefresh = false;
        if (!authRetried && this.isAuthError(error)) {
          authRetried = true;
          forceRefresh = true;
          continue;
        }

        const kind = legislationAgenda ? classifyLegislationError(error) : null;

        // A write is never resent because of a legislation error (#26): if Money
        // raised it during execution (field middleware) rather than validation,
        // the write may already be applied. Only the known filter is applied
        // up front (request() → applyLegislationFilter).
        if (kind !== null && isMutation) {
          throw new Error(mutationLegislationMessage(kind, this.formatError(error).message), { cause: error });
        }

        if (kind === "SK_ONLY") {
          // An SK-only root query cannot be fixed by stripping. The agenda is
          // not cached as CZ here (CZ is cached only after a successful retry).
          const rootMessage = skOnlyRootMessage(originalQueryStr);
          if (rootMessage) throw new Error(rootMessage, { cause: error });
          if (!legislationRetried) {
            legislationRetried = true;
            // May throw a readable error if only SK-only data was requested.
            const czDocument = this.stripOrFail(() => stripSkFields(originalQueryStr), error);
            if (normalizeQuery(czDocument) !== normalizeQuery(document)) {
              console.error(
                `Agenda ${legislationAgenda}: Money odmítlo SK pole, opakuji dotaz bez nich (CZ legislativa)`,
              );
              document = czDocument;
              detectedCz = true;
              continue;
            }
          }
          if (!skByNameRetried) {
            skByNameRetried = true;
            const byName = this.stripOrFail(() => stripSkFieldsByName(originalQueryStr), error);
            if (normalizeQuery(byName) !== normalizeQuery(document)) {
              console.error(
                `Agenda ${legislationAgenda}: Money odmítlo pole, které mapa SK polí (sk-fields.generated.ts) považuje za platné na CZ; ` +
                  "opakuji dotaz bez všech polí se SK názvem — přegenerujte mapu ze schématu",
              );
              document = byName;
              detectedCz = true;
              incomplete = true;
              continue;
            }
          }
        }

        if (kind === "CZ_ONLY") {
          const rootMessage = czOnlyRootMessage(originalQueryStr);
          if (rootMessage) throw new Error(rootMessage, { cause: error });
          if (!legislationRetried) {
            legislationRetried = true;
            const skDocument = this.stripOrFail(() => stripCzFields(document), error);
            if (normalizeQuery(skDocument) !== normalizeQuery(document)) {
              document = skDocument;
              continue;
            }
          }
          throw new Error(CZ_ONLY_GENERIC_MESSAGE, { cause: error });
        }

        // A read whose only errors are records Money could not serialize (#78):
        // return the rest of the page instead of failing the whole call.
        if (!isMutation) {
          const partial = partialCollection<T>(error);
          if (partial !== undefined) return partial;
        }

        throw this.classifyError(error, isMutation);
      }
    }
  }

  /**
   * Run a strip after a legislation error. A strip that would leave the
   * operation empty throws a readable Czech message; it leaves the client like
   * every other error (#30): with the formatError() text of the Money error as
   * detail and the original error as `cause`.
   */
  private stripOrFail(strip: () => string, error: unknown): string {
    try {
      return strip();
    } catch (stripError: unknown) {
      const reason = stripError instanceof Error ? stripError.message : String(stripError);
      // The Money error is the cause the caller reports (#30); the strip error only gives the reason text.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`${reason} Detail: ${this.formatError(error).message}`, { cause: error });
    }
  }

  /**
   * A mutation whose request may have reached Money S3 (timeout, network error,
   * 5xx) has an unknown outcome: it may or may not be queued. It must never be
   * resent automatically — that could create a duplicate record.
   */
  private classifyError(error: unknown, isMutation: boolean): Error {
    if (isMutation && isOutcomeUnknown(error)) {
      const reason = error instanceof Error ? error.message : String(error);
      return new MutationOutcomeUnknownError(
        `Výsledek zápisu je neznámý — požadavek selhal na cestě (${reason}) a Money jej mohlo, ` +
          "ale nemuselo zařadit do fronty importu. Zápis NEOPAKUJ naslepo: nejdřív ověř stav " +
          "příslušným list_/get_ nástrojem (guid importu se po selhání přenosu nevrátil, check_import_status tu proto obvykle nepomůže).",
      );
    }
    return this.formatError(error);
  }

  /**
   * One HTTP request with headers built for exactly this call. Never use the
   * shared GraphQLClient.setHeaders() — that state would be visible to every
   * concurrent request of this client.
   */
  private async send<T>(
    queryStr: string,
    variables: Record<string, unknown> | undefined,
    agendaGuid: string | undefined,
    forceRefresh = false,
  ): Promise<T> {
    const token = await this.auth.getToken(forceRefresh);
    const requestHeaders: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (agendaGuid) {
      requestHeaders.AgendaId = agendaGuid;
    }
    return this.graphqlClient.request<T>({
      document: queryStr,
      variables,
      requestHeaders,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  /**
   * Execute a GraphQL mutation. Unlike a failed query, a mutation that may have
   * reached the server (timeout, network error, 5xx) is reported as
   * MutationOutcomeUnknownError and never resent. The only retry is after a
   * 401 (token refresh): Money S3 certainly did not process the request. A
   * legislation error is never retried for a mutation (#26) — Money might have
   * raised it during execution, after the write was applied.
   */
  async mutate<T>(
    mutationStr: string,
    variables?: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<T> {
    return this.request<T>(mutationStr, variables, options, true);
  }

  private isAuthError(error: unknown): boolean {
    if (error && typeof error === "object" && "response" in error) {
      const resp = (error as { response: { status?: number } }).response;
      return resp?.status === 401;
    }
    return false;
  }

  private getEndpoint(): string {
    if (this.config.isLocal) return "http://localhost:85/graphql/";
    return `https://${this.config.domain}.api.moneys3.eu/graphql/`;
  }

  /**
   * Poll importStatus using configured timeouts from env.
   */
  async waitForImport(guid: string, options: RequestOptions = {}): Promise<ImportResult> {
    return waitForImport(this, guid, {
      timeoutMs: this.config.importPollTimeoutMs,
      intervalMs: this.config.importPollIntervalMs,
      agendaGuid: options.agendaGuid,
    });
  }

  /**
   * Format a GraphQL or network error into a human-readable Error.
   * Public so tool handlers can use it in their catch blocks.
   */
  formatError(error: unknown): Error {
    if (error && typeof error === "object" && "response" in error) {
      const resp = error as {
        response: { errors?: Array<{ message: string }> };
        message: string;
      };
      const messages = resp.response.errors
        ?.map((e) => e.message)
        .join("; ");
      // Keep the original error as `cause`: the import poller needs its HTTP
      // status / GraphQL error codes to tell permanent from transient failures (#26).
      return new Error(`GraphQL chyba: ${messages ?? resp.message}`, { cause: error });
    }
    if (error instanceof Error) return new Error(`Chyba: ${error.message}`, { cause: error });
    return new Error("Neznámá chyba");
  }
}

/**
 * Records Money cannot serialize (#78, verified 2026-12-17 in the TEST agenda):
 * an account created by an import that ended with ERROR "[-37612] Není zadaný
 * druh účtu" has no `type`, and every read of `accountCharts { items { type } }`
 * returns `"Unexpected Execution Error"` at `["accountCharts","items",0,"type"]`
 * with that item `null` — the whole page failed for one record. When every
 * error of a read points into `<root>.items[N]` and `data` is there, the page
 * is returned without those items and a warning names them. Anything else
 * (no data, an error outside an item) is not touched.
 */
function partialCollection<T>(error: unknown): T | undefined {
  const response = (error as { response?: { data?: unknown; errors?: Array<{ message?: string; path?: unknown[] }> } })?.response;
  const data = response?.data;
  const errors = response?.errors;
  if (data === null || typeof data !== "object" || !Array.isArray(errors) || errors.length === 0) return undefined;
  const broken = new Map<string, Set<number>>();
  const details = new Set<string>();
  for (const e of errors) {
    const path = e.path;
    if (!Array.isArray(path) || path.length < 3 || path[1] !== "items" || typeof path[0] !== "string" || typeof path[2] !== "number") return undefined;
    const root = (data as Record<string, { items?: unknown }>)[path[0]];
    if (!root || !Array.isArray(root.items) || root.items[path[2]] !== null) return undefined;
    if (!broken.has(path[0])) broken.set(path[0], new Set());
    broken.get(path[0])!.add(path[2]);
    details.add(`${path.slice(3).filter((p) => typeof p === "string").join(".") || "záznam"}: ${e.message ?? "chyba"}`);
  }
  const copy = { ...(data as Record<string, unknown>) };
  let dropped = 0;
  for (const [rootName, indexes] of broken) {
    const root = copy[rootName] as { items: unknown[] };
    copy[rootName] = { ...root, items: root.items.filter((item, i) => !(item === null && indexes.has(i))) };
    dropped += indexes.size;
  }
  addToolWarning(
    `Money nevrátilo ${dropped} záznam(ů) ze stránky — při čtení skončily chybou (${[...details].join("; ")}). ` +
      "Obvykle jde o neúplný záznam, který v Money vznikl importem skončeným chybou (např. účet bez druhu účtu). " +
      "Ostatní záznamy jsou vrácené; totalCount ten nečitelný záznam započítává. Záznam oprav nebo smaž přímo v Money.",
  );
  return copy as T;
}

