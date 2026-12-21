import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import { ConfigurationError, parseEnv } from "../src/config/env.js";
import {
  APP_ROOT,
  DEFAULT_DATABASE_FILENAME,
  ensureManagedDataDirectory,
  isAbsolutePathForPlatform,
  resolvePlatformDataDir,
  resolveRuntimeStoragePaths,
} from "../src/config/paths.js";
import { checkDatabaseHealth, closeDatabase, openDatabase } from "../src/database/connection.js";
import { MIGRATIONS, runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";
import { SessionAnalysisJobRepository } from "../src/database/repositories/session-analysis-job.repository.js";
import {
  StaticWebAssetsError,
  verifyStaticWebAssets,
} from "../src/plugins/static-web.js";
import {
  createGracefulShutdownController,
  formatStartupListenError,
  getShutdownSignals,
  loadDevelopmentEnvFile,
  startApiServer,
} from "../src/runtime-server.js";

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "mpt-runtime-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test("resolvePlatformDataDir resolves deterministic macOS, Windows, and Linux defaults", () => {
  assert.equal(
    resolvePlatformDataDir({
      platform: "darwin",
      homedir: "/Users/ada",
      env: {},
    }),
    "/Users/ada/Library/Application Support/MyPersonalTutor",
  );

  assert.equal(
    resolvePlatformDataDir({
      platform: "win32",
      homedir: "C:\\Users\\ada",
      env: { LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" },
    }),
    "C:\\Users\\ada\\AppData\\Local\\MyPersonalTutor",
  );

  assert.equal(
    resolvePlatformDataDir({
      platform: "win32",
      homedir: "C:\\Users\\ada",
      env: {},
    }),
    "C:\\Users\\ada\\AppData\\Local\\MyPersonalTutor",
  );

  assert.equal(
    resolvePlatformDataDir({
      platform: "linux",
      homedir: "/home/ada",
      env: { XDG_DATA_HOME: "/home/ada/.custom-share" },
    }),
    "/home/ada/.custom-share/mypersonaltutor",
  );

  assert.equal(
    resolvePlatformDataDir({
      platform: "linux",
      homedir: "/home/ada",
      env: {},
    }),
    "/home/ada/.local/share/mypersonaltutor",
  );

  // Per XDG Base Directory Spec, relative XDG_DATA_HOME falls back to ~/.local/share.
  assert.equal(
    resolvePlatformDataDir({
      platform: "linux",
      homedir: "/home/ada",
      env: { XDG_DATA_HOME: "relative/share" },
    }),
    "/home/ada/.local/share/mypersonaltutor",
  );
});

