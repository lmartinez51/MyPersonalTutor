import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  assembleMacOSAppBundle,
  collectApiProductionDependencies,
  computeFileSha256,
  finalizeMacOSAppBundlePermissions,
  loadRuntimeManifest,
  makeTreeWritable,
  parseShasumsText,
  REPO_ROOT,
  stageProductionApp,
  validateMacOSAppBundle,
  validateStagedProductionApp,
  verifyArchiveChecksum,
} from "../../../scripts/macos/lib/stage-app.mjs";

const IS_WINDOWS = process.platform === "win32";

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "mpt-macos-pkg-test-"));
  try {
    return await fn(dir);
  } finally {
    makeTreeWritable(dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

async function getFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      if (!address || typeof address === "string") {
        srv.close(() => reject(new Error("Could not resolve ephemeral port")));
        return;
      }
      const { port } = address;
      srv.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolvePort(port);
        }
      });
    });
  });
}

interface SpawnedBackend {
  child: ReturnType<typeof spawn>;
  getStdout: () => string;
  getStderr: () => string;
  hasExited: () => boolean;
  waitForExit: (
    timeoutMs?: number,
  ) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function spawnStagedBackend(options: {
  nodeExecutable: string;
  backendEntry: string;
  cwd: string;
  port: number;
  appDataDir: string;
  openAiApiKey?: string;
}): SpawnedBackend {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(options.port),
    APP_ORIGIN: `http://127.0.0.1:${options.port}`,
    APP_DATA_DIR: options.appDataDir,
    HOME: process.env.HOME ?? tmpdir(),
    PATH: process.env.PATH ?? "/usr/bin:/bin",
  };
  if (IS_WINDOWS && process.env.SystemRoot) {
    env.SystemRoot = process.env.SystemRoot;
  }
  if (IS_WINDOWS && process.env.TEMP) {
    env.TEMP = process.env.TEMP;
  }
  if (options.openAiApiKey) {
    env.OPENAI_API_KEY = options.openAiApiKey;
  }

  // Mirrors BackendProcess.swift: only the entry script is passed as an argument;
  // secrets are never passed on the command line.
  const child = spawn(options.nodeExecutable, [options.backendEntry], {
    cwd: options.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let exited = false;
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once("exit", (code, signal) => {
        exited = true;
        resolveExit({ code, signal });
      });
    },
  );

  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    hasExited: () => exited,
    waitForExit: async (timeoutMs = 10_000) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          exitPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              child.kill("SIGKILL");
              reject(new Error(`Timed out waiting for child process exit after ${timeoutMs}ms`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    },
  };
}

/**
 * Platform-aware process shutdown helper:
 * - On POSIX (macOS/Linux), SIGTERM triggers Fastify's graceful shutdown and must exit with code 0.
 * - On Windows, Node's child.kill('SIGTERM') terminates abruptly without POSIX SIGTERM semantics,
 *   so we terminate cleanly and verify process exit without asserting exit code 0.
 */
async function stopSpawnedBackend(backend: SpawnedBackend): Promise<void> {
  if (backend.hasExited()) {
    await backend.waitForExit();
    return;
  }

  if (IS_WINDOWS) {
    backend.child.kill();
    const exit = await backend.waitForExit();
    assert.equal(
      exit.code !== null || exit.signal !== null,
      true,
      `Expected Windows child process to terminate cleanly, got code=${exit.code} signal=${exit.signal}`,
    );
    return;
  }

  backend.child.kill("SIGTERM");
  const exit = await backend.waitForExit();
  assert.equal(
    exit.code,
    0,
    `Expected clean POSIX SIGTERM exit code 0, got code=${exit.code} signal=${exit.signal}`,
  );
  assert.equal(exit.signal, null);
}

async function ensureBackendStopped(backend: SpawnedBackend): Promise<void> {
  if (backend.hasExited()) {
    return;
  }
  try {
    backend.child.kill(IS_WINDOWS ? undefined : "SIGKILL");
    await backend.waitForExit(5_000);
  } catch {
    // Best-effort cleanup in finally block.
  }
}

async function waitForReady(port: number, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response yet";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ready`, {
        headers: { Accept: "application/json" },
      });
      if (response.status === 200) {
        const body = (await response.json()) as Record<string, unknown>;
        if (body.status === "ready" && body.service === "mypersonaltutor-api") {
          return body;
        }
        lastError = `unexpected ready payload: ${JSON.stringify(body)}`;
      } else {
        lastError = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 120));
  }
  throw new Error(
    `Backend on port ${port} did not become ready within ${timeoutMs}ms (${lastError})`,
  );
}

