import { readFileSync } from "node:fs";

/**
 * Server version reported to MCP clients in the `initialize` handshake.
 * Read from package.json (one level above both src/ and dist/, and copied
 * into the Docker image next to dist/), so it never drifts from the release.
 */
function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const SERVER_VERSION = readPackageVersion();
export const SERVER_NAME = "money-s3";