test("resolveRuntimeStoragePaths enforces canonical 4-level precedence and ignores process.cwd()", () => {
  const appRoot = "/opt/MyPersonalTutor";

  // 1. Explicit DATABASE_PATH wins over APP_DATA_DIR and desktop production defaults.
  const explicitAbs = parseEnv(
    {
      NODE_ENV: "production",
      APP_DATA_DIR: "/Users/ada/CustomData",
      DATABASE_PATH: "/Users/ada/Override/custom.sqlite",
    },
    { platform: "darwin", homedir: "/Users/ada", appRoot },
  );
  const explicitAbsPaths = resolveRuntimeStoragePaths(explicitAbs, {
    platform: "darwin",
    homedir: "/Users/ada",
    appRoot,
  });
  assert.equal(explicitAbsPaths.source, "explicit_database_path");
  assert.equal(explicitAbsPaths.databasePath, "/Users/ada/Override/custom.sqlite");
  assert.equal(explicitAbsPaths.managedDataDir, null);

  // Explicit relative DATABASE_PATH resolves from appRoot, never process.cwd().
  const explicitRel = parseEnv(
    {
      NODE_ENV: "production",
      DATABASE_PATH: "./custom/learner.sqlite",
    },
    { platform: "darwin", homedir: "/Users/ada", appRoot },
  );
  const explicitRelPaths = resolveRuntimeStoragePaths(explicitRel, {
    platform: "darwin",
    homedir: "/Users/ada",
    appRoot,
  });
  assert.equal(explicitRelPaths.source, "explicit_database_path");
  assert.equal(explicitRelPaths.databasePath, "/opt/MyPersonalTutor/custom/learner.sqlite");
  assert.equal(explicitRelPaths.managedDataDir, null);

  // Explicit :memory: is preserved.
  const explicitMem = parseEnv(
    {
      NODE_ENV: "production",
      APP_DATA_DIR: "/Users/ada/CustomData",
      DATABASE_PATH: ":memory:",
    },
    { platform: "darwin", homedir: "/Users/ada", appRoot },
  );
  const explicitMemPaths = resolveRuntimeStoragePaths(explicitMem, {
    platform: "darwin",
    homedir: "/Users/ada",
    appRoot,
  });
  assert.equal(explicitMemPaths.source, "explicit_database_path");
  assert.equal(explicitMemPaths.databasePath, ":memory:");
  assert.equal(explicitMemPaths.dataDir, null);
  assert.equal(explicitMemPaths.managedDataDir, null);

  // 2. Explicit APP_DATA_DIR takes precedence over desktop and dev defaults.
  const appDataEnv = parseEnv(
    {
      NODE_ENV: "development",
      APP_DATA_DIR: "/Users/ada/CustomData",
    },
    { platform: "darwin", homedir: "/Users/ada", appRoot },
  );
  assert.equal(
    appDataEnv.DATABASE_PATH,
    `/Users/ada/CustomData/${DEFAULT_DATABASE_FILENAME}`,
  );
  const appDataPaths = resolveRuntimeStoragePaths(appDataEnv, {
    platform: "darwin",
    homedir: "/Users/ada",
    appRoot,
  });
  assert.equal(appDataPaths.source, "app_data_dir");
  assert.equal(appDataPaths.dataDir, "/Users/ada/CustomData");
  assert.equal(appDataPaths.managedDataDir, "/Users/ada/CustomData");
  assert.equal(
    appDataPaths.databasePath,
    `/Users/ada/CustomData/${DEFAULT_DATABASE_FILENAME}`,
  );

  // 3. Desktop production default (non-container) resolves platform user data directory.
  const macProdEnv = parseEnv(
    { NODE_ENV: "production" },
    { platform: "darwin", homedir: "/Users/ada", appRoot },
  );
  const macProdPaths = resolveRuntimeStoragePaths(macProdEnv, {
    platform: "darwin",
    homedir: "/Users/ada",
    appRoot,
  });
  assert.equal(macProdPaths.source, "desktop_default");
  assert.equal(
    macProdPaths.dataDir,
    "/Users/ada/Library/Application Support/MyPersonalTutor",
  );
  assert.equal(
    macProdPaths.databasePath,
    `/Users/ada/Library/Application Support/MyPersonalTutor/${DEFAULT_DATABASE_FILENAME}`,
  );
  assert.equal(macProdPaths.managedDataDir, macProdPaths.dataDir);

  const winProdEnv = parseEnv(
    {
      NODE_ENV: "production",
      LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local",
    },
    { platform: "win32", homedir: "C:\\Users\\ada", appRoot: "C:\\Program Files\\MyPersonalTutor" },
  );
  const winProdPaths = resolveRuntimeStoragePaths(winProdEnv, {
    platform: "win32",
    homedir: "C:\\Users\\ada",
    env: { LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" },
    appRoot: "C:\\Program Files\\MyPersonalTutor",
  });
  assert.equal(winProdPaths.source, "desktop_default");
  assert.equal(
    winProdPaths.databasePath,
    "C:\\Users\\ada\\AppData\\Local\\MyPersonalTutor\\mypersonaltutor.sqlite",
  );

  // 4. Development, test, and verified K_SERVICE containers preserve repo-local ./data default.
  for (const scenario of [
    { NODE_ENV: "development" },
    { NODE_ENV: "test" },
    { NODE_ENV: "production", K_SERVICE: "ais-dev-example" },
  ]) {
    const env = parseEnv(scenario, { platform: "darwin", homedir: "/Users/ada", appRoot });
    const paths = resolveRuntimeStoragePaths(env, {
      platform: "darwin",
      homedir: "/Users/ada",
      appRoot,
    });
    assert.equal(paths.source, "repo_local_default");
    assert.equal(paths.dataDir, "/opt/MyPersonalTutor/data");
    assert.equal(
      paths.databasePath,
      `/opt/MyPersonalTutor/data/${DEFAULT_DATABASE_FILENAME}`,
    );
  }
});

test("parseEnv validates APP_DATA_DIR and rejects relative paths, :memory:, and null bytes", () => {
  assert.equal(isAbsolutePathForPlatform("C:\\Users\\ada\\Data", "win32"), true);
  assert.equal(isAbsolutePathForPlatform("\\\\server\\share\\Data", "win32"), true);
  assert.equal(isAbsolutePathForPlatform("\\drive-relative\\Data", "win32"), false);
  assert.equal(isAbsolutePathForPlatform("./relative", "darwin"), false);

  for (const invalidValue of ["./relative-data", "data", ":memory:", "/tmp/bad\0dir"]) {
    assert.throws(
      () => parseEnv({ APP_DATA_DIR: invalidValue }, { platform: "linux" }),
      (error: unknown) => {
        assert(error instanceof ConfigurationError);
        assert(error.issues.some((issue) => issue.field === "APP_DATA_DIR"));
        return true;
      },
    );
  }
});

test("managed data directory creation enforces POSIX 0700 on new directories without altering existing or custom dirs", async () => {
  await withTempDir(async (rootDir) => {
    const managedDir = join(rootDir, "managed", "MyPersonalTutor");
    const dbPath = join(managedDir, DEFAULT_DATABASE_FILENAME);

    const db = openDatabase(dbPath, { managedDataDir: managedDir });
    try {
      runMigrations(db);
      const health = checkDatabaseHealth(db);
      assert.equal(health.ok, true);
      assert.equal(health.migrationsApplied, MIGRATIONS.length);

      const journalRows = db.pragma("journal_mode") as Array<{
        journal_mode: string;
      }>;
      assert.equal(journalRows[0]?.journal_mode.toLowerCase(), "wal");

      const fkRows = db.pragma("foreign_keys") as Array<{
        foreign_keys: number;
      }>;
      assert.equal(fkRows[0]?.foreign_keys, 1);
    } finally {
      closeDatabase(db);
    }

    if (process.platform !== "win32") {
      const mode = statSync(managedDir).mode & 0o777;
      assert.equal(mode, 0o700);
    }

    // Pre-existing managed directory permissions must never be weakened or changed.
    const existingManagedDir = join(rootDir, "preexisting-managed");
    mkdirSync(existingManagedDir, { mode: 0o750 });
    if (process.platform !== "win32") {
      chmodSync(existingManagedDir, 0o750);
    }
    const existingResult = ensureManagedDataDirectory(existingManagedDir);
    assert.equal(existingResult.created, false);
    if (process.platform !== "win32") {
      assert.equal(statSync(existingManagedDir).mode & 0o777, 0o750);
    }

    // Custom DATABASE_PATH outside managed data directory must not have 0700 forced onto an existing dir.
    const customDir = join(rootDir, "custom-db-dir");
    mkdirSync(customDir, { mode: 0o755 });
    if (process.platform !== "win32") {
      chmodSync(customDir, 0o755);
    }
    const customDb = openDatabase(join(customDir, "custom.sqlite"), {
      managedDataDir: null,
    });
    closeDatabase(customDb);
    if (process.platform !== "win32") {
      assert.equal(statSync(customDir).mode & 0o777, 0o755);
    }
  });
});

test("loadDevelopmentEnvFile loads repo-root .env only outside production mode and tolerates missing file", () => {
  const loadedPaths: string[] = [];

  const prodResult = loadDevelopmentEnvFile({
    env: { NODE_ENV: "production" },
    appRoot: "/opt/MyPersonalTutor",
    loadFile: (filePath) => {
      loadedPaths.push(filePath);
    },
  });
  assert.equal(prodResult.loaded, false);
  assert.equal(prodResult.skippedReason, "production_mode");
  assert.equal(loadedPaths.length, 0);

  const defaultProdResult = loadDevelopmentEnvFile({
    env: {},
    defaultNodeEnv: "production",
    appRoot: "/opt/MyPersonalTutor",
    loadFile: (filePath) => {
      loadedPaths.push(filePath);
    },
  });
  assert.equal(defaultProdResult.loaded, false);
  assert.equal(defaultProdResult.skippedReason, "production_mode");
  assert.equal(loadedPaths.length, 0);

  const devResult = loadDevelopmentEnvFile({
    env: {},
    defaultNodeEnv: "development",
    appRoot: "/opt/MyPersonalTutor",
    loadFile: (filePath) => {
      loadedPaths.push(filePath);
    },
  });
  assert.equal(devResult.loaded, true);
  assert.deepEqual(loadedPaths, [resolve("/opt/MyPersonalTutor", ".env")]);

  const missingResult = loadDevelopmentEnvFile({
    env: { NODE_ENV: "development" },
    appRoot: "/opt/MyPersonalTutor",
    loadFile: () => {
      const err = new Error("missing") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    },
  });
  assert.equal(missingResult.loaded, false);
  assert.equal(missingResult.skippedReason, "missing_file");
});

test("production static web preflight fails cleanly when dist/index.html is missing while API-only buildApp stays optional", async () => {
  await withTempDir(async (rootDir) => {
    const missingDist = join(rootDir, "missing-web-dist");
    const appDataDir = join(rootDir, "user-data");

    assert.throws(
      () => verifyStaticWebAssets(missingDist),
      (error: unknown) => {
        assert(error instanceof StaticWebAssetsError);
        assert.match(error.message, /npm run build/);
        assert.match(error.message, /index\.html/);
        return true;
      },
    );

    const errors: string[] = [];
    const failedStart = await startApiServer({
      defaultNodeEnv: "production",
      sourceEnv: {
        APP_DATA_DIR: appDataDir,
        PORT: "3491",
      },
      staticWebDistDir: missingDist,
      registerSignals: false,
      logger: false,
      setExitCode: false,
      onErrorMessage: (msg) => errors.push(msg),
    });

    assert.equal(failedStart.started, false);
    assert(failedStart.error instanceof StaticWebAssetsError);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /npm run build/);
    // Preflight runs before SQLite opens so no partial DB directory is left behind.
    assert.equal(existsSync(appDataDir), false);

    // Ordinary API-only buildApp() calls do not require apps/web/dist.
    const apiOnlyApp = buildApp({
      env: parseEnv({ NODE_ENV: "test", DATABASE_PATH: ":memory:" }),
      databasePath: ":memory:",
      staticWebDistDir: missingDist,
      logger: false,
    });
    const healthRes = await apiOnlyApp.inject({ method: "GET", url: "/api/health" });
    assert.equal(healthRes.statusCode, 200);
    await apiOnlyApp.close();
  });
});

