import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  ConfigurationError,
  normalizeOriginUrl,
  parseEnv,
  parseStrictOriginHeader,
  REPO_ROOT,
  resolveAllowedOrigins,
  resolveDatabasePath,
  resolveLogLevel,
} from "../src/config/env.js";

test("parseEnv applies safe local-first loopback defaults outside cloud containers", () => {
  const env = parseEnv({});

  assert.equal(env.NODE_ENV, "development");
  assert.equal(env.HOST, "127.0.0.1");
  assert.equal(env.PORT, 3000);
  assert.equal(env.APP_ORIGIN, "http://127.0.0.1:3000");
  assert.equal(env.IS_CLOUD_CONTAINER, false);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.OPENAI_REALTIME_MODEL, "gpt-realtime-2.1");
  assert.equal(env.OPENAI_REALTIME_FALLBACK_MODEL, "gpt-realtime-2.1-mini");
  assert.equal(env.OPENAI_LEARNING_ANALYSIS_MODEL, "gpt-6-luna");
  assert.equal(env.DATABASE_PATH, "./data/mypersonaltutor.sqlite");
  assert.deepEqual(resolveAllowedOrigins(env), ["http://127.0.0.1:3000"]);
});

test("parseEnv detects Cloud Run / AI Studio containers via K_SERVICE and defaults HOST to 0.0.0.0", () => {
  const env = parseEnv({
    K_SERVICE: "ais-dev-example",
    PORT: "8080",
    APP_URL: "https://ais-dev-example.run.app/some/path?x=1",
  });

  assert.equal(env.IS_CLOUD_CONTAINER, true);
  assert.equal(env.HOST, "0.0.0.0");
  assert.equal(env.PORT, 8080);
  assert.equal(env.APP_ORIGIN, "https://ais-dev-example.run.app");
  assert.deepEqual(resolveAllowedOrigins(env), ["https://ais-dev-example.run.app"]);
});

test("explicit HOST takes precedence over both local and container defaults", () => {
  const localExplicit = parseEnv({ HOST: "0.0.0.0" });
  assert.equal(localExplicit.HOST, "0.0.0.0");
  assert.equal(localExplicit.IS_CLOUD_CONTAINER, false);

  const containerExplicit = parseEnv({
    K_SERVICE: "ais-dev-example",
    HOST: "127.0.0.1",
  });
  assert.equal(containerExplicit.HOST, "127.0.0.1");
  assert.equal(containerExplicit.IS_CLOUD_CONTAINER, true);
});

test("APP_ORIGIN precedence resolves explicit APP_ORIGIN -> APP_URL -> local single-port default", () => {
  const explicitWins = parseEnv({
    APP_ORIGIN: "http://127.0.0.1:5173/",
    APP_URL: "https://ais-dev-example.run.app",
    PORT: "3000",
  });
  assert.equal(explicitWins.APP_ORIGIN, "http://127.0.0.1:5173");
  assert.deepEqual(resolveAllowedOrigins(explicitWins), ["http://127.0.0.1:5173"]);

  const appUrlFallback = parseEnv({
    APP_ORIGIN: "   ",
    APP_URL: "https://ais-dev-example.run.app/",
    PORT: "3000",
  });
  assert.equal(appUrlFallback.APP_ORIGIN, "https://ais-dev-example.run.app");

  const localDynamicPort = parseEnv({
    HOST: "localhost",
    PORT: "4100",
  });
  assert.equal(localDynamicPort.APP_ORIGIN, "http://localhost:4100");
});

test("parseEnv rejects unsupported hosts, invalid ports, invalid origins, and unknown models", () => {
  assert.throws(
    () =>
      parseEnv({
        HOST: "192.168.1.5",
        PORT: "99999",
        APP_ORIGIN: "not-a-url",
        APP_URL: "ftp://example.com",
        OPENAI_REALTIME_MODEL: "unsupported-model",
        OPENAI_LEARNING_ANALYSIS_MODEL: "invalid model with spaces!",
      }),
    (error: unknown) => {
      assert(error instanceof ConfigurationError);
      const fields = error.issues.map((issue) => issue.field);
      assert(fields.includes("HOST"));
      assert(fields.includes("PORT"));
      assert(fields.includes("APP_ORIGIN"));
      assert(fields.includes("APP_URL"));
      assert(fields.includes("OPENAI_REALTIME_MODEL"));
      assert(fields.includes("OPENAI_LEARNING_ANALYSIS_MODEL"));
      return true;
    },
  );

  const customAnalysisModel = parseEnv({
    OPENAI_LEARNING_ANALYSIS_MODEL: "gpt-6-luna-2026-12-01",
  });
  assert.equal(
    customAnalysisModel.OPENAI_LEARNING_ANALYSIS_MODEL,
    "gpt-6-luna-2026-12-01",
  );
});

test("parseEnv treats blank optional env values as unset and resolves log levels", () => {
  const env = parseEnv({
    NODE_ENV: "production",
    HOST: "",
    PORT: "",
    APP_ORIGIN: "",
    LOG_LEVEL: "warn",
    DATABASE_PATH: "./data/custom.sqlite",
  });

  assert.equal(env.HOST, "127.0.0.1");
  assert.equal(env.PORT, 3000);
  assert.equal(env.APP_ORIGIN, "http://127.0.0.1:3000");
  assert.equal(resolveLogLevel(env), "warn");
});

test("origin helpers normalize URLs and strictly validate Origin headers", () => {
  assert.equal(
    normalizeOriginUrl("https://Example.COM:443/path?a=1"),
    "https://example.com",
  );
  assert.equal(normalizeOriginUrl("javascript:alert(1)"), null);
  assert.equal(
    parseStrictOriginHeader("https://ais-dev-example.run.app"),
    "https://ais-dev-example.run.app",
  );
  assert.equal(parseStrictOriginHeader("https://ais-dev-example.run.app/"), null);
  assert.equal(parseStrictOriginHeader("null"), null);
});

test("resolveDatabasePath preserves :memory: and resolves relative paths from repo root", () => {
  assert.equal(resolveDatabasePath(":memory:"), ":memory:");
  assert.equal(
    resolveDatabasePath("./data/test.sqlite"),
    resolve(REPO_ROOT, "./data/test.sqlite"),
  );
});
