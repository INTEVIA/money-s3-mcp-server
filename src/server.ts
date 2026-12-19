import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import {
  MoneyS3Client,
  type MoneyS3ClientOptions,
  type TokenProvider,
} from "./graphql/client.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";
import { pinAgendaPerToolCall } from "./helpers/tool.js";

import { registerInvoiceTools } from "./tools/invoices.js";
import { registerCompanyTools } from "./tools/companies.js";
import { registerDocumentTools } from "./tools/documents.js";
import { registerWarehouseTools } from "./tools/warehouse.js";
import { registerOrderTools } from "./tools/orders.js";
import { registerCodebookTools } from "./tools/codebooks.js";
import { registerAccountingTools } from "./tools/accounting.js";
import { registerEmployeeTools } from "./tools/employees.js";
import { registerImportStatusTools } from "./tools/import-status.js";
import { registerAgendaTools } from "./tools/agenda.js";

/**
 * Create a new McpServer with all tools registered against `client`.
 * An McpServer can be connected to exactly one transport, so this is called
 * once for stdio, or once per HTTP session (via createSessionServer).
 */
export function createMcpServer(client: MoneyS3Client): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  // Every tool call reads the session's agenda once and keeps it for all its
  // requests, so a concurrent switch_agenda cannot split a multi-step tool (#25).
  pinAgendaPerToolCall(server, client);
  registerImportStatusTools(server, client);
  registerAgendaTools(server, client);
  registerCodebookTools(server, client);
  registerInvoiceTools(server, client);
  registerCompanyTools(server, client);
  registerDocumentTools(server, client);
  registerWarehouseTools(server, client);
  registerOrderTools(server, client);
  registerAccountingTools(server, client);
  registerEmployeeTools(server, client);
  return server;
}

/**
 * Create the McpServer for one MCP session together with its own
 * MoneyS3Client. The active agenda lives in that client, so switch_agenda in
 * one session never changes the agenda of another one. Every new session
 * starts with MONEY_S3_AGENDA_GUID (or no agenda). The OAuth token provider is
 * shared — the token is domain-scoped, not per agenda.
 *
 * Never hand one shared MoneyS3Client to the HTTP session factory (issue #1).
 * The client is referenced only by this server's tool handlers, so it is
 * released together with the session.
 */
export function createSessionServer(
  config: Config,
  auth: TokenProvider,
  options: MoneyS3ClientOptions = {},
): McpServer {
  return createMcpServer(new MoneyS3Client(config, auth, options));
}

/**
 * Session factory for the HTTP transport: every call creates a new McpServer
 * with its own MoneyS3Client (createSessionServer). `src/index.ts` passes this
 * to startHttpTransport(); tests call it directly (#31) instead of matching the
 * source text of index.ts.
 */
export function createHttpSessionFactory(
  config: Config,
  auth: TokenProvider,
  options: MoneyS3ClientOptions = {},
): () => McpServer {
  return () => createSessionServer(config, auth, options);
}