test("startApiServer runs with production semantics without OPENAI_API_KEY, serves built web assets, and creates SQLite under APP_DATA_DIR", async () => {
  await withTempDir(async (rootDir) => {
    const distDir = join(rootDir, "web-dist");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(
      join(distDir, "index.html"),
      "<!doctype html><html><body><h1>MyPersonalTutor</h1></body></html>",
      "utf8",
    );

    const appDataDir = join(rootDir, "portable-data");
    let envFileLoaded = false;

    // Reserve an ephemeral free port, then release it immediately for startup.
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once("error", rejectPort);
      probe.listen(0, "127.0.0.1", () => {
        const addr = probe.address();
        const freePort = typeof addr === "object" && addr ? addr.port : 0;
        probe.close(() => resolvePort(freePort));
      });
    });

    const result = await startApiServer({
      defaultNodeEnv: "production",
      sourceEnv: {
        APP_DATA_DIR: appDataDir,
        PORT: String(port),
      },
      staticWebDistDir: distDir,
      registerSignals: false,
      logger: false,
      setExitCode: false,
      loadFile: () => {
        envFileLoaded = true;
      },
    });

    assert.equal(result.started, true);
    assert.equal(envFileLoaded, false);
    assert.equal(result.env?.NODE_ENV, "production");
    assert.equal(result.env?.HOST, "127.0.0.1");
    assert.equal(result.env?.OPENAI_API_KEY, undefined);
    assert.equal(
      result.storage?.databasePath,
      join(appDataDir, DEFAULT_DATABASE_FILENAME),
    );

    try {
      const [healthRes, readyRes, webRes] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/api/health`),
        fetch(`http://127.0.0.1:${port}/api/ready`),
        fetch(`http://127.0.0.1:${port}/`),
      ]);

      assert.equal(healthRes.status, 200);
      assert.equal(readyRes.status, 200);
      assert.equal(webRes.status, 200);
      assert.match(await webRes.text(), /MyPersonalTutor/);

      assert.equal(existsSync(join(appDataDir, DEFAULT_DATABASE_FILENAME)), true);
      assert.equal(existsSync(join(appDataDir, ".env")), false);
      if (process.platform !== "win32") {
        assert.equal(statSync(appDataDir).mode & 0o777, 0o700);
      }
    } finally {
      await result.app?.close();
    }
  });
});

