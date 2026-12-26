# Money S3 MCP Server — Unified Implementation Specification

> Consolidated specification from three independent analyses (Opus, Sonnet, Haiku). This document describes the architecture and patterns for an MCP server that connects AI agents to the Money S3 accounting system via its official GraphQL API.
>
> **Precedence:** where this document disagrees with the GraphQL schema, the schema **`docs/schema.graphql`** (production Money S3 SDL introspected 2026-12-12, newer than 26.900; refreshed with `npm run introspect`) and the contract check (`npm run check:contract`) win. Field names, filter shapes and input types in the examples below are illustrative; always verify them against the schema before use. The current tool count and catalogue live in `README.md` — this document intentionally does not track them. Implementation rules for contributors (guards, registration, tests) are in `CLAUDE.md`.
>
> Sections 1–21 describe the server as implemented on `main`. The comparison of the three source analyses directly below is kept as background only.

---

## Comparative Summary of Source Analyses

| Aspect | Opus | Sonnet | Haiku |
|--------|------|--------|-------|
| **Depth** | Most comprehensive — broad tool catalogue, RefInput patterns, DefinitionXMLTransfer defaults, scalar types | Good spec — clear tool definitions, GraphQL fragments, codegen | Tutorial-level — 4 basic tools, working code skeleton |
| **Auth** | OAuth 2.0 (Client Credentials + ROPC flows), AgendaId header | Bearer token only (no OAuth details) | Bearer API key only |
| **Async Mutations** | Detailed ImportPromise + polling pattern | Well-explained ImportPromise polling | Missing entirely |
| **Pagination** | Correct: offset-based (skip/take) with CollectionSegment | Correct: skip/take + CollectionSegment | Incorrect: uses edges/node (Relay cursor pattern) |
| **Filter Details** | String = eq/neq only, full operator reference | Good abstraction of simple params → complex where | Basic filter building |
| **SDK API** | Modern `McpServer` from `mcp.js` | Older `Server` class | Older `Server` class |
| **Validation** | Zod schemas | JSON Schema | None (loose TypeScript) |
| **Type Generation** | Manual types + Zod | graphql-codegen | Manual interfaces |
| **Deployment** | Claude Desktop config | stdio + SSE mention | Docker, PM2, systemd |
| **Unique Value** | DefinitionXMLTransfer table, RefInput reference, cancel states, year semantics, gotchas | GraphQL fragments for field selection, Czech tool descriptions, codegen pipeline | Caching, retry/backoff, rate limiting, security checklist, troubleshooting |

### Key Corrections (Haiku errors)

1. **Pagination model**: Money S3 uses `CollectionSegment` (`items`, `totalCount`, `pageInfo { hasNextPage, hasPreviousPage }`) with `skip`/`take` — NOT Relay-style `edges`/`node`/`cursor`.
2. **Mutations are asynchronous**: All write operations return `ImportPromise`, not direct results. Polling `importStatus` is mandatory.
3. **Auth is OAuth 2.0**: Not a simple API key — requires token endpoint, client credentials, and token refresh.
4. **Node.js requirement**: >=20, not >=16.

---

## 1. Project Overview

### What We're Building

An MCP (Model Context Protocol) server in TypeScript that exposes the Money S3 accounting system to AI agents (Claude Desktop, Claude Code, Cursor, etc.) via the standardized MCP protocol. The AI agent will be able to read and write data — invoices, cash documents, company directory, warehouse, payroll, and more.

### Key Properties of Money S3 API

| Property | Detail |
|----------|--------|
| Protocol | GraphQL (not REST) |
| Endpoint | `https://{domain}.api.moneys3.eu/graphql/` (remote) or `http://localhost:85/graphql/` (local) |
| Reads | Synchronous — queries return data immediately |
| Writes | **Asynchronous** — mutations return `ImportPromise` with GUID, result obtained via `importStatus` query |
| Authentication | OAuth 2.0 (Client Credentials or Resource Owner Password Credentials) |
| Agenda | Identified by GUID, passed in HTTP header `AgendaId` |
| Pagination | Offset-based (`skip`/`take`), NOT cursor-based |
| String filtering | Two filter types: most document fields are `eq`/`neq` only (`EqualNonEqualStringOperationFilterInput`); some codebook/article fields support `contains`, `startsWith` … (`StringOperationFilterInput`) — see section 7 |
| Write processing | Imports are processed only while the S3 Automatic task „S3Api – fronta XML importu“ runs — see section 8 |

---

## 2. Technology Stack

```
Runtime:           Node.js >= 20 (local dev, CI and Docker use 22 — .nvmrc, node:22-alpine)
Language:          TypeScript 5.x (strict mode, ES2022 / NodeNext, ESM)
MCP SDK:           @modelcontextprotocol/sdk ^1.32 — McpServer + registerTool() via helpers/tool.ts defineTool()
GraphQL client:    graphql-request (+ graphql for AST work: legislation stripping, definitionXMLTransfer injection)
Types:             hand-written interfaces in helpers/types.ts (no graphql-codegen)
Validation:        zod ^3.25 (config + MCP tool input schemas)
Build:             tsc → dist/ (src/assets copied to dist/assets)
Linting:           eslint 9 flat config (eslint.config.js) + typescript-eslint
Tests:             node:test (test/*.test.mjs) + contract check against docs/schema.graphql, fake Money S3 only
Transport:         stdio (default) + Streamable HTTP (MCP_TRANSPORT=http, per-session servers)
```

---

## 3. Project Structure

```
money-s3-mcp-server/
├── package.json, tsconfig.json, eslint.config.js, .nvmrc, .env.example
├── Dockerfile, docker-compose.yml, .dockerignore
├── .gitlab-ci.yml                   # typecheck, lint, test (+ check:build-twice), check:contract, audit, docker build
├── docs/
│   └── schema.graphql               # Money S3 GraphQL SDL from production (~13k lines, npm run introspect)
├── scripts/                         # check-contract, contract-lib, fake-money, introspect,
│                                    # generate-sk-fields, generate-write-inputs, check-definitions,
│                                    # check-audit (npm audit --omit=dev, #63), check-build-twice (#13)
├── test/                            # node:test suites (fake Money S3, no network)
└── src/
    ├── index.ts                     # Entry point — config, stdio / HTTP transport selection
    ├── server.ts                    # createMcpServer(client), createSessionServer() (per-session client)
    ├── http.ts                      # Streamable HTTP transport, bearer auth, session lifecycle
    ├── version.ts                   # Server name + version from package.json
    ├── config.ts                    # Env config validated with Zod
    ├── auth/oauth.ts                # OAuth 2.0 token management (obtain, cache, refresh)
    ├── graphql/
    │   ├── client.ts                # MoneyS3Client — auth + AgendaId headers per request, legislation, waitForImport()
    │   ├── selections.ts            # Shared selection sets (PAYMENT_DETAIL_FIELDS, #43)
    │   ├── queries/                 # Query strings by domain + lookups.ts / delete-lookups.ts / create-lookups.ts for the guards
    │   └── mutations/               # Mutation strings by domain
    ├── tools/                       # invoices, companies, documents, warehouse, orders, codebooks,
    │                                # accounting, employees, import-status, agenda
    ├── assets/                      # Static assets copied to dist/ (favicon)
    └── helpers/
        ├── tool.ts                  # defineTool() — registerTool + title + annotations + definitionShortcut
        ├── response.ts              # Tool responses + withErrorHandler()
        ├── mutation.ts              # executeMutationWithCheck() — mutation + import polling
        ├── import-poller.ts         # waitForImport() + pending-state hints
        ├── update-guard.ts          # executeGuardedUpdate() — read before every update
        ├── delete-guard.ts          # executeGuardedDelete() — read before every delete
        ├── document-number-check.ts # executeDocumentCreate() / executeKeyedCreate() — create_* refuses an existing key (#64, #68, #69)
        ├── unknown-keys.ts          # rejectUnknownKeys() — strict write schemas, get_* copies handled (#46, #50, #54, #61)
        ├── write-inputs.generated.ts # GENERATED from docs/schema.graphql — input types of create/update mutations
        ├── input-limits.ts          # boundedInputLengths() — length caps of every list / string input (#65)
        ├── cancellation.ts          # call abort signal — no write after a cancelled call (#47)
        ├── warnings.ts              # per-call warnings attached to the response (#30)
        ├── document-detail.ts       # get_* by key (fetchSingleRecord), items, other-years hint (#20, #56, #58, #59)
        ├── exchange-rate.ts         # exchangeRate / exchangeRateAmount inside currency (#55, #57)
        ├── definition-xml-transfer.ts # schema defaults, definitionShortcut, agenda definition check
        ├── document-fields.ts       # payment account / series / předkontace / členění DPH fields
        ├── money-errors.ts          # Czech hints for known import errors
        ├── partner.ts               # Order-document partner filter (IČO / part of name → company.id)
        ├── pagination.ts, filters.ts, types.ts
        ├── legislation.ts           # CZ/SK detection + type-aware field stripping
        └── sk-fields.generated.ts   # GENERATED from docs/schema.graphql — SK/CZ-only (type, field) map
```

---

## 4. Configuration

### Environment Variables (.env)