test("runtime-manifest.json pins official Node.js 26.15.1 darwin-arm64 archive and SHA-256", () => {
  const manifest = loadRuntimeManifest();
  assert.equal(manifest.version, "26.15.1");
  assert.equal(manifest.platform, "darwin");
  assert.equal(manifest.arch, "arm64");
  assert.equal(manifest.archiveName, "node-v26.15.1-darwin-arm64.tar.gz");
  assert.equal(
    manifest.downloadUrl,
    "https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.gz",
  );
  assert.equal(manifest.shasumsUrl, "https://nodejs.org/dist/v26.15.1/SHASUMS256.txt");
  assert.equal(
    manifest.sha256,
    "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
  );
});

test("verifyArchiveChecksum validates matching SHA-256 and rejects tampered archives or SHASUMS256 mismatches", async () => {
  await withTempDir((dir) => {
    const archivePath = join(dir, "node-v26.15.1-darwin-arm64.tar.gz");
    writeFileSync(archivePath, "deterministic-node-archive-payload", "utf8");
    const realDigest = computeFileSha256(archivePath);

    const validShasums = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other-file.tar.gz",
      `${realDigest}  node-v26.15.1-darwin-arm64.tar.gz`,
      "",
    ].join("\n");

    const parsed = parseShasumsText(validShasums);
    assert.equal(parsed.get("node-v26.15.1-darwin-arm64.tar.gz"), realDigest);

    const verified = verifyArchiveChecksum({
      filePath: archivePath,
      archiveName: "node-v26.15.1-darwin-arm64.tar.gz",
      expectedSha256: realDigest,
      shasumsText: validShasums,
    });
    assert.equal(verified, realDigest);

    // Tampered file fails verification.
    writeFileSync(archivePath, "tampered-payload", "utf8");
    assert.throws(
      () =>
        verifyArchiveChecksum({
          filePath: archivePath,
          archiveName: "node-v26.15.1-darwin-arm64.tar.gz",
          expectedSha256: realDigest,
          shasumsText: validShasums,
        }),
      /SHA-256 verification failed/i,
    );

    // Mismatch between pinned manifest and SHASUMS256.txt fails verification.
    writeFileSync(archivePath, "deterministic-node-archive-payload", "utf8");
    const mismatchedShasums = `${"f".repeat(64)}  node-v26.15.1-darwin-arm64.tar.gz\n`;
    assert.throws(
      () =>
        verifyArchiveChecksum({
          filePath: archivePath,
          archiveName: "node-v26.15.1-darwin-arm64.tar.gz",
          expectedSha256: realDigest,
          shasumsText: mismatchedShasums,
        }),
      /Pinned checksum mismatch/i,
    );

    // Missing archive entry in SHASUMS256.txt fails verification.
    assert.throws(
      () =>
        verifyArchiveChecksum({
          filePath: archivePath,
          archiveName: "node-v26.15.1-darwin-arm64.tar.gz",
          expectedSha256: realDigest,
          shasumsText:
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  unrelated.tar.gz\n",
        }),
      /does not contain an entry/i,
    );
  });
});