test("EADDRINUSE port conflict produces an actionable diagnostic naming the configured local address without disturbing the existing listener", async () => {
  await withTempDir(async (rootDir) => {
    const distDir = join(rootDir, "web-dist");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<html></html>", "utf8");
    const appDataDir = join(rootDir, "portable-data");

    const blocker = createServer();
    const occupiedPort = await new Promise<number>((resolvePort, rejectPort) => {
      blocker.once("error", rejectPort);
      blocker.listen(0, "127.0.0.1", () => {
        const addr = blocker.address();
        resolvePort(typeof addr === "object" && addr ? addr.port : 0);
      });
    });

    try {
      const reported: string[] = [];
      const result = await startApiServer({
        defaultNodeEnv: "production",
        sourceEnv: {
          APP_DATA_DIR: appDataDir,
          HOST: "127.0.0.1",
          PORT: String(occupiedPort),
        },
        staticWebDistDir: distDir,
        registerSignals: false,
        logger: false,
        setExitCode: false,
        onErrorMessage: (msg) => reported.push(msg),
      });

      assert.equal(result.started, false);
      assert.equal(reported.length, 1);
      assert.match(reported[0]!, new RegExp(`http://127\\.0\\.0\\.1:${occupiedPort}`));
      assert.match(reported[0]!, /already in use/i);
      assert.match(reported[0]!, /MyPersonalTutor/i);
      assert.equal(blocker.listening, true);
    } finally {
      await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()));
    }
  });

  const formattedIpv6 = formatStartupListenError(
    Object.assign(new Error("busy"), { code: "EADDRINUSE" }),
    "::1",
    3000,
  );
  assert.equal(formattedIpv6.isAddressInUse, true);
  assert.equal(formattedIpv6.address, "http://[::1]:3000");
});

