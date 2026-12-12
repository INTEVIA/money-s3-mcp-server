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
  CZ_ONLY_GENERIC_MESSAGE,
  type LegislationType,
} from "../helpers/legislation.js";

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

/** A mutation failed in transit; Money S3 may or may not have queued it. */
export class MutationOutcomeUnknownError extends Error {
  override name = "MutationOutcomeUnknownError";
}

/**
 * True when a failed request may still have been processed by the server:
 * no HTTP response at all (timeout, abort, network error) or a 5xx response.
 * A 4xx or a GraphQL error payload means the request was rejected.
 */
export function isOutcomeUnknown(error: unknown): boolean {
  if (error && typeof error === "object" && "response" in error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    return typeof status === "number" && status >= 500;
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
   * Get the currently active agenda GUID, or undefined if not set.
   */
  getAgendaGuid(): string | undefined {
    return this.activeAgendaGuid;
  }

  /**
   * Get the detected legislation type for the active agenda.
   */
  getLegislationType(): LegislationType | undefined {
    if (!this.activeAgendaGuid) return undefined;
    return getLegislation(this.activeAgendaGuid);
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
    const agendaGuid = options.agendaGuid ?? this.activeAgendaGuid;
    if (!agendaGuid) {
      throw new Error(
        "Agenda není nastavena. Použijte nástroj switch_agenda nebo nastavte MONEY_S3_AGENDA_GUID.",
      );
    }
    const effectiveQuery = this.applyLegislationFilter(queryStr, agendaGuid);
    return this.executeRequest<T>(effectiveQuery, queryStr, variables, agendaGuid, true, isMutation);
  }

  /**
   * Execute a GraphQL query without requiring AgendaId header (agenda selection).
   * Used for agenda-listing queries that must work before an agenda is selected.
   */
  async queryWithoutAgenda<T>(
    queryStr: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    return this.executeRequest<T>(queryStr, queryStr, variables, this.activeAgendaGuid, false);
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
   * - SK-only legislation error → readable error for an SK-only root query,
   *   otherwise resend without SK-only (type, field) pairs (agenda is CZ); if
   *   the API still rejects an SK field (generated map out of date), resend
   *   once more without every SK-only field name,
   * - CZ-only legislation error → readable error for a CZ-only root query,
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

    for (;;) {
      try {
        const result = await this.send<T>(document, variables, agendaGuid, forceRefresh);
        // Cache CZ only after the request without SK fields succeeded.
        if (detectedCz && legislationAgenda) {
          setLegislation(legislationAgenda, "CZ");
          console.error(
            `Agenda ${legislationAgenda} detekována jako CZ legislativa, další dotazy půjdou bez SK polí`,
          );
        }
        return result;
      } catch (error: unknown) {
        forceRefresh = false;
        if (!authRetried && this.isAuthError(error)) {
          authRetried = true;
          forceRefresh = true;
          continue;
        }

        const kind = legislationAgenda ? classifyLegislationError(error) : null;

        if (kind === "SK_ONLY") {
          // An SK-only root query cannot be fixed by stripping. The agenda is
          // not cached as CZ here (CZ is cached only after a successful retry).
          const rootMessage = skOnlyRootMessage(originalQueryStr);
          if (rootMessage) throw new Error(rootMessage);
          if (!legislationRetried) {
            legislationRetried = true;
            // May throw a readable error if only SK-only data was requested.
            const czDocument = stripSkFields(originalQueryStr);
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
            const byName = stripSkFieldsByName(originalQueryStr);
            if (normalizeQuery(byName) !== normalizeQuery(document)) {
              console.error(
                `Agenda ${legislationAgenda}: Money odmítlo pole, které mapa SK polí (sk-fields.generated.ts) považuje za platné na CZ; ` +
                  "opakuji dotaz bez všech polí se SK názvem — přegenerujte mapu ze schématu",
              );
              document = byName;
              detectedCz = true;
              continue;
            }
          }
        }

        if (kind === "CZ_ONLY") {
          const rootMessage = czOnlyRootMessage(originalQueryStr);
          if (rootMessage) throw new Error(rootMessage);
          if (!legislationRetried) {
            legislationRetried = true;
            const skDocument = stripCzFields(document);
            if (normalizeQuery(skDocument) !== normalizeQuery(document)) {
              document = skDocument;
              continue;
            }
          }
          throw new Error(CZ_ONLY_GENERIC_MESSAGE);
        }

        throw this.classifyError(error, isMutation);
      }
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
   * MutationOutcomeUnknownError and never resent. Retries happen only when
   * Money S3 certainly rejected the request (401, legislation validation error).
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
      return new Error(`GraphQL chyba: ${messages ?? resp.message}`);
    }
    if (error instanceof Error) return new Error(`Chyba: ${error.message}`);
    return new Error("Neznámá chyba");
  }
}