test("stageProductionApp creates minimal production tree with zero devDependencies or secrets", async () => {
  await withTempDir((dir) => {
    const prodDeps = collectApiProductionDependencies(REPO_ROOT);
    const depNames = new Set(prodDeps.map((d: { name: string }) => d.name));
    assert(depNames.has("fastify"), "fastify must be included in production closure");
    assert(depNames.has("zod"), "zod must be included in production closure");
    assert(!depNames.has("tsx"), "tsx devDependency must not be included");
    assert(!depNames.has("typescript"), "typescript devDependency must not be included");
    assert(!depNames.has("vite"), "vite devDependency must not be included");

    const stagedAppDir = join(dir, "staged-app");
    const staged = stageProductionApp({
      repoRoot: REPO_ROOT,
      targetAppDir: stagedAppDir,
    });

    assert.equal(existsSync(staged.backendEntry), true);
    assert.equal(existsSync(join(staged.webDistDir, "index.html")), true);
    assert.equal(
      existsSync(join(stagedAppDir, "node_modules/@mypersonaltutor/shared/dist/index.js")),
      true,
    );
    assert.equal(existsSync(join(stagedAppDir, "node_modules/.bin")), false);
    assert.equal(existsSync(join(stagedAppDir, ".env")), false);
    assert.equal(existsSync(join(stagedAppDir, "data")), false);

    // Validation catches forbidden files injected into staged bundle.
    writeFileSync(join(stagedAppDir, ".env"), "OPENAI_API_KEY=sk-forbidden\n", "utf8");
    assert.throws(
      () => validateStagedProductionApp(stagedAppDir),
      /Forbidden file "\.env"/i,
    );
    rmSync(join(stagedAppDir, ".env"));

    writeFileSync(join(stagedAppDir, "leak.sqlite"), "not-a-db", "utf8");
    assert.throws(
      () => validateStagedProductionApp(stagedAppDir),
      /Forbidden file "leak\.sqlite"/i,
    );
    rmSync(join(stagedAppDir, "leak.sqlite"));

    // Validation catches OPENAI_API_KEY appearing in built web assets.
    writeFileSync(
      join(staged.webDistDir, "leak.js"),
      'console.log("OPENAI_API_KEY");',
      "utf8",
    );
    assert.throws(
      () => validateStagedProductionApp(stagedAppDir),
      /Forbidden secret reference "OPENAI_API_KEY"/i,
    );
    rmSync(join(staged.webDistDir, "leak.js"));

    // Clean tree passes validation again.
    validateStagedProductionApp(stagedAppDir);
  });
});

test("assembleMacOSAppBundle directly produces a read-only MyPersonalTutor.app bundle and rejects writable entries", async () => {
  await withTempDir((dir) => {
    const fakeLauncher = join(dir, "MyPersonalTutor-bin");
    const fakeNode = join(dir, "node-bin");
    const fakeLicense = join(dir, "LICENSE");
    writeFileSync(fakeLauncher, "#!/bin/sh\necho launcher\n", "utf8");
    writeFileSync(fakeNode, "#!/bin/sh\necho node\n", "utf8");
    writeFileSync(fakeLicense, "MIT License\n", "utf8");

    const appBundlePath = join(dir, "App Output With Spaces", "MyPersonalTutor.app");
    const assembled = assembleMacOSAppBundle({
      repoRoot: REPO_ROOT,
      outputAppPath: appBundlePath,
      launcherBinaryPath: fakeLauncher,
      nodeBinaryPath: fakeNode,
      nodeLicensePath: fakeLicense,
    });

    // Directly validate the assembled output without any test-side chmod helper.
    validateMacOSAppBundle(appBundlePath);

    assert.equal(existsSync(join(appBundlePath, "Contents/Info.plist")), true);
    assert.equal(readFileSync(join(appBundlePath, "Contents/PkgInfo"), "utf8"), "APPL????");
    assert.equal(existsSync(assembled.launcherBinary), true);
    assert.equal(existsSync(assembled.nodeBinary), true);
    assert.equal(existsSync(join(appBundlePath, "Contents/Resources/runtime/node/LICENSE")), true);
    assert.equal(
      existsSync(join(appBundlePath, "Contents/Resources/app/apps/api/dist/start-production.js")),
      true,
    );
    assert.equal(
      existsSync(join(appBundlePath, "Contents/Resources/app/apps/web/dist/index.html")),
      true,
    );

    if (!IS_WINDOWS) {
      // Executables must be executable and non-writable (0555).
      const launcherMode = statSync(assembled.launcherBinary).mode;
      const nodeMode = statSync(assembled.nodeBinary).mode;
      assert.notEqual(launcherMode & 0o111, 0, "launcher must remain executable");
      assert.equal(launcherMode & 0o222, 0, "launcher must not be writable");
      assert.notEqual(nodeMode & 0o111, 0, "bundled node binary must remain executable");
      assert.equal(nodeMode & 0o222, 0, "bundled node binary must not be writable");

      // Resource directories and files must be non-writable.
      const appDirMode = statSync(join(appBundlePath, "Contents/Resources/app")).mode;
      const indexMode = statSync(
        join(appBundlePath, "Contents/Resources/app/apps/web/dist/index.html"),
      ).mode;
      assert.equal(appDirMode & 0o222, 0, "Contents/Resources/app must not be writable");
      assert.equal(indexMode & 0o222, 0, "bundled web index.html must not be writable");

      // Validation rejects a bundle if a resource file becomes writable.
      chmodSync(join(appBundlePath, "Contents/Resources/app/apps/web/dist"), 0o755);
      chmodSync(join(appBundlePath, "Contents/Resources/app/apps/web/dist/index.html"), 0o644);
      assert.throws(
        () => validateMacOSAppBundle(appBundlePath),
        /must be read-only \(non-writable\)/i,
      );

      // Re-locking restores valid read-only state.
      finalizeMacOSAppBundlePermissions(appBundlePath);
      validateMacOSAppBundle(appBundlePath);

      // Validation rejects a writable bundled Node executable.
      chmodSync(join(appBundlePath, "Contents/Resources/runtime/node/bin"), 0o755);
      chmodSync(assembled.nodeBinary, 0o755);
      assert.throws(
        () => validateMacOSAppBundle(appBundlePath),
        /Bundled executable must not be writable/i,
      );
      finalizeMacOSAppBundlePermissions(appBundlePath);
      validateMacOSAppBundle(appBundlePath);
    }

    // Re-assembling directly over an existing read-only .app bundle succeeds cleanly.
    assembleMacOSAppBundle({
      repoRoot: REPO_ROOT,
      outputAppPath: appBundlePath,
      launcherBinaryPath: fakeLauncher,
      nodeBinaryPath: fakeNode,
      nodeLicensePath: fakeLicense,
    });
    validateMacOSAppBundle(appBundlePath);

    // Tampering with Info.plist fails bundle validation.
    makeTreeWritable(appBundlePath);
    const originalPlist = readFileSync(join(appBundlePath, "Contents/Info.plist"), "utf8");
    writeFileSync(join(appBundlePath, "Contents/Info.plist"), "<plist></plist>", "utf8");
    finalizeMacOSAppBundlePermissions(appBundlePath);
    assert.throws(
      () => validateMacOSAppBundle(appBundlePath),
      /Info\.plist is missing required configuration/i,
    );
    makeTreeWritable(appBundlePath);
    writeFileSync(join(appBundlePath, "Contents/Info.plist"), originalPlist, "utf8");
    finalizeMacOSAppBundlePermissions(appBundlePath);
    validateMacOSAppBundle(appBundlePath);
  });
});