test("shutdown signal selection and idempotent graceful shutdown controller behave cleanly across platforms", async () => {
  assert.deepEqual(getShutdownSignals("darwin"), ["SIGINT", "SIGTERM"]);
  assert.deepEqual(getShutdownSignals("linux"), ["SIGINT", "SIGTERM"]);
  assert.deepEqual(getShutdownSignals("win32"), ["SIGINT", "SIGTERM", "SIGBREAK"]);

  let closeCalls = 0;
  let releaseClose!: () => void;
  const closeGate = new Promise<void>((resolveGate) => {
    releaseClose = resolveGate;
  });

  const fakeApp = {
    close: async () => {
      closeCalls += 1;
      await closeGate;
    },
    log: {
      info: () => undefined,
      error: () => undefined,
    } as never,
  };

  const controller = createGracefulShutdownController(fakeApp);
  assert.equal(controller.isShuttingDown, false);

  const first = controller.shutdown("SIGINT");
  const second = controller.shutdown("SIGTERM");
  assert.equal(controller.isShuttingDown, true);
  assert.strictEqual(first, second);

  releaseClose();
  await Promise.all([first, second]);
  assert.equal(closeCalls, 1);
});

test("Fastify onClose stops background workers before closing the owned SQLite connection", async () => {
  await withTempDir(async (rootDir) => {
    const dbPath = join(rootDir, "shutdown-order.sqlite");

    let providerEntered!: () => void;
    const enteredPromise = new Promise<void>((resolveEntered) => {
      providerEntered = resolveEntered;
    });

    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolveGate) => {
      releaseProvider = resolveGate;
    });

    const events: string[] = [];

    const app = buildApp({
      env: parseEnv({ NODE_ENV: "test", DATABASE_PATH: dbPath }),
      databasePath: dbPath,
      logger: false,
      onDatabaseClosed: () => {
        events.push("owned_database_closed");
      },
      learningAnalysisProvider: {
        analyzeSession: async () => {
          events.push("analysis_provider_started");
          providerEntered();
          await providerGate;
          events.push("analysis_provider_finished");
          return {
            newObservations: [],
            evidenceForExistingObservations: [],
          };
        },
      },
    });

    await app.ready();

    // Seed learner, learning path, and a finalized session to enqueue a real analysis job.
    const learnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Ada", supportLanguage: "Spanish" },
    });
    assert.equal(learnerRes.statusCode, 201);
    const learner = (
      learnerRes.json() as {
        data: { id: string; learningPaths: Array<{ id: string; targetLanguage: string }> };
      }
    ).data;
    const englishPath = learner.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;

    const patchPathRes = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: { cefrLevel: "A2" },
    });
    assert.equal(patchPathRes.statusCode, 200);

    const startRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Ordering coffee",
        status: "active",
      },
    });
    assert.equal(startRes.statusCode, 201);
    const session = (startRes.json() as { data: { id: string } }).data;

    const finalizeRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload: {
        status: "completed",
        transcript: [
          { role: "assistant", text: "What would you like to order?" },
          { role: "user", text: "I want a coffee please." },
        ],
      },
    });
    assert.equal(finalizeRes.statusCode, 200);

    // Wait until the background analysis worker is actively inside analyzeSession().
    await enteredPromise;

    // Begin app.close(); because Fastify runs onClose hooks in LIFO order, the
    // worker stop hook MUST complete before the owned SQLite close hook runs.
    const closingPromise = app.close();

    // Give the event loop a tick to verify SQLite has NOT closed while worker is still draining.
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(events, ["analysis_provider_started"]);

    // Release the worker; it must finish BEFORE owned_database_closed runs.
    releaseProvider();
    await closingPromise;

    assert.deepEqual(events, [
      "analysis_provider_started",
      "analysis_provider_finished",
      "owned_database_closed",
    ]);
  });
});

