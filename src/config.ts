import { z } from "zod";
import { PERSONAL_DATA_MODES } from "./helpers/personal-data.js";

const configSchema = z.object({
  domain: z.string().min(1, "MONEY_S3_DOMAIN je povinný"),
  clientId: z.string().min(1, "MONEY_S3_CLIENT_ID je povinný"),
  clientSecret: z.string().min(1, "MONEY_S3_CLIENT_SECRET je povinný"),
  agendaGuid: z.guid("MONEY_S3_AGENDA_GUID musí být platné UUID").optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  isLocal: z.boolean().default(false),
  appId: z.string().min(1, "MONEY_S3_APP_ID je povinný"),
  importPollTimeoutMs: z.number().int().positive().default(45000),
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
  /** Employee birth number / date / place of birth in outputs (#22). */
  personalData: z
    .enum(PERSONAL_DATA_MODES, { message: "MCP_PERSONAL_DATA musí být omit, mask nebo show" })
    .default("omit"),
});

export type Config = z.infer<typeof configSchema>;

/**
 * Cross-field checks of the raw input (#38). They run next to the schema (not as
 * a `superRefine`, which zod skips while any field is invalid), so they are
 * reported in one error together with the other configuration errors.
 * startHttpTransport() keeps the same check as a safety net.
 */
function crossFieldIssues(input: Record<string, unknown>): z.core.$ZodIssue[] {
  const ttl = input.sessionTtlMinutes;
  const cap = input.sessionMaxIdleWithStreamMinutes;
  if (typeof ttl === "number" && typeof cap === "number" && cap < ttl) {
    return [
      {
        code: "custom" as const,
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
    importPollTimeoutMs: parseInt(process.env.IMPORT_POLL_TIMEOUT_MS || "45000", 10),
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
    personalData: process.env.MCP_PERSONAL_DATA?.trim().toLowerCase() || undefined,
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