```env
# Required
MONEY_S3_DOMAIN=company-name              # Domain (without .api.moneys3.eu suffix)
MONEY_S3_CLIENT_ID=xxxxxxxx               # Client ID from API Keys in Money S3
MONEY_S3_CLIENT_SECRET=xxxxxxxx           # Client Secret
MONEY_S3_APP_ID=xxxxxxxx                  # App ID (obtain at money.cz, used in token URL)

# Optional — agenda (if not set, use switch_agenda tool to select)
MONEY_S3_AGENDA_GUID=                     # Default agenda GUID (for single-agenda setups)
MONEY_S3_LEGISLATION=                     # CZ or SK (auto-detected if not set)

# Optional — for Resource Owner Password Credentials flow
MONEY_S3_USERNAME=                         # Username (no spaces!)
MONEY_S3_PASSWORD=                         # User password

# Optional
MONEY_S3_LOCAL=false                       # true = local access (localhost:85)

# Optional — pagination
MAX_PAGE_SIZE=50                           # Max records per page (default 50, increase for powerful models)
MCP_MAX_OUTPUT_CHARS=100000                # Max characters of one tool output (default 100000, min 1000); longer output is truncated with a notice

# Optional — employee personal data (birth number, date and place of birth), GDPR (#22)
MCP_PERSONAL_DATA=omit                     # omit (default, not read at all) | mask (85****/1234, year of birth only) | show

# Optional — import polling
IMPORT_POLL_TIMEOUT_MS=30000               # Max wait time for import (default 30s)
IMPORT_POLL_INTERVAL_MS=1000               # Poll interval (default 1s)

# Optional — transport (Docker / HTTP)
MCP_TRANSPORT=stdio                        # "stdio" (default) or "http" (Docker)
MCP_PORT=3000                              # HTTP port when MCP_TRANSPORT=http
MCP_HOST=127.0.0.1                         # Bind address (default 127.0.0.1; Docker image uses 0.0.0.0)
MCP_AUTH_TOKEN=                            # Bearer token for HTTP auth — required when MCP_HOST is not loopback
MCP_SESSION_TTL_MINUTES=30                 # Idle HTTP sessions are closed after this many minutes
MCP_MAX_SESSIONS=100                       # Max concurrent HTTP sessions (503 above the limit)
# MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES=120 # Idle cap even with an open SSE stream (default 4x TTL, must be >= TTL; empty = default)
```

All variables of `.env.example` are also passed by `docker-compose.yml` (checked by
`test/env-parity.test.mjs`). HTTP request timeouts are fixed in `src/http.ts`, not env:
`requestTimeout` 30 s (whole request) and `headersTimeout` 15 s (headers; must be
<= `requestTimeout`); a long-lived GET SSE stream is not limited by them.

### config.ts — Zod Validation

```typescript
import { z } from "zod";

const configSchema = z.object({
  domain: z.string().min(1, "MONEY_S3_DOMAIN je povinný"),
  clientId: z.string().min(1, "MONEY_S3_CLIENT_ID je povinný"),
  clientSecret: z.string().min(1, "MONEY_S3_CLIENT_SECRET je povinný"),
  agendaGuid: z.string().uuid("MONEY_S3_AGENDA_GUID musí být platné UUID").optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  isLocal: z.boolean().default(false),
  appId: z.string().min(1, "MONEY_S3_APP_ID je povinný"),
  importPollTimeoutMs: z.number().int().positive().default(30000),
  importPollIntervalMs: z.number().int().positive().default(1000),
  transport: z.enum(["stdio", "http"]).default("stdio"),
  port: z.number().int().positive().default(3000),
  host: z.string().min(1).default("127.0.0.1"),
  authToken: z.string().optional(),
  sessionTtlMinutes: z.number().int().positive().default(30),
  maxSessions: z.number().int().positive().default(100),
  /** Idle cap with an open SSE stream; undefined = 4× sessionTtlMinutes (#32). */
  sessionMaxIdleWithStreamMinutes: z.number().int().positive().optional(),
  legislation: z.enum(["CZ", "SK"]).optional(),
  maxPageSize: z.number().int().min(10).max(200).default(50),
  maxOutputChars: z.number().int().min(1000, "MCP_MAX_OUTPUT_CHARS musí být alespoň 1000").default(100000),
});

export type Config = z.infer<typeof configSchema>;

/**
 * Cross-field checks of the raw input (#38). They run next to the schema (not as
 * a `superRefine`, which zod skips while any field is invalid), so they are
 * reported in one error together with the other configuration errors.
 * startHttpTransport() keeps the same check as a safety net.
 */
function crossFieldIssues(input: Record<string, unknown>): z.ZodIssue[] {
  const ttl = input.sessionTtlMinutes;
  const cap = input.sessionMaxIdleWithStreamMinutes;
  if (typeof ttl === "number" && typeof cap === "number" && cap < ttl) {
    return [
      {
        code: z.ZodIssueCode.custom,
        path: ["sessionMaxIdleWithStreamMinutes"],
        message:
          `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES (${cap}) nesmí být ` +
          `kratší než MCP_SESSION_TTL_MINUTES (${ttl}).`,
      },
    ];
  }
  return [];
}

export function loadConfig(): Config {
  const input: Record<string, unknown> = {
    domain: process.env.MONEY_S3_DOMAIN,
    clientId: process.env.MONEY_S3_CLIENT_ID,
    clientSecret: process.env.MONEY_S3_CLIENT_SECRET,
    agendaGuid: process.env.MONEY_S3_AGENDA_GUID || undefined,
    username: process.env.MONEY_S3_USERNAME || undefined,
    password: process.env.MONEY_S3_PASSWORD || undefined,
    isLocal: process.env.MONEY_S3_LOCAL === "true",
    appId: process.env.MONEY_S3_APP_ID,
    importPollTimeoutMs: parseInt(process.env.IMPORT_POLL_TIMEOUT_MS || "30000", 10),
    importPollIntervalMs: parseInt(process.env.IMPORT_POLL_INTERVAL_MS || "1000", 10),
    transport: process.env.MCP_TRANSPORT || "stdio",
    port: parseInt(process.env.MCP_PORT || "3000", 10),
    host: process.env.MCP_HOST || undefined,
    authToken: process.env.MCP_AUTH_TOKEN || undefined,
    sessionTtlMinutes: parseInt(process.env.MCP_SESSION_TTL_MINUTES || "30", 10),
    maxSessions: parseInt(process.env.MCP_MAX_SESSIONS || "100", 10),
    // An empty value (docker-compose passes `${VAR:-}`) means "not set" = 4× TTL (#38).
    sessionMaxIdleWithStreamMinutes: process.env.MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES?.trim()
      ? parseInt(process.env.MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES, 10)
      : undefined,
    legislation: process.env.MONEY_S3_LEGISLATION || undefined,
    maxPageSize: parseInt(process.env.MAX_PAGE_SIZE || "50", 10),
    maxOutputChars: parseInt(process.env.MCP_MAX_OUTPUT_CHARS || "100000", 10),
  };
  const result = configSchema.safeParse(input);
  const issues = [...(result.success ? [] : result.error.issues), ...crossFieldIssues(input)];
  if (issues.length > 0) {
    throw new z.ZodError(issues);
  }
  if (!result.success) {
    throw result.error;
  }
  return result.data;
}
```

---

## 5. Authentication (OAuth 2.0)

### Token Endpoints

- **Remote**: `https://{domain}.api.moneys3.eu/connect/token?AppId={APP_ID}`
- **Local**: `http://localhost:85/connect/token?AppId={APP_ID}`

AppId is always required in the token URL (both remote and local).

### Client Credentials Flow

Requires a Money S3 user to be **assigned to the ClientId/Secret** in the API key settings. If no user is assigned, this flow will NOT work — use ROPC instead.

```
POST /connect/token?AppId={APP_ID}
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&client_id={CLIENT_ID}
&client_secret={CLIENT_SECRET}
```

### Resource Owner Password Credentials Flow

Requires the user field in the API key settings to be **left empty**. The user credentials are provided at authentication time.

```
POST /connect/token?AppId={APP_ID}
Content-Type: application/x-www-form-urlencoded

grant_type=password
&client_id={CLIENT_ID}
&client_secret={CLIENT_SECRET}
&username={USERNAME}
&password={PASSWORD}
```

### Implementation Requirements (auth/oauth.ts)

- Obtain access token on first call
- Cache token in memory
- Auto-refresh before expiration (or on 401 response, max 1 retry)
- Return clear error on auth failure
- **Username must NOT contain spaces** — validate in config

### Required HTTP Headers for Every GraphQL Request

```
Authorization: Bearer {access_token}
Content-Type: application/json
AgendaId: {AGENDA_GUID}
```

The `AgendaId` header is **mandatory** for all communication with a specific agenda. Only `list_agendas` runs without it.

### Active Agenda — per MCP Session

- `MONEY_S3_AGENDA_GUID` is optional; without it the agent calls `switch_agenda(agendaGuid)` before other data tools. `get_current_agenda` returns the active agenda.
- The active agenda lives in the `MoneyS3Client` and is **per MCP session, never global**. In HTTP mode `createSessionServer()` (`src/server.ts`) creates a new `MoneyS3Client` for every session; only the OAuth token cache (`OAuthManager`, domain-scoped) and the per-agenda legislation cache are shared. `switch_agenda` in one session never changes another session's agenda.
- Headers are built per request; a tool call resolves the agenda once and pins it for every step (guard lookups, the mutation and import polling), so a concurrent `switch_agenda` cannot split one call across two agendas.

---

## 6. GraphQL Client (graphql/client.ts)