test("apps/api package.json start script runs production entrypoint without shell-specific syntax or cross-env", () => {
  const pkgPath = resolve(APP_ROOT, "apps/api/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  assert.equal(pkg.scripts?.start, "node dist/start-production.js");
  assert.equal(pkg.dependencies?.["cross-env"], undefined);
  assert.equal(pkg.devDependencies?.["cross-env"], undefined);
});

test("Audit Finding A: failed EADDRINUSE startup never activates recovery or analysis workers, while successful listen activates both", async () => {
  await withTempDir(async (rootDir) => {
    const distDir = join(rootDir, "web-dist");
    mkdirSync(join(distDir, "assets"), { recursive: true });
    writeFileSync(join(distDir, "assets", "app.js"), "console.log('ok');", "utf8");
    writeFileSync(join(distDir, "assets", "app.css"), "body{}", "utf8");
    writeFileSync(
      join(distDir, "index.html"),
      '<!doctype html><html><head><script type="module" src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css"></head><body></body></html>',
      "utf8",
    );

    const appDataDir = join(rootDir, "isolated-data");
    const dbPath = join(appDataDir, DEFAULT_DATABASE_FILENAME);

    // Pre-seed isolated SQLite DB with:
    // 1) A stale active session (>120s old relative to startupNow)
    // 2) A finalized session with a queued analysis job
    const seedTime = new Date("2026-12-20T10:00:00.000Z");
    const startupNow = new Date("2026-12-20T10:05:00.000Z");

    const seedDb = openDatabase(dbPath, { managedDataDir: appDataDir });
    let staleSessionId: string;
    let queuedSessionId: string;
    try {
      runMigrations(seedDb);
      const learners = new LearnerProfileRepository(seedDb);
      const paths = new LearningPathRepository(seedDb);
      const sessions = new PracticeSessionRepository(seedDb, () => new Date(seedTime.getTime()));
      const analysisJobs = new SessionAnalysisJobRepository(seedDb, () => new Date(seedTime.getTime()));

      const learner = learners.createWithInitialPaths({
        displayName: "Ada",
        supportLanguage: "Spanish",
      });
      const englishPath = learner.learningPaths.find((p) => p.targetLanguage === "English")!;
      paths.updateForLearner(learner.id, englishPath.id, { cefrLevel: "B1" });

      const staleSession = sessions.create({
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Abandoned before port conflict",
        status: "active",
        targetLanguage: "English",
        supportLanguage: "Spanish",
        cefrLevel: "B1",
        correctionMode: "important-mistakes-only",
      });
      staleSessionId = staleSession.id;

      const queuedSession = sessions.create({
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Queued analysis job",
        status: "active",
        targetLanguage: "English",
        supportLanguage: "Spanish",
        cefrLevel: "B1",
        correctionMode: "important-mistakes-only",
      });
      queuedSessionId = queuedSession.id;

      const finalized = analysisJobs.finalizeSessionAndEnqueue(queuedSessionId, {
        status: "completed",
        transcript: [
          { role: "assistant", text: "Hello! How are you?" },
          { role: "user", text: "I am good, thank you." },
        ],
      });
      assert.equal(finalized.analysis.status, "queued");
    } finally {
      closeDatabase(seedDb);
    }

    // 1. Occupy a local port with an existing listener.
    const blocker = createServer();
    const occupiedPort = await new Promise<number>((resolvePort, rejectPort) => {
      blocker.once("error", rejectPort);
      blocker.listen(0, "127.0.0.1", () => {
        const addr = blocker.address();
        resolvePort(typeof addr === "object" && addr ? addr.port : 0);
      });
    });

    let failedInstanceProviderCalls = 0;
    try {
      const result = await startApiServer({
        defaultNodeEnv: "production",
        sourceEnv: {
          APP_DATA_DIR: appDataDir,
          HOST: "127.0.0.1",
          PORT: String(occupiedPort),
        },
        staticWebDistDir: distDir,
        registerSignals: false,
        logger: false,
        setExitCode: false,
        onErrorMessage: () => undefined,
        nowProvider: () => new Date(startupNow.getTime()),
        learningAnalysisProvider: {
          analyzeSession: async () => {
            failedInstanceProviderCalls += 1;
            return { newObservations: [], evidenceForExistingObservations: [] };
          },
        },
      });

      assert.equal(result.started, false);
      assert.equal(blocker.listening, true);

      // Give microtasks/timers a moment to confirm nothing was scheduled in the background.
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(failedInstanceProviderCalls, 0);

      // Verify neither worker mutated the isolated SQLite database.
      const inspectDb = openDatabase(dbPath, { managedDataDir: appDataDir });
      try {
        const sessions = new PracticeSessionRepository(inspectDb);
        const jobs = new SessionAnalysisJobRepository(inspectDb);

        const staleAfterConflict = sessions.findById(staleSessionId);
        assert.equal(staleAfterConflict?.status, "active");
        assert.equal(staleAfterConflict?.endReason, null);

        const jobAfterConflict = jobs.findBySessionId(queuedSessionId);
        assert.equal(jobAfterConflict?.status, "queued");
        assert.equal(jobAfterConflict?.attemptCount, 0);
      } finally {
        closeDatabase(inspectDb);
      }
    } finally {
      await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()));
    }

    // 2. Now start cleanly on an available free port and prove BOTH workers activate post-listen.
    const freePort = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once("error", rejectPort);
      probe.listen(0, "127.0.0.1", () => {
        const addr = probe.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        probe.close(() => resolvePort(port));
      });
    });

    let activeInstanceProviderCalls = 0;
    let analysisDone!: () => void;
    const analysisDonePromise = new Promise<void>((resolveDone) => {
      analysisDone = resolveDone;
    });

    const started = await startApiServer({
      defaultNodeEnv: "production",
      sourceEnv: {
        APP_DATA_DIR: appDataDir,
        HOST: "127.0.0.1",
        PORT: String(freePort),
      },
      staticWebDistDir: distDir,
      registerSignals: false,
      logger: false,
      setExitCode: false,
      nowProvider: () => new Date(startupNow.getTime()),
      learningAnalysisProvider: {
        analyzeSession: async () => {
          activeInstanceProviderCalls += 1;
          analysisDone();
          return { newObservations: [], evidenceForExistingObservations: [] };
        },
      },
    });

    assert.equal(started.started, true);
    try {
      await analysisDonePromise;

      // Wait briefly for job completion write to finish.
      const deadline = Date.now() + 2000;
      let jobStatus = "queued";
      while (Date.now() < deadline) {
        const res = await fetch(`http://127.0.0.1:${freePort}/api/sessions/${queuedSessionId}/analysis`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { data: { status: string } };
        jobStatus = body.data.status;
        if (jobStatus === "completed") {
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }

      assert.equal(activeInstanceProviderCalls, 1);
      assert.equal(jobStatus, "completed");

      const staleRes = await fetch(`http://127.0.0.1:${freePort}/api/sessions/${staleSessionId}`);
      assert.equal(staleRes.status, 200);
      const staleBody = (await staleRes.json()) as {
        data: { status: string; endReason: string | null };
      };
      assert.equal(staleBody.data.status, "cancelled");
      assert.equal(staleBody.data.endReason, "stale_recovery");
    } finally {
      await started.app?.close();
    }
  });
});