test("assembled read-only MyPersonalTutor.app serves frontend and API, stores SQLite in APP_DATA_DIR, protects secrets, persists across restarts, and fails fast on occupied ports", async () => {
  await withTempDir(async (dir) => {
    const fakeLauncher = join(dir, "MyPersonalTutor-launcher-placeholder");
    writeFileSync(fakeLauncher, "#!/bin/sh\necho launcher\n", "utf8");

    // Include spaces in both the .app bundle path and user data directory path (common on macOS).
    const appBundlePath = join(dir, "Applications With Spaces", "MyPersonalTutor.app");
    const userDataDir = join(dir, "Library", "Application Support", "MyPersonalTutor");

    // Assemble the REAL .app bundle (which locks permissions read-only directly on POSIX).
    const assembled = assembleMacOSAppBundle({
      repoRoot: REPO_ROOT,
      outputAppPath: appBundlePath,
      launcherBinaryPath: fakeLauncher,
      nodeBinaryPath: process.execPath,
    });
    validateMacOSAppBundle(appBundlePath);

    const backendEntry = join(assembled.appResourcesDir, "apps/api/dist/start-production.js");
    // On POSIX execute the actual bundled read-only node binary inside MyPersonalTutor.app;
    // on Windows spawn process.execPath (node.exe) against the assembled bundle's backend entry.
    const nodeExecutable = IS_WINDOWS ? process.execPath : assembled.nodeBinary;

    const port = await getFreeLoopbackPort();
    const fakeSecret = "sk-test-packaged-secret-value-never-log-123456";

    // Run 1: launch from an unrelated working directory (/tmp) with injected OPENAI_API_KEY.
    const run1 = spawnStagedBackend({
      nodeExecutable,
      backendEntry,
      cwd: tmpdir(),
      port,
      appDataDir: userDataDir,
      openAiApiKey: fakeSecret,
    });

    try {
      const readyPayload = await waitForReady(port);
      assert.equal(readyPayload.status, "ready");
      assert.equal(readyPayload.service, "mypersonaltutor-api");
      assert.deepEqual(readyPayload.checks, {
        database: "ok",
        migrationsApplied: 9,
      });

      // Health endpoint works and never leaks API keys.
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthText = await healthRes.text();
      assert.equal(healthText.includes(fakeSecret), false);
      assert.equal(healthText.includes("OPENAI_API_KEY"), false);

      // Root HTML is served directly from the read-only .app bundle.
      const rootRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(rootRes.status, 200);
      const rootHtml = await rootRes.text();
      assert.match(rootHtml, /<!doctype html>/i);
      assert.equal(rootHtml.includes(fakeSecret), false);

      // Strict Origin validation rejects missing-Origin calls to client-secret.
      const missingOriginRes = await fetch(
        `http://127.0.0.1:${port}/api/realtime/client-secret`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      assert.equal(missingOriginRes.status, 403);
      const missingOriginText = await missingOriginRes.text();
      assert.equal(missingOriginText.includes(fakeSecret), false);

      // Persist learner profile data into userDataDir (never inside the read-only .app bundle).
      const learnerRes = await fetch(`http://127.0.0.1:${port}/api/learners`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          displayName: "Bundle Learner",
          supportLanguage: "Spanish",
        }),
      });
      assert.equal(learnerRes.status, 201);

      // Export endpoint never leaks the injected API key.
      const exportRes = await fetch(`http://127.0.0.1:${port}/api/data/export`, {
        headers: { Origin: `http://127.0.0.1:${port}` },
      });
      assert.equal(exportRes.status, 200);
      const exportText = await exportRes.text();
      assert.equal(exportText.includes("Bundle Learner"), true);
      assert.equal(exportText.includes(fakeSecret), false);

      // Verify database is stored under userDataDir and zero .env or data/ was written in bundle.
      assert.equal(existsSync(join(userDataDir, "mypersonaltutor.sqlite")), true);
      assert.equal(existsSync(join(userDataDir, ".env")), false);
      assert.equal(existsSync(join(assembled.appResourcesDir, "data")), false);

      // Platform-aware shutdown (strict POSIX SIGTERM exit 0 on POSIX; clean stop on Windows).
      await stopSpawnedBackend(run1);
      assert.equal(run1.getStdout().includes(fakeSecret), false);
      assert.equal(run1.getStderr().includes(fakeSecret), false);
    } finally {
      await ensureBackendStopped(run1);
    }

    // Run 2: restart against the same userDataDir (without OPENAI_API_KEY) and verify continuity.
    const run2 = spawnStagedBackend({
      nodeExecutable,
      backendEntry,
      cwd: tmpdir(),
      port,
      appDataDir: userDataDir,
    });

    try {
      await waitForReady(port);
      const learnersAfterRestart = await fetch(`http://127.0.0.1:${port}/api/learners`);
      assert.equal(learnersAfterRestart.status, 200);
      const learnersJson = (await learnersAfterRestart.json()) as {
        data: Array<{ displayName: string }>;
      };
      assert.equal(
        learnersJson.data.some((learner) => learner.displayName === "Bundle Learner"),
        true,
      );

      // Occupied-port check: launching another process on the exact same port fails fast
      // without touching or corrupting the running backend's state.
      const conflictingRun = spawnStagedBackend({
        nodeExecutable,
        backendEntry,
        cwd: tmpdir(),
        port,
        appDataDir: userDataDir,
      });
      try {
        const conflictExit = await conflictingRun.waitForExit();
        assert.notEqual(conflictExit.code, 0);
        assert.match(conflictingRun.getStderr(), /already in use|EADDRINUSE/i);
      } finally {
        await ensureBackendStopped(conflictingRun);
      }

      // Original backend is still healthy, untouched, and retains learner data.
      const stillReady = await fetch(`http://127.0.0.1:${port}/api/ready`);
      assert.equal(stillReady.status, 200);
      const stillHasLearner = await fetch(`http://127.0.0.1:${port}/api/learners`);
      assert.equal(stillHasLearner.status, 200);
      const stillHasLearnerJson = (await stillHasLearner.json()) as {
        data: Array<{ displayName: string }>;
      };
      assert.equal(
        stillHasLearnerJson.data.some((learner) => learner.displayName === "Bundle Learner"),
        true,
      );

      await stopSpawnedBackend(run2);
    } finally {
      await ensureBackendStopped(run2);
    }

    // Confirm the assembled .app bundle remained completely read-only and unmodified after runtime use.
    validateMacOSAppBundle(appBundlePath);
  });
});

