import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  ConfigurationError,
  parseEnv,
  REPO_ROOT,
  resolveDatabasePath,
  resolveLogLevel,
} from "../src/config/env.js";

test("parseEnv applies safe local-first defaults", () => {
  const env = parseEnv({});

  assert.equal(env.NODE_ENV, "development");
  assert.equal(env.HOST, "0.0.0.0");
  assert.equal(env.PORT, 3000);
  assert.equal(env.APP_ORIGIN, "http://127.0.0.1:5173");
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.OPENAI_REALTIME_MODEL, "gpt-realtime-2.1");
  assert.equal(env.OPENAI_REALTIME_FALLBACK_MODEL, "gpt-realtime-2.1-mini");
  assert.equal(env.DATABASE_PATH, "./data/mypersonaltutor.sqlite");
});

test("parseEnv rejects unsupported hosts, invalid ports, and unknown models", () => {
  assert.throws(
    () =>
      parseEnv({
        HOST: "192.168.1.5",
        PORT: "99999",
        APP_ORIGIN: "not-a-url",
        OPENAI_REALTIME_MODEL: "unsupported-model",
      }),
    (error: unknown) => {
      assert(error instanceof ConfigurationError);
      const fields = error.issues.map((issue) => issue.field);
      assert(fields.includes("HOST"));
      assert(fields.includes("PORT"));
      assert(fields.includes("APP_ORIGIN"));
      assert(fields.includes("OPENAI_REALTIME_MODEL"));
      return true;
    },
  );
});

test("parseEnv accepts valid loopback variants and log levels", () => {
  const env = parseEnv({
    NODE_ENV: "production",
    HOST: "localhost",
    PORT: "4100",
    LOG_LEVEL: "warn",
    DATABASE_PATH: "./data/custom.sqlite",
  });

  assert.equal(env.HOST, "localhost");
  assert.equal(env.PORT, 4100);
  assert.equal(resolveLogLevel(env), "warn");
});

test("resolveDatabasePath preserves :memory: and resolves relative paths from repo root", () => {
  assert.equal(resolveDatabasePath(":memory:"), ":memory:");
  assert.equal(
    resolveDatabasePath("./data/test.sqlite"),
    resolve(REPO_ROOT, "./data/test.sqlite"),
  );
});