test("Audit Finding B: verifyStaticWebAssets validates JS, CSS, and modulepreload assets, rejects traversal/symlinks, ignores external URLs, and static serving returns 404 for missing assets", async () => {
  await withTempDir(async (rootDir) => {
    // 1. Complete distribution fixture with JS, CSS, modulepreload, external URLs, and HTML comments passes.
    const validDist = join(rootDir, "valid-dist");
    mkdirSync(join(validDist, "assets"), { recursive: true });
    const entryJs = join(validDist, "assets", "index-abc.js");
    const chunkJs = join(validDist, "assets", "chunk-def.js");
    const entryCss = join(validDist, "assets", "index-abc.css");
    writeFileSync(entryJs, "export const ok = true;\n", "utf8");
    writeFileSync(chunkJs, "export const chunk = true;\n", "utf8");
    writeFileSync(entryCss, "body { margin: 0; }\n", "utf8");
    writeFileSync(
      join(validDist, "index.html"),
      [
        "<!doctype html>",
        "<html><head>",
        '<!-- <script src="/assets/commented-out-missing.js"></script> -->',
        '<script src="https://cdn.example.com/external.js"></script>',
        '<script src="//cdn.example.com/protocol-relative.js"></script>',
        '<link rel="stylesheet" href="http://cdn.example.com/external.css">',
        '<link rel="icon" href="data:image/svg+xml,<svg/>">',
        '<script type="module" crossorigin src="/assets/index-abc.js?v=1"></script>',
        '<link rel="modulepreload" crossorigin href="/assets/chunk-def.js">',
        '<link rel="stylesheet" crossorigin href="/assets/index-abc.css#top">',
        "</head><body><h1>App</h1></body></html>",
      ].join("\n"),
      "utf8",
    );

    const verified = verifyStaticWebAssets(validDist);
    assert.equal(verified.distDir, resolve(validDist));
    assert.equal(verified.indexPath, resolve(validDist, "index.html"));
    assert.deepEqual(verified.assets, [
      resolve(entryJs),
      resolve(chunkJs),
      resolve(entryCss),
    ]);

    // Verify serving behavior on the complete fixture:
    // - existing assets return 200 with expected MIME types
    // - extensionless SPA route falls back to index.html
    // - missing static asset paths return 404 (not index.html)
    const staticApp = buildApp({
      env: parseEnv({ NODE_ENV: "production", DATABASE_PATH: ":memory:" }),
      databasePath: ":memory:",
      requireStaticWeb: true,
      staticWebDistDir: validDist,
      logger: false,
    });
    try {
      const jsRes = await staticApp.inject({ method: "GET", url: "/assets/index-abc.js" });
      assert.equal(jsRes.statusCode, 200);
      assert.match(String(jsRes.headers["content-type"]), /text\/javascript/);

      const cssRes = await staticApp.inject({ method: "GET", url: "/assets/index-abc.css" });
      assert.equal(cssRes.statusCode, 200);
      assert.match(String(cssRes.headers["content-type"]), /text\/css/);

      const spaRes = await staticApp.inject({ method: "GET", url: "/progress" });
      assert.equal(spaRes.statusCode, 200);
      assert.match(spaRes.body, /<h1>App<\/h1>/);

      const missingJsRes = await staticApp.inject({
        method: "GET",
        url: "/assets/missing-bundle.js",
      });
      assert.equal(missingJsRes.statusCode, 404);

      const missingCssRes = await staticApp.inject({
        method: "GET",
        url: "/missing-style.css",
      });
      assert.equal(missingCssRes.statusCode, 404);
    } finally {
      await staticApp.close();
    }

    // 2. Missing JS entry script fails preflight and names the missing path.
    const missingJsDist = join(rootDir, "missing-js-dist");
    mkdirSync(join(missingJsDist, "assets"), { recursive: true });
    writeFileSync(join(missingJsDist, "assets", "style.css"), "body{}", "utf8");
    writeFileSync(
      join(missingJsDist, "index.html"),
      '<html><head><script type="module" src="/assets/missing-entry.js"></script><link rel="stylesheet" href="/assets/style.css"></head></html>',
      "utf8",
    );
    assert.throws(
      () => verifyStaticWebAssets(missingJsDist),
      (error: unknown) => {
        assert(error instanceof StaticWebAssetsError);
        assert.match(error.message, /missing-entry\.js/);
        assert.match(error.message, /npm run build/);
        return true;
      },
    );

    // 3. Missing stylesheet fails preflight and names the missing path.
    const missingCssDist = join(rootDir, "missing-css-dist");
    mkdirSync(join(missingCssDist, "assets"), { recursive: true });
    writeFileSync(join(missingCssDist, "assets", "entry.js"), "export {};", "utf8");
    writeFileSync(
      join(missingCssDist, "index.html"),
      '<html><head><script type="module" src="/assets/entry.js"></script><link rel="stylesheet" href="/assets/missing-style.css"></head></html>',
      "utf8",
    );
    assert.throws(
      () => verifyStaticWebAssets(missingCssDist),
      (error: unknown) => {
        assert(error instanceof StaticWebAssetsError);
        assert.match(error.message, /missing-style\.css/);
        return true;
      },
    );

    // 4. Missing modulepreload resource fails preflight when referenced.
    const missingPreloadDist = join(rootDir, "missing-preload-dist");
    mkdirSync(join(missingPreloadDist, "assets"), { recursive: true });
    writeFileSync(join(missingPreloadDist, "assets", "entry.js"), "export {};", "utf8");
    writeFileSync(
      join(missingPreloadDist, "index.html"),
      '<html><head><script type="module" src="/assets/entry.js"></script><link rel="modulepreload" href="/assets/missing-chunk.js"></head></html>',
      "utf8",
    );
    assert.throws(
      () => verifyStaticWebAssets(missingPreloadDist),
      (error: unknown) => {
        assert(error instanceof StaticWebAssetsError);
        assert.match(error.message, /missing-chunk\.js/);
        return true;
      },
    );

    // 5. Path traversal and symlink escapes cannot validate files outside distDir.
    const outsideFile = join(rootDir, "outside-secret.js");
    writeFileSync(outsideFile, "export const secret = 1;", "utf8");

    for (const ref of [
      "../outside-secret.js",
      "/../outside-secret.js",
      "/assets/../../outside-secret.js",
      "/assets/%2e%2e/%2e%2e/outside-secret.js",
    ]) {
      const traversalDist = join(rootDir, `traversal-${Math.random().toString(36).slice(2)}`);
      mkdirSync(join(traversalDist, "assets"), { recursive: true });
      writeFileSync(
        join(traversalDist, "index.html"),
        `<html><head><script type="module" src="${ref}"></script></head></html>`,
        "utf8",
      );
      assert.throws(
        () => verifyStaticWebAssets(traversalDist),
        (error: unknown) => {
          assert(error instanceof StaticWebAssetsError);
          assert.match(error.message, /escapes|outside/i);
          return true;
        },
      );
    }

    if (process.platform !== "win32") {
      const symlinkDist = join(rootDir, "symlink-dist");
      mkdirSync(join(symlinkDist, "assets"), { recursive: true });
      symlinkSync(outsideFile, join(symlinkDist, "assets", "linked.js"));
      writeFileSync(
        join(symlinkDist, "index.html"),
        '<html><head><script type="module" src="/assets/linked.js"></script></head></html>',
        "utf8",
      );
      assert.throws(
        () => verifyStaticWebAssets(symlinkDist),
        (error: unknown) => {
          assert(error instanceof StaticWebAssetsError);
          assert.match(error.message, /outside/i);
          return true;
        },
      );
    }

    // 6. Production preflight with missing asset runs before SQLite is opened.
    const orphanDataDir = join(rootDir, "never-created-data");
    const failedStart = await startApiServer({
      defaultNodeEnv: "production",
      sourceEnv: {
        APP_DATA_DIR: orphanDataDir,
        PORT: "3492",
      },
      staticWebDistDir: missingJsDist,
      registerSignals: false,
      logger: false,
      setExitCode: false,
      onErrorMessage: () => undefined,
    });
    assert.equal(failedStart.started, false);
    assert(failedStart.error instanceof StaticWebAssetsError);
    assert.equal(existsSync(orphanDataDir), false);
  });
});