test("static source guard: native Swift launcher source uses traditional login Keychain cleanly, injects secrets via env only, and guards pending shutdown (not a substitute for macOS build/tests)", () => {
  const launcherRoot = resolve(REPO_ROOT, "macos/MyPersonalTutorLauncher");
  const packageSwift = readFileSync(join(launcherRoot, "Package.swift"), "utf8");
  const infoPlist = readFileSync(join(launcherRoot, "Resources/Info.plist"), "utf8");
  const keychainSwift = readFileSync(
    join(launcherRoot, "Sources/MyPersonalTutorCore/KeychainCredentialStore.swift"),
    "utf8",
  );
  const processSwift = readFileSync(
    join(launcherRoot, "Sources/MyPersonalTutorCore/BackendProcess.swift"),
    "utf8",
  );
  const supervisorSwift = readFileSync(
    join(launcherRoot, "Sources/MyPersonalTutorCore/BackendSupervisor.swift"),
    "utf8",
  );
  const networkSwift = readFileSync(
    join(launcherRoot, "Sources/MyPersonalTutorCore/NetworkChecks.swift"),
    "utf8",
  );
  const appDelegateSwift = readFileSync(
    join(launcherRoot, "Sources/MyPersonalTutor/AppDelegate.swift"),
    "utf8",
  );

  // Swift package targets macOS and separates testable core from app UI.
  assert.match(packageSwift, /\.macOS\(\.v14\)/);
  assert.match(packageSwift, /name:\s*"MyPersonalTutorCore"/);
  assert.match(packageSwift, /name:\s*"MyPersonalTutor"/);
  assert.match(packageSwift, /name:\s*"MyPersonalTutorCoreTests"/);

  // Info.plist enforces arm64 priority, single-instance guard, and loopback networking.
  assert.match(infoPlist, /<string>com\.mypersonaltutor\.app<\/string>/);
  assert.match(infoPlist, /<string>arm64<\/string>/);
  assert.match(infoPlist, /<key>LSMultipleInstancesProhibited<\/key>\s*<true\/>/);
  assert.match(infoPlist, /<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);

  // Traditional macOS login Keychain: native SecItem generic password, non-synchronizable,
  // and explicitly does NOT pass unsupported kSecAttrAccessible attributes in query dicts.
  assert.match(keychainSwift, /import Security/);
  assert.match(keychainSwift, /kSecClassGenericPassword/);
  assert.match(keychainSwift, /kSecAttrSynchronizable as String:\s*kCFBooleanFalse/);
  assert.match(keychainSwift, /SecItemCopyMatching/);
  assert.match(keychainSwift, /SecItemUpdate/);
  assert.match(keychainSwift, /SecItemAdd/);
  assert.match(keychainSwift, /SecItemDelete/);
  assert.doesNotMatch(
    keychainSwift,
    /kSecAttrAccessible\s+as\s+String|kSecAttrAccessibleWhenUnlocked/,
    "Traditional login Keychain implementation must not pass unsupported kSecAttrAccessible attributes",
  );

  // Backend process injects OPENAI_API_KEY only via Process.environment, never arguments.
  assert.match(processSwift, /process\.arguments\s*=\s*\[configuration\.backendEntryURL\.path\]/);
  assert.match(processSwift, /env\["OPENAI_API_KEY"\]\s*=\s*apiKey/);
  assert.match(processSwift, /SIGTERM/);
  assert.match(processSwift, /SIGKILL/);

  // Readiness check strictly validates /api/ready and checks.database == "ok".
  assert.match(networkSwift, /\/api\/ready/);
  assert.match(networkSwift, /mypersonaltutor-api/);
  assert.match(networkSwift, /checks\.database\s*==\s*"ok"/);

  // Supervisor handles occupied ports, early exit, and pending-startup shutdown cleanly.
  assert.match(supervisorSwift, /portConflict/);
  assert.match(supervisorSwift, /exitedEarly/);
  assert.match(supervisorSwift, /needsGracefulShutdown/);

  // Browser opens via default system browser and termination waits for pending startup/shutdown.
  assert.match(appDelegateSwift, /NSWorkspace\.shared\.open/);
  assert.match(appDelegateSwift, /applicationShouldTerminate/);
  assert.match(appDelegateSwift, /supervisor\.needsGracefulShutdown/);
});
