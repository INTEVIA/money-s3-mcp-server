#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { OAuthManager } from "./auth/oauth.js";
import { MoneyS3Client } from "./graphql/client.js";
import { createMcpServer, createHttpSessionFactory } from "./server.js";
import { startHttpTransport } from "./http.js";
import { setMaxPageSize } from "./helpers/pagination.js";
import { setMaxOutputChars } from "./helpers/response.js";
import { setGlobalLegislation } from "./helpers/legislation.js";
import { setPersonalDataMode } from "./helpers/personal-data.js";
import { SERVER_VERSION } from "./version.js";

async function main() {
  const config = loadConfig();

  // Apply global settings from config
  setMaxPageSize(config.maxPageSize);
  setMaxOutputChars(config.maxOutputChars);
  setPersonalDataMode(config.personalData);

  if (config.legislation) {
    setGlobalLegislation(config.legislation);
    console.error(`Legislativa nastavena globálně z env: ${config.legislation}`);
  }

  // Shared across sessions: only the OAuth token (domain-scoped, not per agenda)
  const auth = new OAuthManager(config);

  if (config.transport === "http") {
    // Every HTTP session gets its own MoneyS3Client = its own active agenda (#1)
    const handle = await startHttpTransport(createHttpSessionFactory(config, auth), {
      port: config.port,
      host: config.host,
      authToken: config.authToken,
      sessionTtlMs: config.sessionTtlMinutes * 60 * 1000,
      maxSessions: config.maxSessions,
      maxIdleWithStreamMs:
        config.sessionMaxIdleWithStreamMinutes !== undefined
          ? config.sessionMaxIdleWithStreamMinutes * 60 * 1000
          : undefined,
    });

    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      console.error("Ukončuji server...");
      await handle.close();
      process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } else {
    // stdio: one process = one session = one client
    const server = createMcpServer(new MoneyS3Client(config, auth));
    await server.connect(new StdioServerTransport());
    console.error(`Money S3 MCP server ${SERVER_VERSION} běží na stdio transportu`);
  }
}

main().catch((error) => {
  console.error("Kritická chyba při spuštění serveru:", error);
  process.exit(1);
});
