// Configuration plumbing (#38): every variable documented in .env.example is
// passed by docker-compose.yml (Docker deployments can set it via .env), the
// README env block keeps the optional stream idle cap commented out, and the
// cross-field check "idle cap >= TTL" is part of the config validation.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const { loadConfig } = await import(new URL("../dist/config.js", import.meta.url));

/** Variable names of `KEY=value` lines, including commented-out `# KEY=value`. */
function envKeys(text) {
  const keys = [];
  for (const line of text.split("\n")) {
    const m = /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line);
    if (m) {
      keys.push(m[1]);
    }
  }
  return keys;
}

test(".env.example: every variable is passed by docker-compose.yml", () => {
  const compose = read("docker-compose.yml");
  const passed = new Set(
    [...compose.matchAll(/^\s*-\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]),
  );
  const keys = envKeys(read(".env.example"));
  assert.ok(keys.includes("MCP_SESSION_TTL_MINUTES"), "parser found the session vars");
  const missing = keys.filter((k) => !passed.has(k));
  assert.deepEqual(missing, [], `docker-compose.yml nepředává: ${missing.join(", ")}`);
});

test("docker-compose.yml passes the HTTP session settings with defaults", () => {
  const compose = read("docker-compose.yml");
  assert.match(compose, /MCP_SESSION_TTL_MINUTES=\$\{MCP_SESSION_TTL_MINUTES:-30\}/);
  assert.match(compose, /MCP_MAX_SESSIONS=\$\{MCP_MAX_SESSIONS:-100\}/);
  assert.match(
    compose,
    /MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES=\$\{MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES:-\}/,
  );
});

test("README and .env.example keep the stream idle cap commented out", () => {
  for (const file of ["README.md", ".env.example", "MONEY_S3_MCP_SERVER_SPEC.md"]) {
    const lines = read(file)
      .split("\n")
      .filter((l) => l.includes("MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES="));
    assert.ok(lines.length > 0, `${file} zmiňuje MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`);
    for (const line of lines.filter((l) => /^\s*#?\s*MCP_SESSION_MAX_IDLE/.test(l))) {
      assert.match(line, /^#/, `${file}: řádek má být zakomentovaný: ${line}`);
    }
  }
});

const REQUIRED = {
  MONEY_S3_DOMAIN: "test",
  MONEY_S3_CLIENT_ID: "id",
  MONEY_S3_CLIENT_SECRET: "secret",
  MONEY_S3_APP_ID: "app",
};
const TOUCHED = [
  ...Object.keys(REQUIRED),
  "MCP_SESSION_TTL_MINUTES",
  "MCP_MAX_SESSIONS",
  "MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES",
];
const saved = Object.fromEntries(TOUCHED.map((k) => [k, process.env[k]]));

function withEnv(env) {
  for (const k of TOUCHED) {
    delete process.env[k];
  }
  Object.assign(process.env, REQUIRED, env);
  return loadConfig();
}

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
});

test("config: empty stream idle cap (docker-compose default) means not set", () => {
  const config = withEnv({
    MCP_SESSION_TTL_MINUTES: "30",
    MCP_MAX_SESSIONS: "100",
    MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES: "",
  });
  assert.equal(config.sessionMaxIdleWithStreamMinutes, undefined);
  assert.equal(config.sessionTtlMinutes, 30);
  assert.equal(config.maxSessions, 100);
});

test("config: TTL above 120 without a cap is valid (cap defaults to 4x TTL)", () => {
  const config = withEnv({ MCP_SESSION_TTL_MINUTES: "180" });
  assert.equal(config.sessionTtlMinutes, 180);
  assert.equal(config.sessionMaxIdleWithStreamMinutes, undefined);
});

test("config: cap equal to TTL is valid", () => {
  const config = withEnv({
    MCP_SESSION_TTL_MINUTES: "60",
    MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES: "60",
  });
  assert.equal(config.sessionMaxIdleWithStreamMinutes, 60);
});

test("config: cap shorter than TTL fails config validation with the other errors", () => {
  for (const k of TOUCHED) {
    delete process.env[k];
  }
  Object.assign(process.env, {
    MONEY_S3_DOMAIN: "test",
    MONEY_S3_CLIENT_SECRET: "secret",
    MONEY_S3_APP_ID: "app",
    MCP_SESSION_TTL_MINUTES: "180",
    MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES: "120",
  });
  assert.throws(loadConfig, (err) => {
    const messages = err.issues.map((i) => i.message).join("\n");
    assert.match(messages, /MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES \(120\) nesmí být kratší než MCP_SESSION_TTL_MINUTES \(180\)/);
    assert.ok(
      err.issues.some((i) => i.path.join(".") === "clientId"),
      "chybějící MONEY_S3_CLIENT_ID se hlásí ve stejné chybě",
    );
    return true;
  });
});