```typescript
class MoneyS3Client {
  constructor(config: Config, auth: OAuthManager) {}

  async query<T>(query: string, variables?: Record<string, any>): Promise<T>
  async mutate<T>(mutation: string, variables?: Record<string, any>): Promise<T>

  private getEndpoint(): string {
    if (this.config.isLocal) return "http://localhost:85/graphql/";
    return `https://${this.config.domain}.api.moneys3.eu/graphql/`;
  }
}
```

The client:
- Attaches `Authorization` and `AgendaId` headers per request (no shared header state)
- Parses GraphQL errors and returns human-readable Czech messages
- Applies a 30 s request timeout
- Retries a request at most once per kind: 401 (after token refresh) and a legislation error (after stripping fields)
- **Never resends a mutation whose outcome is unknown** — a timeout, network error or HTTP 5xx throws `MutationOutcomeUnknownError` („Výsledek zápisu je neznámý…“) with advice to check the state via `list_*` / `get_*`
- **Auto-detects CZ/SK legislation** per agenda and strips fields of the other legislation from queries (see section below)

### CZ/SK Legislation Detection (helpers/legislation.ts)

Money S3 supports Czech (CZ) and Slovak (SK) legislation. Fields marked `@legislationDirective(legislationType: SK|CZ)` in the schema fail on an agenda of the other legislation: `"Member is available only for 'Sk' legislation"` (resp. `'Cz'`).

Restrictions are per **(parent type, field)**: the same name may be SK-only on one type and valid on CZ elsewhere (e.g. `IReceivedInvoice.isSimplifiedTaxReceipt` is SK-only, `ICashVoucher.isSimplifiedTaxReceipt` is not). The list is generated from the schema into `src/helpers/sk-fields.generated.ts` (`scripts/generate-sk-fields.mjs`). Root queries: `vatPurposes` is SK-only, `employmentCode` is CZ-only.

**Detection flow:**
1. First query to an agenda includes all fields (assumes SK)
2. SK-only error → SK-only root query returns a Czech message; otherwise SK-only (type, field) pairs are stripped and the request retried; agenda cached as CZ only after the retry succeeds. If the API still rejects an SK field (generated map out of date), one more retry drops every SK field name
3. Subsequent queries use cached legislation (no trial-and-error); known CZ agenda → `list_vat_purposes` refused without a request, known SK agenda → `list_employment_codes` refused without a request
4. A CZ-only error never changes the cache
5. Mutations are not retried for legislation; tools never send SK-only input fields (the contract check flags them)
6. Optional `MONEY_S3_LEGISLATION=CZ|SK` env var forces legislation globally

Stripping by name alone is wrong: it removed fields valid on the given type on CZ agendas (e.g. `ICashVoucher.isSimplifiedTaxReceipt`, `vatIdentificationNumberSk` on internal documents and receivables/liabilities). `npm test` and `npm run check:contract` verify that the generated map matches the schema and that no CZ field disappears on a CZ agenda.

**Implementation:**
- `helpers/legislation.ts` — cache, detection, type-aware AST stripping (`stripSkFields()`, `stripCzFields()`), root-query messages
- `MoneyS3Client.executeRequest()` / `applyLegislationFilter()` — retries and pre-stripping

---

## 7. Pagination & Filtering

### Pagination Model: CollectionSegment (offset-based)

All collection queries use offset-based pagination with `skip`/`take`:

```graphql
query {
  issuedInvoices(skip: 0, take: 20) {
    totalCount           # Total record count
    pageInfo {
      hasNextPage        # Boolean
      hasPreviousPage    # Boolean
    }
    items {              # Array of results
      id
      documentNumber
    }
  }
}
```

- `skip` — number of records to skip (offset)
- `take` — number of records to return (limit)
- **MCP tools should expose**: `page` (default 1) and `pageSize` (default 20, max configurable via MAX_PAGE_SIZE env (default 50))
- **Internally convert**: `skip = (page - 1) * pageSize`, `take = pageSize`
- Always return `totalCount` in responses for context

### Ordering

All collections support ordering via `order` parameter:

```graphql
query {
  issuedInvoices(order: [{ dateOfIssue: DESC }]) {
    items { ... }
  }
}
```

Directions: `ASC`, `DESC`

### Filtering

Filtering via `where` parameter with rich operator logic:

#### Numeric Operators (IntOperationFilterInput, DecimalOperationFilterInput)
- `eq`, `neq` — equals / not equals
- `gt`, `gte` — greater than / greater than or equal
- `lt`, `lte` — less than / less than or equal
- `in`, `nin` — in list / not in list

#### Date Operators (DateOperationFilterInput)
- Same as numeric: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `nin`
- Format: ISO 8601 string (e.g., `"2025-01-15"`)

#### String Operators — TWO TYPES EXIST

**`StringOperationFilterInput`** (full): `eq`, `neq`, `contains`, `ncontains`, `startsWith`, `nstartsWith`, `endsWith`, `nendsWith`, `in`, `nin`
- Used by: article `description`/`shortcut` (`list_articles`), some codebook fields
- In tools: use `containsFilter()` helper

**`EqualNonEqualStringOperationFilterInput`** (restricted): `eq`, `neq` only
- Used by: most document-level fields (`documentNumber`, `variableSymbol`, `description`), address `name` fields (e.g. `partnerAddress.businessAddress.name` on documents), warehouse stock fields
- In tools: use `eqFilter()` helper

**Always check `docs/schema.graphql`** for which filter type each field uses before choosing the helper.

#### Boolean Operators
- `eq`, `neq`

#### Logical Combinations
- Every filter input supports `and: [...]` and `or: [...]`

### Filter Helper Pattern

MCP tools should expose simple named parameters and internally translate them to GraphQL `where` structures.

> **Warning — the partner filter shape differs per document type.** Each document type has its own
> `*PartnerAddressFilterInput` and they are *not* interchangeable. Verify the exact type in
> `docs/schema.graphql` (and with `npm run check:contract`) before adding a partner filter.
> State as of `docs/schema.graphql` (production schema introspected 2026-12-12, newer than 26.900; re-checked against it):
>
> | Filter type (document) | `identificationNumber` (IČO) | Name field | Other |
> |---|---|---|---|
> | `IssuedInvoicePartnerAddressFilterInput` (issued invoices) | yes | `businessAddress.name` | `company.id` |
> | `ReceivedInvoicePartnerAddressFilterInput` (received invoices) | yes | `businessAddress.name` | `company.id` |
> | `ReceivableLiabilityPartnerAddressFilterInput` (receivables, liabilities) | yes | `address.name` | `company.id` |
> | `InStoreDocumentPartnerAddressFilterInput` (slips, sale slips, transfer/production/delivery notes) | yes | `businessAddress.name` | `company.id` |
> | `OrderDocumentPartnerAddressFilterInput` (orders, offers, inquiries, services, repairs) | **no** | `businessAddress.name` | `company.id` |
> | `CashVoucherPartnerAddressFilterInputType` (cash vouchers) | **no** | `address.name` | `company.id` |
> | `BankStatementPartnerAddressFilterInputType` (bank statements) | **no** | `address.name` | `company.id` |
> | `InternalDocumentPartnerAddressFilterInput` (internal documents) | **no** | `address.name` | `company.id` |
>
> The `partnerIco` example below is valid **only** for the types marked "yes". For the others, filter by
> partner name or resolve the company first (e.g. via `companies(where: { identificationNumber })`) and
> filter by `company.id`. Never copy `partnerAddress.identificationNumber` into a `where` without checking.
> Name fields are `IAddressFilterInput.name` = `EqualNonEqualStringOperationFilterInput` (exact `eq`/`neq`).

**Partner filters implemented in the list tools:**

| Tools | Parameter | Filter sent |
|---|---|---|
| `list_issued_invoices`, `list_received_invoices` | `partnerIco` | `partnerAddress.identificationNumber.eq` (`partnerIcoFilter()` in `helpers/filters.ts`) |
| `list_received_slips`, `list_issued_slips`, `list_sale_slips`, `list_transfer_notes`, `list_received_delivery_notes`, `list_issued_delivery_notes`, `list_production_notes` | `partnerIco` | `partnerAddress.identificationNumber.eq` (`buildInStoreDocumentWhere()` in `tools/warehouse.ts`) |
| `list_received_orders`, `list_issued_orders`, `list_received_offers`, `list_issued_offers`, `list_received_inquiries`, `list_issued_inquiries`, `list_services`, `list_repairs` | `partnerIco` | Lookup `companies(where: { identificationNumber: { eq } })` in the same agenda → `partnerAddress.company.id.eq`; several companies with one IČO are combined with `or` (`IdOperationFilterInput` has no `in`), at most `MAX_COMPANIES_PER_ICO` (50), otherwise an error. Unknown IČO → empty list + Czech `message`, no document query. Spaces in the IČO are ignored; a numeric IČO shorter than 8 digits that finds nothing is retried padded with leading zeros (noted in `message`, #33); a blank value is an error. Documents with a partner typed in by hand (no link to the directory) are not found. |
| the same eight order-document lists | `partnerName` | **Part of the name**, case- and diacritics-insensitive (#33). The schema has no `contains` on the name of documents or companies, so the server scans the address book (pages of 500, at most 20 000 companies, else an error) and filters by the matching `partnerAddress.company.id` (`or`, at most 20 companies, else an error with examples); used companies are returned as `partnerCompanies`. Names are compared without dots/commas and with unified spacing (`s.r.o.` = `s. r. o.`); a needle empty after that is refused like a blank one. The scan is cached for 60 s per client (session) and agenda, so paging documents does not rescan; company writes in the session clear it. No match → empty list + Czech hint. With `partnerIco` the name is matched only among the IČO companies and the 20-company limit applies to that intersection. Partners typed only on the document are not found. |

Implementation: `registerOrderDocumentList()` in `tools/orders.ts` + `helpers/partner.ts`; the handler reads the active agenda once and passes it to both the company lookup and the document query (company IDs are agenda-specific).


```typescript
// MCP tool params → GraphQL where
// Valid for IIssuedInvoiceFilterInput / IReceivedInvoiceFilterInput only — see the table above.
function buildInvoiceFilter(params: {
  dateFrom?: string;
  dateTo?: string;
  documentNumber?: string;
  variableSymbol?: string;
  partnerIco?: string;
  year?: number;
}): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (params.dateFrom || params.dateTo) {
    const dateOfIssue: { gte?: string; lte?: string } = {};
    if (params.dateFrom) dateOfIssue.gte = params.dateFrom;
    if (params.dateTo) dateOfIssue.lte = params.dateTo;
    where.dateOfIssue = dateOfIssue;
  }
  if (params.documentNumber) {
    where.documentNumber = { eq: params.documentNumber };
  }
  if (params.variableSymbol) {
    where.variableSymbol = { eq: params.variableSymbol };
  }
  if (params.partnerIco) {
    where.partnerAddress = {
      identificationNumber: { eq: params.partnerIco }
    };
  }
  if (params.year) {
    where.year = { eq: params.year };
  }
  return where;
}
```

---

## 8. Asynchronous Mutations (ImportPromise)

**This is the most critical API-specific pattern.**

### How Writes Work in Money S3

1. Call a mutation (e.g., `createIssuedInvoice`) → returns `ImportPromise`:
   ```graphql
   type ImportPromise {
     guid: UUID!        # GUID for subsequent status polling
     isSuccess: Boolean! # Whether request was accepted into the queue
   }
   ```
2. Data enters the Money S3 import queue
3. Poll status via query:
   ```graphql
   query {
     importStatus(importGuid: "...") {
       guid
       state      # UNPROCESSED | IN_PROCESS | OK | WARNING | ERROR
       stateInfo  # Detail message
     }
   }
   ```

### Prerequisite: S3 Automatic Task

The API only **enqueues** imports. They are processed by the S3 Automatic task **„S3Api – fronta XML importu“** (Money S3: Nástroje → S3 Automatic → Přidat úlohu; one task serves all agendas). Without it every import stays `UNPROCESSED` forever. README („Předpoklady v Money S3“) lists it as a prerequisite for writes.

### Import Poller (helpers/import-poller.ts)

`waitForImport()` (called via `client.waitForImport()`, which applies `IMPORT_POLL_TIMEOUT_MS` / `IMPORT_POLL_INTERVAL_MS`) polls `importStatus` until a final state or the overall deadline:

- `OK` / `WARNING` → success (`WARNING` carries `stateInfo`), `ERROR` → failure with `stateInfo` (plus a Czech hint for known error codes, `helpers/money-errors.ts`)
- **Never throws and never loses the GUID.** `importStatus` is nullable (unknown / not-yet-registered GUID); failed status queries and `null` are retried until the deadline.
- Deadline reached with a known pending state → `state: "TIMEOUT"`, `lastState` (`UNPROCESSED` / `IN_PROCESS`) and a Czech `stateInfo` from `pendingStateHint()`:
  - `UNPROCESSED` — nobody is processing the queue; names the S3 Automatic task, says the write will be applied once the task runs, and says **not to re-send the write**; carries the GUID
  - `IN_PROCESS` — import is running, verify with `check_import_status`
- No state ever read → `state: "UNKNOWN"` with the GUID and the same „NEPOSÍLEJ zápis znovu“ warning.
- A timeout is never reported as „Import selhal“. `check_import_status` adds the same text as `hint` for non-final states.
- Hints and the success response carry the `agendaGuid` the write went to; `check_import_status` takes an optional `agendaGuid` (default: the session's active agenda) because an import GUID is only known in its own agenda (#25).

### Every Mutation Tool

Uses `executeMutationWithCheck()` (`helpers/mutation.ts`):

1. Refuse a cancelled call (#47) and a mutation whose fields copied from `get_*` were not verified by the update guard (`UNCHANGEABLE_UNVERIFIED_MESSAGE`, #54)
2. Call the mutation (agenda pinned) → get `{ guid, isSuccess }` — never resent when the outcome is unknown
3. If `isSuccess === false` → return error immediately
4. Poll via `client.waitForImport()` against the same agenda (wrapped so that a polling failure still returns the GUID)
5. Return the result with state info (`toolMutationResponse()`)

Before `executeMutationWithCheck()` runs, the arguments have passed the input checks of section 12 (unknown keys, length caps), and:

- `update_*` and `delete_*` tools go through the guards in sections 8a and 8b,
- `create_*` tools that carry an import matching key go through the read-before-create check (section 8c).

### DefinitionXMLTransfer Parameter

Every create/update mutation accepts an optional `definitionXMLTransfer` argument with a schema-defined default (deletes take none). The server mirrors the defaults in `MUTATION_DEFINITION_DEFAULTS` (`helpers/definition-xml-transfer.ts`; a test fails when it drifts from `docs/schema.graphql`):

| Entity | Default shortCut |
|--------|-----------------|
| CashVoucher | `_PD` |
| BankStatement | `_BD` |
| Liability, Receivable | `_PH+ZV` |
| InternalDocument | `_ID` |
| IssuedInvoice, ReceivedInvoice | `_FP+FV` |
| Company | `_ADR` |
| Article | `_KK` |
| WarehouseStock | `_ZAS` |
| InStoreDocument (slips) | `_S` |
| OrderDocument (orders, offers) | `_O+P+N` |
| Wage | `_MZDY` |
| JobOrder | `_ZAK` |
| Centre | `_STR` |
| Operation | `_CIN` |
| VatClassification | `_CLNDPH` |
| AccountChart, AccountMovement | `_UCOSN+POH` |
| AccountAssignment | `_PREDK` |
| VatAccounting | `_ZAUCDPH` |
| BankAccountCashBox | `_BU+POKL` |
| Parameter | `_PAR` |
| StockTakingDocument | `_INVD` |
| NumericalSerie | — (read-only) |

**`definitionShortcut` parameter.** `defineTool()` (`helpers/tool.ts`) calls `withDefinitionShortcut()`, which adds an optional `definitionShortcut` to the `inputSchema` of every `create_*` / `update_*` tool whose camelCased name is a mutation in the map, and states the default in the tool description. The value is passed to `executeMutationWithCheck()`, which injects `definitionXMLTransfer: { shortCut }` into the mutation only when the parameter was given; without it the request is unchanged and Money uses the schema default. Year-scoped codebook updates (#11) and document updates (#67) always send `definitionXMLTransfer: { shortCut, year }` (the given shortcut, or the schema default) — see 8a; so do `create_*` of year-scoped codebooks given a `year` (#50, `withCreateYear()`).

`list_xml_transfer_definitions` lists the active agenda's definitions; `check_xml_transfer_definitions` and `npm run check:definitions` (read-only) report defaults that are missing (`MISSING`) or export-only (`EXPORT_ONLY`) in the agenda.

### 8a. Guarded Updates (helpers/update-guard.ts)

Money S3 update mutations find the record by a key, and the XML definition may **create a new record when the key misses**. Every `update_*` tool therefore runs `executeGuardedUpdate()`:

1. refuses blank strings / empty arrays anywhere in the arguments (`items: []` included) and an update that changes nothing besides the key,
2. reads the record first: no live match → refuse, more than one → refuse; other matching fields the update sends (IČO / code, document number, barcode / catalogue / PLU) must not point to another record; soft-deleted rows do not count,
3. year-scoped codebooks (centres, operations, job orders, account charts and movements, account assignments, VAT accounting, bank accounts / cash boxes): optional `year`, default = the agenda's current accounting year (latest from `list_years`); a shortcut that exists only in another year is refused,
4. documents (invoices, cash / bank / internal documents, liabilities, receivables, order, in-store and stock-taking documents, #67): the mutation is sent into the accounting year of the record found — `definitionXMLTransfer: { shortCut, year }` (the given `definitionShortcut`, else the schema default; a mutation without a default is refused before any read); a record without a valid year (missing, or outside 1990–2100) is refused,
5. fields copied from `get_*` that the update cannot write (`numericalSerie`, `vatRateSummary`, an item's `plu`, …; #54, #55, #57) are compared with the stored record read in step 2: equal → left out (equal item fields of a replaced list add a warning), different → refused „nejde přes update_* změnit“; items are paired in order,
6. the copy's own `id` / `year` / `guid` (#61) must be those of the record the key found, otherwise refused („Kopie patří k jinému záznamu“),
7. only then sends the mutation, against the same agenda as the lookup.

Update schemas have no Zod `.default()` (no silent overwrite) and update tools never send `numericalSerie` (no renumbering). Items in document updates replace the existing ones, so each item must carry its price / VAT fields (`vatRate`, `priceType`, …); stock document updates require the complete item list.

### 8b. Guarded Deletes (helpers/delete-guard.ts)

Every `delete_*` tool except `delete_wage` (the API has no wage query) runs `executeGuardedDelete()`:

- reads the record before deleting; missing / already deleted / ambiguous → refuse, nothing is sent,
- records kept per accounting year (yearly codebooks, documents) take `year`, default = the agenda's current accounting year, always sent explicitly; without an explicit `year` the delete is refused when the key also points to a live record in another year (or another year could not be checked),
- the refusal names the years where the key exists; years that could not be read are named as unverified,
- lookups, mutation and polling run against one pinned agenda; the response carries `deleted` + `message`.

### 8c. Checked Creates (helpers/document-number-check.ts)

A `get_*` copy sent to `create_*` carries the original's import matching key; Money S3 could pair the create with the original (overwrite it) or found a duplicate. `create_*` drops the copy's own `guid` / `id` / `year` (#46, #50), and:

- every document `create_*` with `documentNumber` (19 tools, #64) runs `executeDocumentCreate()`: with a `documentNumber` it reads `CreateNumberCheck_<root>` (`graphql/queries/create-lookups.ts`, `documentNumber` + `year`) in the target year — `year`, else the accounting year of every given document date, else the agenda's current accounting year — and refuses a live match („Číslo vynech …“); in the last case (no `year`, no date) the year checked is written as `definitionXMLTransfer.year` (`withCreateYear()`, #70), so the document lands in the year that was checked,
- every other `create_*` with an import key (#68, #69 decision 21) runs `executeKeyedCreate(client, keys, scope, send)`: yearly codebooks (centres, operations, job orders, VAT accounting acc/tr, account assignments acc/tr, account movements, bank accounts / cash boxes by `shortCut`, account charts by `account`) and stock-taking documents (`stockTakingId` + `stockTakingDocumentId`) in the target year (`scope: { kind: "agendaYear", year }` — `year`, else the agenda's current accounting year via `currentAccountingYear()`; `send(year)` writes into that year explicitly); VAT classifications (`shortCut` + `dateFrom`, matched client-side), parameters (`name`), companies (IČO, `code`), articles (GUID, bar code, catalogue, PLU — the keys update_article pairs by; not the shortcut, which is not guaranteed unique) and warehouse stocks (article + warehouse, resolved to ids first) without a year (`notYearly`). Queries `CreateKeyCheck_<root>`. A live match → „<subject> už existuje — … použij update_*, nebo zvol …“,
- `create_wage` is the documented exception: the API has no wage query (#23); its description warns,
- a key given as an empty / white-space string counts as not given (nothing is read — a get_company copy without IČO is not refused);
- a key matching more records than the check reads, or a reference that is not unique in the agenda (warehouse stock: article / warehouse), is refused permanently („… klíč není jednoznačný (nalezeno N) — nic se neodeslalo.“, no retry advice, no advice to change the key);
- a check that cannot be completed is refused as well (a failed read says only „Zkus to znovu.“); a cancelled call stays a cancellation; nothing is sent in either case. `test/create-key-check.test.mjs` classifies every `create_*` from `tools/list`.

---

## 9. Reference Types (RefInput Pattern)

Many input types reference existing entities via "RefInput" types. Always use the identifying key (shortCut, prefix, code), NOT the database ID:

| RefInput Type | Key | Example |
|--------------|-----|---------|
| `NumericalSerieRefInput` | `prefix: String!` | `{ prefix: "FV" }` |
| `BankAccountCashBoxRefInput` | `shortCut: String!` | `{ shortCut: "KB" }` |
| `CentreRefInput` | `shortCut: String!` | `{ shortCut: "PROD" }` |
| `JobOrderRefInput` | `shortCut: String!` | `{ shortCut: "ZAK001" }` |
| `OperationRefInput` | `shortCut: String!` | `{ shortCut: "SLUZBY" }` |
| `VatClassificationRefInput` | `shortCut: String!` | `{ shortCut: "UD" }` |
| `CurrencyRefInput` | `code: String!` | `{ code: "EUR", exchangeRate: 25.50 }` |
| `JobOrderTypeRefInput` | `shortCut: String!` | `{ shortCut: "TYP1" }` |
| `AccountAssignmentInput` | `shortCut: String` | `{ shortCut: "F" }` |
| `WarehouseRefInput` | `shortCut: String!` | `{ shortCut: "HL" }` |
| `StateRefInput` | `code: String!` | `{ code: "CZ" }` |
| `ShippingRefInput` | `shortCut: String!` | `{ shortCut: "PPL" }` |

**In MCP tools**: expose simple string params (e.g., `centreShortCut`, `jobOrderShortCut`) and internally wrap them into RefInput objects.

**Document header fields.** When a field is omitted, Money S3 uses the preset of the XML transfer definition; fresh agendas often have none and the import is rejected. Document tools therefore expose `paymentAccountShortCut` (→ `payOn` / `payFrom`), `cashBoxShortCut`, `bankAccountShortCut`, `numericalSeriePrefix` (create only), `accountAssignmentShortCut` + `vatClassificationShortCut` (`helpers/document-fields.ts`). `create_issued_invoice` refuses a předkontace without členění DPH before sending (-37094).

---

## 10. Scalar Types

| GraphQL Scalar | TypeScript Type | Format |
|----------------|----------------|--------|
| `Date` | `string` | ISO 8601: `"2025-01-15"` |
| `DateTime` | `string` | ISO 8601: `"2025-01-15T10:30:00Z"` |
| `Decimal` | `string \| number` | Decimal number |
| `UUID` | `string` | RFC 4122: `"xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"` |
| `Long` | `number` | 64-bit integer |
| `TimeOnly` | `string` | Time: `"10:30:00"` |
| `Int` | `number` | 32-bit integer |
| `Boolean` | `boolean` | `true` / `false` |
| `String` | `string` | UTF-8 text |

---

## 11. GraphQL Field Selection (Fragments)

Define default field selections for each major entity type. Fragments must cover fields useful for the AI agent but avoid being excessively large (skip binary data, deep nested objects unless needed).

### Example: Issued Invoice — List Fields

List queries are deliberately lean to avoid oversized responses (max pageSize = 50). Only essential fields for identification, status, and amounts are included:

```
id, guid, documentNumber, description, variableSymbol,
invoiceType, isCreditNote, cancel,
dateOfIssue, dateOfMaturity, dateOfPayment,
totalWithVatHc, remainingAmountToPayHc, isBilled, year,
partnerAddress { identificationNumber, businessAddress { name } }
currency { code }
```

### Example: Issued Invoice — Detail Fields (GET query includes everything)

```
...all list fields plus:
registrationNumber, specificSymbol, pairingSymbol, orderNumber,
dateOfTaxing, dateOfAccountingEvent, dateOfVatApplication,
amountToPayHc, amountToPay, remainingAmountToPay,
exchangeRate, exchangeRateAmount, isSimplifiedTaxReceipt (SK only),
partnerAddress { ...full address, vatIdentificationNumber, vatIdentificationNumberSk (SK only) }
jobOrder { shortCut name }
centre { shortCut name }
operation { shortCut name }
vatClassification { shortCut description }
accountAssignment { ... }
numericalSerie { prefix number }
vatPurpose { shortCut description } (SK only)
items { ... }
payments { ... }
vatRateSummary { ... }
```

### Example: Company Fields

```
id, guid, code, name (from businessAddress), identificationNumber,
vatIdentificationNumber, isVatPayer, isPerson,
businessAddress { name street municipality countryName },
email, phoneNumber, mobileNumber, www, accountNumber, bankCode,
note, discount, maturityReceivablesDays, maturityLiabilitiesDays
```

---

## 12. MCP Tool Design Principles

- **Name**: `snake_case` (e.g., `list_issued_invoices`, `create_cash_voucher`)
- **Description**: In Czech — the AI agent reads this to decide which tool to call
- **Input Schema**: Validated with Zod, precise types, required fields marked, `date`/`uuid` formats where relevant; schema enums as `z.enum([...])`, GraphQL `Int` with `.int()` (`yearSchema` 1990–2100 / `idSchema`)
- **Unknown keys refused** (#46, #52): `defineTool()` makes every `create_*` / `update_*` / `delete_*` schema strict (`rejectUnknownKeys()`, `helpers/unknown-keys.ts`) — a mistyped key is refused („Neznámé pole X — nic se neodeslalo“) instead of silently dropped; keys the entity's `get_*` returns are handled: read-only fields dropped, references mapped to their parameter (`centre.shortCut` → `centreShortCut`, #50), fields the write cannot set refused on `create_*` and compared with the stored record on `update_*` (section 8a)
- **Length caps** (#65): every list `.max(1000)` and every string `.max(10 000)`, recursively (`boundedInputLengths()`, `helpers/input-limits.ts`); an oversized value is refused before its contents are validated — mitigation of the zod 3 advisory until zod 4 (#66)
- **Registration**: only via `defineTool()` (`helpers/tool.ts`) → `server.registerTool()` with a Czech `title` and MCP annotations from the name prefix (`list_`/`get_`/`check_` read-only, `create_`, `update_`/`delete_` destructive, `switch_` session); an unknown prefix throws at registration. Never `server.tool()`.
- **Handlers** wrapped in `withErrorHandler()`
- **Simplified Parameters**: Never expose full GraphQL depth — tools internally build the query
- **Pagination everywhere**: Default `pageSize: 20`, max `50`. No tool loads unlimited records
- **Sorting**: Expose `sortBy` and `sortDirection` params with sensible defaults
- **Always return `totalCount`** for context
- **Error responses**: Human-readable message via `isError: true`

### Tool Implementation Pattern

```typescript
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const listIssuedInvoicesSchema = z.object({
  page: z.number().int().min(1).default(1).describe("Page number"),
  pageSize: z.number().int().min(1).max(200).default(20).describe("Records per page (runtime clamped by MAX_PAGE_SIZE, default 50)"),
  dateFrom: z.string().optional().describe("Date of issue from (YYYY-MM-DD)"),
  dateTo: z.string().optional().describe("Date of issue to (YYYY-MM-DD)"),
  documentNumber: z.string().optional().describe("Document number (exact match)"),
  variableSymbol: z.string().optional().describe("Variable symbol (exact match)"),
  // partnerIco: OK here — IssuedInvoicePartnerAddressFilterInput has identificationNumber (see the table in section 7, "Filter Helper Pattern")
  partnerIco: z.string().optional().describe("Partner ICO (exact match)"),
  year: z.number().int().optional().describe("Accounting year"),
  sortBy: z.enum(["dateOfIssue", "documentNumber", "totalWithVatHc"]).default("dateOfIssue"),
  sortDirection: z.enum(["ASC", "DESC"]).default("DESC"),
});

