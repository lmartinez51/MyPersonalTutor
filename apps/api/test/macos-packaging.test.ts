import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  loadRuntimeManifest,
  parseShasumsText,
  REPO_ROOT,
  stageProductionApp,
  validateMacOSAppBundle,
  validateStagedProductionApp,
  verifyArchiveChecksum,
} from "../../../scripts/macos/lib/stage-app.mjs";

function setTreeReadOnly(dirPath: string): void {
  if (process.platform === "win32") {
    return;
  }
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      setTreeReadOnly(fullPath);
    } else if (entry.isFile()) {
      chmodSync(fullPath, 0o444);
    }
  }
  chmodSync(dirPath, 0o555);
}

function setTreeWritable(dirPath: string): void {
  if (process.platform === "win32" || !existsSync(dirPath)) {
    return;
  }
  const st = lstatSync(dirPath);
  if (st.isDirectory()) {
    chmodSync(dirPath, 0o755);
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      setTreeWritable(join(dirPath, entry.name));
    }
  } else if (st.isFile()) {
    chmodSync(dirPath, 0o644);
  }
}

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "mpt-macos-pkg-test-"));
  try {
    return await fn(dir);
  } finally {
    setTreeWritable(dir);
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
  waitForExit: (timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function spawnStagedBackend(options: {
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
  if (options.openAiApiKey) {
    env.OPENAI_API_KEY = options.openAiApiKey;
  }

  // Mirrors BackendProcess.swift: only the entry script is passed as an argument;
  // secrets are never passed on the command line.
  const child = spawn(process.execPath, [options.backendEntry], {
    cwd: options.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once("exit", (code, signal) => {
        resolveExit({ code, signal });
      });
    },
  );

  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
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
  throw new Error(`Backend on port ${port} did not become ready within ${timeoutMs}ms (${lastError})`);
}

test("runtime-manifest.json pins official Node.js 26.15.0 darwin-arm64 archive and SHA-256", () => {
  const manifest = loadRuntimeManifest();
  assert.equal(manifest.version, "26.15.0");
  assert.equal(manifest.platform, "darwin");
  assert.equal(manifest.arch, "arm64");
  assert.equal(manifest.archiveName, "node-v26.15.0-darwin-arm64.tar.gz");
  assert.equal(
    manifest.downloadUrl,
    "https://nodejs.org/dist/v26.15.0/node-v26.15.0-darwin-arm64.tar.gz",
  );
  assert.equal(manifest.shasumsUrl, "https://nodejs.org/dist/v26.15.0/SHASUMS256.txt");
  assert.equal(
    manifest.sha256,
    "6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406",
  );
});

test("verifyArchiveChecksum validates matching SHA-256 and rejects tampered archives or SHASUMS256 mismatches", async () => {
  await withTempDir((dir) => {
    const archivePath = join(dir, "node-v26.15.0-darwin-arm64.tar.gz");
    writeFileSync(archivePath, "deterministic-node-archive-payload", "utf8");
    const realDigest = computeFileSha256(archivePath);

    const validShasums = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other-file.tar.gz",
      `${realDigest}  node-v26.15.0-darwin-arm64.tar.gz`,
      "",
    ].join("\n");

    const parsed = parseShasumsText(validShasums);
    assert.equal(parsed.get("node-v26.15.0-darwin-arm64.tar.gz"), realDigest);

    const verified = verifyArchiveChecksum({
      filePath: archivePath,
      archiveName: "node-v26.15.0-darwin-arm64.tar.gz",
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
          archiveName: "node-v26.15.0-darwin-arm64.tar.gz",
          expectedSha256: realDigest,
          shasumsText: validShasums,
        }),
      /SHA-256 verification failed/i,
    );

    // Mismatch between pinned manifest and SHASUMS256.txt fails verification.
    writeFileSync(archivePath, "deterministic-node-archive-payload", "utf8");
    const mismatchedShasums = `${"f".repeat(64)}  node-v26.15.0-darwin-arm64.tar.gz\n`;
    assert.throws(
      () =>
        verifyArchiveChecksum({
          filePath: archivePath,
          archiveName: "node-v26.15.0-darwin-arm64.tar.gz",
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
          archiveName: "node-v26.15.0-darwin-arm64.tar.gz",
          expectedSha256: realDigest,
          shasumsText: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  unrelated.tar.gz\n",
        }),
      /does not contain an entry/i,
    );
  });
});

test("stageProductionApp creates minimal read-only-ready production tree with zero devDependencies or secrets", async () => {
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

test("assembleMacOSAppBundle builds conventional MyPersonalTutor.app layout and validates invariants", async () => {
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

    if (process.platform !== "win32") {
      assert.notEqual(statSync(assembled.launcherBinary).mode & 0o111, 0);
      assert.notEqual(statSync(assembled.nodeBinary).mode & 0o111, 0);
    }

    // Tampering with Info.plist fails bundle validation.
    const originalPlist = readFileSync(join(appBundlePath, "Contents/Info.plist"), "utf8");
    writeFileSync(join(appBundlePath, "Contents/Info.plist"), "<plist></plist>", "utf8");
    assert.throws(
      () => validateMacOSAppBundle(appBundlePath),
      /Info\.plist is missing required configuration/i,
    );
    writeFileSync(join(appBundlePath, "Contents/Info.plist"), originalPlist, "utf8");
    validateMacOSAppBundle(appBundlePath);
  });
});

test("staged read-only bundle serves frontend and API, stores SQLite in APP_DATA_DIR, protects secrets, persists across restarts, and fails fast on occupied ports", async () => {
  await withTempDir(async (dir) => {
    // Include spaces in both bundle path and user data directory path (common on macOS).
    const bundleAppDir = join(
      dir,
      "MyPersonalTutor App Bundle.app",
      "Contents",
      "Resources",
      "app",
    );
    const userDataDir = join(dir, "Library", "Application Support", "MyPersonalTutor");

    const staged = stageProductionApp({
      repoRoot: REPO_ROOT,
      targetAppDir: bundleAppDir,
    });

    // Lock the staged bundle strictly read-only to mirror macOS /Applications/<App>.app.
    setTreeReadOnly(bundleAppDir);

    const port = await getFreeLoopbackPort();
    const fakeSecret = "sk-test-packaged-secret-value-never-log-123456";

    // Run 1: launch from an unrelated working directory (/tmp) with injected OPENAI_API_KEY.
    const run1 = spawnStagedBackend({
      backendEntry: staged.backendEntry,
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

      // Root HTML and primary SPA route are served from read-only bundle.
      const rootRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(rootRes.status, 200);
      const rootHtml = await rootRes.text();
      assert.match(rootHtml, /<!doctype html>/i);
      assert.equal(rootHtml.includes(fakeSecret), false);

      // Strict Origin validation rejects cross-origin or missing-Origin calls to client-secret.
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

      // Persist learner profile data into userDataDir (never inside the read-only bundle).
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

      // Verify database is stored under userDataDir and zero .env file was created.
      assert.equal(existsSync(join(userDataDir, "mypersonaltutor.sqlite")), true);
      assert.equal(existsSync(join(userDataDir, ".env")), false);
      assert.equal(existsSync(join(bundleAppDir, "data")), false);

      // Graceful SIGTERM shutdown.
      run1.child.kill("SIGTERM");
      const exit1 = await run1.waitForExit();
      assert.equal(exit1.code, 0, `Expected clean exit code 0, got code=${exit1.code} signal=${exit1.signal}`);
      assert.equal(run1.getStdout().includes(fakeSecret), false);
      assert.equal(run1.getStderr().includes(fakeSecret), false);
    } finally {
      if (run1.child.exitCode === null) {
        run1.child.kill("SIGKILL");
      }
    }

    // Run 2: restart against the same userDataDir (without OPENAI_API_KEY) and verify continuity.
    const run2 = spawnStagedBackend({
      backendEntry: staged.backendEntry,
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
        backendEntry: staged.backendEntry,
        cwd: tmpdir(),
        port,
        appDataDir: userDataDir,
      });
      const conflictExit = await conflictingRun.waitForExit();
      assert.notEqual(conflictExit.code, 0);
      assert.match(conflictingRun.getStderr(), /already in use|EADDRINUSE/i);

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

      run2.child.kill("SIGTERM");
      const exit2 = await run2.waitForExit();
      assert.equal(exit2.code, 0);
    } finally {
      if (run2.child.exitCode === null) {
        run2.child.kill("SIGKILL");
      }
    }
  });
});

test("native macOS SwiftUI launcher source enforces Keychain security, process boundaries, and /api/ready checks", () => {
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

  // Keychain uses native Security framework with device-only protection and non-synchronizable flag.
  assert.match(keychainSwift, /import Security/);
  assert.match(keychainSwift, /kSecClassGenericPassword/);
  assert.match(keychainSwift, /kSecAttrAccessibleWhenUnlockedThisDeviceOnly/);
  assert.match(keychainSwift, /kSecAttrSynchronizable/);

  // Backend process injects OPENAI_API_KEY only via Process.environment, never arguments.
  assert.match(processSwift, /process\.arguments\s*=\s*\[configuration\.backendEntryURL\.path\]/);
  assert.match(processSwift, /env\["OPENAI_API_KEY"\]\s*=\s*apiKey/);
  assert.match(processSwift, /SIGTERM/);
  assert.match(processSwift, /SIGKILL/);

  // Readiness check strictly validates /api/ready and checks.database == "ok".
  assert.match(networkSwift, /\/api\/ready/);
  assert.match(networkSwift, /mypersonaltutor-api/);
  assert.match(networkSwift, /checks\.database\s*==\s*"ok"/);

  // Supervisor handles occupied ports without killing external processes or silently attaching.
  assert.match(supervisorSwift, /portConflict/);
  assert.match(supervisorSwift, /exitedEarly/);

  // Browser opens via default system browser (NSWorkspace.shared.open).
  assert.match(appDelegateSwift, /NSWorkspace\.shared\.open/);
  assert.match(appDelegateSwift, /applicationShouldTerminate/);
});