export function registerInvoiceTools(server: McpServer, client: MoneyS3Client) {
  defineTool(
    server,
    "list_issued_invoices",
    "Vypise vydane faktury s filtrovanim dle data, firmy, cisla dokladu. Pouzij pro vyhledani a prehled faktur.",
    listIssuedInvoicesSchema.shape,
    withErrorHandler(async (params) => {
      const { skip, take } = toPaginationArgs(params);  // clamps pageSize to MAX_PAGE_SIZE
      const where = buildInvoiceFilter(params);
      const order = [{ [params.sortBy]: params.sortDirection }];

      const result = await client.query(LIST_ISSUED_INVOICES_QUERY, {
        skip,
        take,
        where,
        order,
      });

      return toolListResponse(result.issuedInvoices.items, result.issuedInvoices.totalCount, params.page, params.pageSize);
    }),
  );
}
```

### Mutation Tool Pattern

```typescript
defineTool(
  server,
  "create_issued_invoice",
  "Vytvoří vydanou fakturu. …",
  createIssuedInvoiceShape,          // definitionShortcut is added by defineTool()
  withErrorHandler(async (params) => {
    const input = buildInvoiceInput(params, "payOn", "create");  // simple params → GraphQL input
    // documentNumber is checked in the target year first (section 8c)
    return executeDocumentCreate(client, { lookup: CREATE_NUMBER_CHECK_ISSUED_INVOICE, czName: "vydaná faktura" },
      params, CREATE_ISSUED_INVOICE, { issuedInvoice: input }, "createIssuedInvoice");
  }),
);
```

A create without an import matching key calls `executeMutationWithCheck()` directly; update and delete tools call `executeGuardedUpdate()` / `executeGuardedDelete()` instead (section 8a/8b). Never call `client.mutate()` + a manual `isSuccess` check inline.

---

## 13. Tool Overview

> Overview of the main tool groups — **not exhaustive** and without counts. The complete, current catalogue is in `README.md`; every tool is also listed by the server (`tools/list`).

### 13.1 Invoices (tools/invoices.ts)

| Tool | Description | GraphQL Operation |
|------|-------------|-------------------|
| `list_issued_invoices` | List issued invoices with filtering | `query issuedInvoices(...)` |
| `get_issued_invoice` | Detail of one issued invoice by ID | `query issuedInvoices(where: { id: { eq: ... } })` |
| `create_issued_invoice` | Create issued invoice | `mutation createIssuedInvoice(...)` |
| `update_issued_invoice` | Update issued invoice | `mutation updateIssuedInvoice(...)` |
| `delete_issued_invoice` | Delete issued invoice | `mutation deleteIssuedInvoice(...)` |
| `list_received_invoices` | List received invoices | `query receivedInvoices(...)` |
| `get_received_invoice` | Detail of received invoice | `query receivedInvoices(where: ...)` |
| `create_received_invoice` | Create received invoice | `mutation createReceivedInvoice(...)` |
| `update_received_invoice` | Update received invoice | `mutation updateReceivedInvoice(...)` |
| `delete_received_invoice` | Delete received invoice | `mutation deleteReceivedInvoice(...)` |

**Create params (simplified):**
- `dateOfIssue` (required), `dateOfTaxing`, `dateOfMaturity` — string, date format
- `description`, `variableSymbol`, `specificSymbol` — string
- `numericalSeriePrefix` — string → `NumericalSerieRefInput { prefix }` (create only)
- `partnerAddress` — object (`guid`, `name`, `street`, `municipality`, `postalCode`, `countryName`, `identificationNumber`, `vatIdentificationNumber`, …) → `CompanyInput`
- `paymentAccountShortCut` — string → `payOn` / `payFrom` (`BankAccountCashBoxRefInput { shortCut }`)
- `jobOrderShortCut`, `centreShortCut`, `operationShortCut` — refs
- `vatClassificationShortCut`, `accountAssignmentShortCut` — refs
- `currencyCode` — string → `CurrencyRefInput { code }`
- `items[]`: `{ description, amount, unitPriceHc / unitPrice, vatRate, priceType, … }` — on update `vatRate` and `priceType` are required

**List filters:** `dateFrom`, `dateTo`, `documentNumber`, `variableSymbol`, `partnerIco` (see section 7), `remainingAmountGt`, `year`

### 13.2 Company Directory (tools/companies.ts)

| Tool | Description | GraphQL Operation |
|------|-------------|-------------------|
| `list_companies` | List companies | `query companies(...)` |
| `get_company` | Company detail by ID | `query companies(where: { id: ... })` |
| `create_company` | Create company | `mutation createCompany(...)` |
| `update_company` | Update company | `mutation updateCompany(...)` |
| `delete_company` | Delete company | `mutation deleteCompany(...)` |

**Filter params:** `identificationNumber`, `vatIdentificationNumber`, `name` (→ `businessAddress.name.eq`, exact match), `code`, `email` — all exact match (`eq`); no `year` parameter

### 13.3 Cash Vouchers, Bank Statements, Internal Documents, Liabilities, Receivables (tools/documents.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_cash_vouchers` | `query cashVouchers(...)` |
| `get_cash_voucher` | `query cashVouchers(where: { id: ... })` |
| `create_cash_voucher` | `mutation createCashVoucher(...)` |
| `update_cash_voucher` | `mutation updateCashVoucher(...)` |
| `delete_cash_voucher` | `mutation deleteCashVoucher(...)` |
| `list_bank_statements` | `query bankStatements(...)` |
| `get_bank_statement` | `query bankStatements(where: { id: ... })` |
| `create_bank_statement` | `mutation createBankStatement(...)` |
| `update_bank_statement` | `mutation updateBankStatement(...)` |
| `delete_bank_statement` | `mutation deleteBankStatement(...)` |
| `list_internal_documents` | `query internalDocuments(...)` |
| `create_internal_document` | `mutation createInternalDocument(...)` |
| `update_internal_document` | `mutation updateInternalDocument(...)` |
| `delete_internal_document` | `mutation deleteInternalDocument(...)` |
| `list_liabilities` | `query liabilities(...)` |
| `create_liability` | `mutation createLiability(...)` |
| `update_liability` | `mutation updateLiability(...)` |
| `delete_liability` | `mutation deleteLiability(...)` |
| `list_receivables` | `query receivables(...)` |
| `create_receivable` | `mutation createReceivable(...)` |
| `update_receivable` | `mutation updateReceivable(...)` |
| `delete_receivable` | `mutation deleteReceivable(...)` |
| `list_registered_sales` | `query registeredSales(...)` — read only (EET, #43); `dateFrom`/`dateTo` on `dateTimeTransactionOccured`, `lastChangeFrom`/`lastChangeTo` on `lastChange` (a bare date = whole Czech day; missing seconds completed; non-existent dates refused) |

**Shared filter params:** `dateFrom`, `dateTo`, `documentNumber`, `variableSymbol`, `year`

On top of these, `list_cash_vouchers` also filters by `cashBoxShortCut` and `description`, and `list_bank_statements` by `bankAccountShortCut` and `description` — all of them exact matches (`eq`, cash box / bank account via `shortCut.eq`), as the parameter descriptions in `src/tools/documents.ts` say. None of the five list tools has a partner filter (no `partnerIco` / `partnerName`) — liabilities and receivables included.

### 13.4 Warehouse (tools/warehouse.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_articles` | `query articles(...)` |
| `get_article` | `query articles(where: { id: ... })` |
| `create_article` | `mutation createArticle(...)` |
| `update_article` | `mutation updateArticle(...)` |
| `delete_article` | `mutation deleteArticle(...)` |
| `list_warehouse_stocks` | `query warehouseStocks(...)` |
| `get_warehouse_stock` | `query warehouseStocks(where: ...)` |
| `create_warehouse_stock` | `mutation createWarehouseStock(...)` |
| `update_warehouse_stock` | `mutation updateWarehouseStock(...)` |
| `delete_warehouse_stock` | `mutation deleteWarehouseStock(...)` |
| `list_warehouses` | `query warehouses(...)` |
| `list_received_slips` | `query receivedSlips(...)` |
| `create_received_slip` | `mutation createReceivedSlip(...)` |
| `update_received_slip` | `mutation updateReceivedSlip(...)` |
| `delete_received_slip` | `mutation deleteReceivedSlip(...)` |
| `list_issued_slips` | `query issuedSlips(...)` |
| `create_issued_slip` | `mutation createIssuedSlip(...)` |
| `update_issued_slip` | `mutation updateIssuedSlip(...)` |
| `delete_issued_slip` | `mutation deleteIssuedSlip(...)` |
| `list_sale_slips` | `query saleSlips(...)` |
| `create_sale_slip` | `mutation createSaleSlip(...)` |
| `update_sale_slip` | `mutation updateSaleSlip(...)` |
| `delete_sale_slip` | `mutation deleteSaleSlip(...)` |
| `list_transfer_notes` | `query transferNotes(...)` |
| `create_transfer_note` | `mutation createTransferNote(...)` |
| `update_transfer_note` | `mutation updateTransferNote(...)` |
| `delete_transfer_note` | `mutation deleteTransferNote(...)` |
| `list_received_delivery_notes` | `query receivedDeliveryNotes(...)` |
| `create_received_delivery_note` | `mutation createReceivedDeliveryNote(...)` |
| `update_received_delivery_note` | `mutation updateReceivedDeliveryNote(...)` |
| `delete_received_delivery_note` | `mutation deleteReceivedDeliveryNote(...)` |
| `list_issued_delivery_notes` | `query issuedDeliveryNotes(...)` |
| `create_issued_delivery_note` | `mutation createIssuedDeliveryNote(...)` |
| `update_issued_delivery_note` | `mutation updateIssuedDeliveryNote(...)` |
| `delete_issued_delivery_note` | `mutation deleteIssuedDeliveryNote(...)` |
| `list_production_notes` | `query productionNotes(...)` |
| `list_stock_takings` | `query stockTakings(...)` |
| `list_stock_taking_types` | `query stockTakingTypes(...)` |
| `list_stock_taking_documents` | `query stockTakingDocuments(...)` |
| `create_stock_taking_document` | `mutation createStockTakingDocument(...)` |
| `update_stock_taking_document` | `mutation updateStockTakingDocument(...)` |
| `delete_stock_taking_document` | `mutation deleteStockTakingDocument(...)` |

**Note:** Warehouse documents (slips, transfers, delivery notes) share input type `InStoreDocumentInput` and filter type `IInStoreDocumentFilterInput`.

**List filters** (slips, sale slips, transfer notes, delivery notes, production notes): `dateFrom`, `dateTo`, `documentNumber`, `variableSymbol`, `description`, `partnerIco` (→ `partnerAddress.identificationNumber.eq`, see section 7), `year`

### 13.5 Orders, Offers, Inquiries (tools/orders.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_received_orders` | `query receivedOrders(...)` |
| `create_received_order` | `mutation createReceivedOrder(...)` |
| `update_received_order` | `mutation updateReceivedOrder(...)` |
| `delete_received_order` | `mutation deleteReceivedOrder(...)` |
| `list_issued_orders` | `query issuedOrders(...)` |
| `create_issued_order` | `mutation createIssuedOrder(...)` |
| `update_issued_order` | `mutation updateIssuedOrder(...)` |
| `delete_issued_order` | `mutation deleteIssuedOrder(...)` |
| `list_received_offers` | `query receivedOffers(...)` |
| `create_received_offer` | `mutation createReceivedOffer(...)` |
| `update_received_offer` | `mutation updateReceivedOffer(...)` |
| `delete_received_offer` | `mutation deleteReceivedOffer(...)` |
| `list_issued_offers` | `query issuedOffers(...)` |
| `create_issued_offer` | `mutation createIssuedOffer(...)` |
| `update_issued_offer` | `mutation updateIssuedOffer(...)` |
| `delete_issued_offer` | `mutation deleteIssuedOffer(...)` |
| `list_received_inquiries` | `query receivedInquiries(...)` |
| `create_received_inquiry` | `mutation createReceivedInquiry(...)` |
| `update_received_inquiry` | `mutation updateReceivedInquiry(...)` |
| `delete_received_inquiry` | `mutation deleteReceivedInquiry(...)` |
| `list_issued_inquiries` | `query issuedInquiries(...)` |
| `create_issued_inquiry` | `mutation createIssuedInquiry(...)` |
| `update_issued_inquiry` | `mutation updateIssuedInquiry(...)` |
| `delete_issued_inquiry` | `mutation deleteIssuedInquiry(...)` |
| `list_services` | `query services(...)` |
| `list_repairs` | `query repairs(...)` |

**Note:** Orders, offers, inquiries, services and repairs share the `IOrderDocument` type and `IOrderDocumentFilterInput` for reads. Each has its own input type for writes. List filters `partnerIco` (company lookup) and `partnerName` (part of the name via the address book) — see section 7.

### 13.6 Codebooks (tools/codebooks.ts)

| Tool | GraphQL Operation | Description |
|------|-------------------|-------------|
| `list_vat_classifications` | `query vatClassifications(...)` | VAT classifications |
| `list_account_charts` | `query accountCharts(...)` | Chart of accounts |
| `list_currencies` | `query currencies(...)` | Currencies |
| `list_exchange_lists` | `query exchangeLists(...)` | Exchange rates |
| `list_centres` | `query centres(...)` | Cost centres |
| `list_operations` | `query operations(...)` | Activities/operations |
| `list_numerical_series` | `query numericalSeries(...)` | Numerical series (needed for creating docs) |
| `list_bank_account_cash_boxes` | `query bankAccountCashBoxes(...)` | Bank accounts & cash boxes |
| `list_parameters` | `query parameters(...)` | Parameters |
| `list_countries` | `query countries(...)` | Countries |
| `list_constant_symbols` | `query constantSymbols(...)` | Constant symbols |
| `list_price_levels` | `query priceLevels(...)` | Price levels |
| `list_vat_purposes` | `query vatPurposes(...)` | VAT purposes (SK agendas only) |
| `list_address_keys` | `query addressKeys(...)` | Address keys |
| `list_shippings` | `query shippings(...)` | Shipping providers |
| `list_xml_transfer_definitions` | — | XML transfer definitions of the agenda |
| `check_xml_transfer_definitions` | — | Read-only check of the schema-default definitions in the agenda |

**Note:** Most codebooks also support CRUD mutations. Implement read tools first (higher priority), then writes.

### 13.7 Accounting (tools/accounting.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_account_assignments_acc` | `query accountAssignmentAccs(...)` — double-entry bookkeeping |
| `list_account_assignments_tr` | `query accountAssignmentTrs(...)` — tax records |
| `list_account_movements` | `query accountMovements(...)` |
| `list_vat_accounting_accs` | `query vatAccountingAccs(...)` — VAT accounting (double-entry) |
| `list_vat_accounting_trs` | `query vatAccountingTrs(...)` — VAT accounting (tax records) |
| `list_journal_accs` | `query journalAccs(...)` — accounting journal (double-entry) |
| `list_journal_trs` | `query journalTrs(...)` — cash journal (tax records) |
| `list_non_monetary_payments` | `query nonMonetaryPayments(...)` |

### 13.8 Employees & Wages (tools/employees.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_employees` | `query employees(...)` |
| `get_employee` | `query employees(where: { id: ... })` |
| `list_employment_types` | `query employmentType(...)` |
| `list_employment_codes` | `query employmentCode(...)` (CZ agendas only) |
| `create_wage` | `mutation createWage(...)` |
| `update_wage` | `mutation updateWage(...)` |
| `delete_wage` | `mutation deleteWage(...)` |

**Legislation note:** Some fields are SK-only per type (e.g. `vatPurpose`, `IReceivedInvoice.isSimplifiedTaxReceipt`). The server auto-detects CZ/SK per agenda and strips them by (type, field) — see section 6 "CZ/SK Legislation Detection".

### 13.9 Agendas, Years, Job Orders (tools/agenda.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `list_agendas` | `query agendas(...)` |
| `get_current_agenda` | — (active agenda of the calling session) |
| `switch_agenda` | — (sets the active agenda of the calling session) |
| `list_years` | `query years` |
| `list_job_orders` | `query jobOrders(...)` |
| `get_job_order` | `query jobOrders(where: { id: ... })` |
| `create_job_order` | `mutation createJobOrder(...)` |
| `update_job_order` | `mutation updateJobOrder(...)` |
| `delete_job_order` | `mutation deleteJobOrder(...)` |
| `list_job_order_types` | `query jobOrderTypes(...)` |
| `list_activities` | `query activities(...)` |
| `list_eshops` | `query eshops(...)` |

### 13.10 Import Status (tools/import-status.ts)

| Tool | GraphQL Operation |
|------|-------------------|
| `check_import_status` | `query importStatus(importGuid: ...)` |

**Input:** `guid: string` (required, UUID; passed to the query as the `importGuid` variable). For `UNPROCESSED` / `IN_PROCESS` the response carries `hint` (section 8), for a rejected import with a known error code `napoveda`.

---

## 14. Entry Point (src/index.ts, src/server.ts)

- `src/server.ts` `createMcpServer(client)` creates an `McpServer` (name + version from `package.json`, `src/version.ts`) and registers all tool groups against one `MoneyS3Client`.
- `src/index.ts` loads the config, applies `MAX_PAGE_SIZE` and `MONEY_S3_LEGISLATION`, and creates one shared `OAuthManager`:
  - `MCP_TRANSPORT=stdio` (default) — one `MoneyS3Client` + `createMcpServer()` on `StdioServerTransport`
  - `MCP_TRANSPORT=http` — `startHttpTransport()` (`src/http.ts`) with `createSessionServer(config, auth)` as the factory: every MCP session gets its own `McpServer` **and its own `MoneyS3Client`** (own active agenda)
- HTTP: `/mcp` protected by `MCP_AUTH_TOKEN` (timing-safe compare); without a token the server refuses a non-loopback `MCP_HOST` and accepts only loopback `Host`/`Origin` on loopback; `/health` is public. A session starts only with an `initialize` POST; sessions are closed on DELETE, after `MCP_SESSION_TTL_MINUTES` idle and on shutdown; `MCP_MAX_SESSIONS` caps them (503).

---

## 15. Error Handling

### GraphQL Errors

```typescript
function formatGraphQLError(error: unknown): string {
  if (error instanceof ClientError) {
    const messages = error.response?.errors?.map(e => e.message).join("; ");
    return `GraphQL chyba: ${messages ?? error.message}`;
  }
  if (error instanceof Error) return `Chyba: ${error.message}`;
  return "Neznama chyba";
}
```

### Authentication Errors

- **401 Unauthorized** → auto-refresh token, retry once
- **403 Forbidden** → user lacks permissions → return clear error

### Import State Errors

- `state: "ERROR"` → return `stateInfo` as error message
- `state: "WARNING"` → return `stateInfo` as warning, confirm success
- Timeout → `TIMEOUT` / `UNKNOWN` with the GUID and „NEPOSÍLEJ zápis znovu“ (section 8), never „Import selhal“

### MCP Error Response Format

```typescript
return {
  content: [{ type: "text", text: `Chyba: ${errorMessage}` }],
  isError: true,
};
```

### Retry Logic

- Queries: at most one retry per kind — 401 after token refresh, legislation error after stripping fields.
- **Mutations are never retried when the outcome is unknown** (timeout, network error, HTTP 5xx → `MutationOutcomeUnknownError`). Resending could apply the write twice. Only requests Money S3 provably rejected (401, legislation validation) are resent.
- Never add a generic retry/backoff wrapper around mutations.

---

## 16. package.json Scripts

```json
{
  "scripts": {
    "build": "tsc && mkdir -p dist/assets && cp -R src/assets/. dist/assets/",
    "start": "node dist/index.js",
    "dev": "tsx src/index.ts",
    "lint": "eslint src/ scripts/ test/ eslint.config.js",
    "typecheck": "tsc --noEmit",
    "test": "npm run build && node --test test/*.test.mjs",
    "check:contract": "npm run build && node scripts/check-contract.mjs",
    "introspect": "node scripts/introspect.mjs",
    "generate:sk-fields": "node scripts/generate-sk-fields.mjs",
    "check:definitions": "npm run build && node scripts/check-definitions.mjs"
  }
}
```

Dependencies: `@modelcontextprotocol/sdk`, `graphql`, `graphql-request`, `zod`; dev: `typescript`, `tsx`, `eslint` + `@eslint/js` + `typescript-eslint`, `@types/node`. Exact versions are in `package.json`.

- `npm test` and `npm run check:contract` use the fake Money S3 (`scripts/fake-money.mjs`) — never the real API. The contract check validates every tool's GraphQL document **and variables** against `docs/schema.graphql` on an SK and a simulated CZ agenda.
- `npm run introspect` refreshes `docs/schema.graphql` from the live API (manual, read-only); regenerate the SK map afterwards with `npm run generate:sk-fields -- docs/schema.graphql`.
- `npm run check:definitions` reads the agenda's XML transfer definitions (read-only).
- CI (`.gitlab-ci.yml`) runs typecheck, lint, test, check:contract and a docker build on every MR.

---

## 17. Implementation Priority

> Historical build order; all phases are implemented on `main`.

### Phase 1 — Foundation (MVP)

1. Project setup (package.json, tsconfig.json, .env.example)
2. `config.ts` — Zod-validated configuration
3. `auth/oauth.ts` — OAuth 2.0 token management
4. `graphql/client.ts` — GraphQL client with auth
5. `helpers/import-poller.ts` — waitForImport polling
6. `helpers/pagination.ts` — skip/take abstraction
7. `helpers/filters.ts` — filter builder
8. `tools/import-status.ts` — check_import_status
9. `tools/agenda.ts` — list_agendas, list_years
10. `tools/codebooks.ts` — list_numerical_series, list_currencies, list_vat_classifications, list_bank_account_cash_boxes
11. `tools/invoices.ts` — list/get/create issued + received invoices
12. `tools/companies.ts` — list/get/create companies
13. `tools/documents.ts` — list/create cash vouchers + bank statements
14. `src/index.ts` — MCP server entry point

### Phase 2 — Warehouse & Orders

15. `tools/warehouse.ts` — articles, stocks, warehouses, slips
16. `tools/orders.ts` — received/issued orders, offers, inquiries

### Phase 3 — Accounting & Completion

17. `tools/documents.ts` — add internal documents, liabilities, receivables
18. `tools/accounting.ts` — journal, account assignments, VAT accounting
19. `tools/employees.ts` — employees, wages
20. Update and delete operations for all entities
21. CRUD for codebooks (lower priority)

---

## 18. Client Registration (Claude Desktop / Claude Code)

### Claude Desktop — `claude_desktop_config.json`

```json
{
  "mcpServers": {
    "money-s3": {
      "command": "node",
      "args": ["/absolute/path/to/dist/index.js"],
      "env": {
        "MONEY_S3_DOMAIN": "my-domain",
        "MONEY_S3_CLIENT_ID": "...",
        "MONEY_S3_CLIENT_SECRET": "...",
        "MONEY_S3_AGENDA_GUID": "..."
      }
    }
  }
}
```

### Claude Code — `.claude/settings.json` or `claude_code_config.json`

```json
{
  "mcpServers": {
    "money-s3": {
      "command": "node",
      "args": ["dist/index.js"],
      "cwd": "/path/to/money-s3-mcp-server",
      "env": {
        "MONEY_S3_DOMAIN": "my-domain",
        "MONEY_S3_CLIENT_ID": "...",
        "MONEY_S3_CLIENT_SECRET": "...",
        "MONEY_S3_AGENDA_GUID": "..."
      }
    }
  }
}
```

---

## 19. Security Best Practices

1. **Never hardcode credentials** — always use environment variables
2. **`.env` must be in `.gitignore`** — never commit secrets
3. **Always use HTTPS** for remote API access
4. **Log without sensitive data** — never log tokens, secrets, or full API responses with credentials
5. **Validate all inputs** — Zod schemas on all tool inputs
6. **Rate limit** — consider rate limiting GraphQL requests to avoid API abuse
7. **Token refresh** — never expose expired tokens, refresh proactively
8. **HTTP transport fail-closed** — `MCP_AUTH_TOKEN` required on a non-loopback bind; never an open `/mcp` on a network interface
9. **Tests never touch a real Money S3** — fake transport only

---

## 20. Important Gotchas & Edge Cases

1. **Writes are always async** — never returns data directly, always `ImportPromise` → poll `importStatus`
2. **String filtering is mostly eq/neq** — most document fields (and partner names) use `EqualNonEqualStringOperationFilterInput`; only some fields support `contains` / `startsWith` (`StringOperationFilterInput`). No regex anywhere
3. **References always via shortCut/prefix/code** — never via ID
4. **Username must NOT contain spaces** — validate in docs
5. **DefinitionXMLTransfer** — not sent by default (Money uses the schema default); `definitionShortcut` overrides it per call; year-scoped codebook updates always send `{ shortCut, year }`
6. **Pagination is offset-based** (skip/take), not cursor-based
7. **AgendaId** must be in HTTP header of every request (except `list_agendas`)
8. **CompanyInput dual use** — used as input for `createCompany` AND inline as `partnerAddress`/`deliveryAddress` on invoices (identifies partner via `identificationNumber` or `guid`)
9. **Year parameter** — filters accept `year`; updates of year-scoped codebooks and deletes default to the agenda's current accounting year (latest from `list_years`, not the calendar year)
10. **Cancel enum on invoices** — documents can have states `WITHOUT_CANCEL`, `CANCELING_DOCUMENT`, `CANCELED_DOCUMENT` (`enum Cancel`) — filter appropriately
11. **CZ/SK legislation** — restrictions are per (type, field) from `@legislationDirective` in the schema (e.g. `vatPurpose`, `IReceivedInvoice.isSimplifiedTaxReceipt`), generated into `src/helpers/sk-fields.generated.ts`. The server auto-detects per agenda and strips them for the other legislation. Override with `MONEY_S3_LEGISLATION=CZ|SK` env var. See section 6 for details.
12. **Updates may create records** — when the key misses, the XML definition can create a new record; hence the read-before-write guard (8a). Deletes are guarded the same way (8b)
13. **Partner filter shape differs per document type** — see section 7

---

## 21. Deployment Options

### Local Development

```bash
npm run dev    # Uses tsx for hot-reload
```

### Production (stdio — primary)

```bash
npm run build && npm start
```

### Docker

Multi-stage `Dockerfile` on `node:22-alpine`: build stage runs `npm ci` + `npm run build`, runtime stage installs production dependencies only, runs as non-root `mcpuser`, sets `MCP_TRANSPORT=http`, `MCP_PORT=3000`, `MCP_HOST=0.0.0.0` (so `MCP_AUTH_TOKEN` is mandatory) and a `HEALTHCHECK` on `http://127.0.0.1:3000/health`. `docker compose up --build` for local use.

### PM2 (VPS)

```bash
npm install -g pm2
pm2 start dist/index.js --name "money-s3-mcp"
pm2 startup && pm2 save
```

---

## Appendix: Input File Reference

- `docs/schema.graphql` — complete Money S3 GraphQL schema from production (2026-12-12, newer than 26.900; ~13,000 lines, `npm run introspect`) — the authoritative source of truth for types, queries, mutations, and input structures. Consult this file for any ambiguity; `npm run check:contract` validates every tool against it.
- `README.md` — current tool catalogue, configuration and Money S3 prerequisites.
- `CLAUDE.md` — implementation rules for contributors.
