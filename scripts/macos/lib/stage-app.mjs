import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const libDir = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(libDir, "../../..");
export const DEFAULT_RUNTIME_MANIFEST_PATH = resolve(libDir, "../runtime-manifest.json");
export const DEFAULT_INFO_PLIST_PATH = resolve(
  REPO_ROOT,
  "macos/MyPersonalTutorLauncher/Resources/Info.plist",
);

const FORBIDDEN_DEV_PACKAGES = new Set([
  "tsx",
  "typescript",
  "vite",
  "@types",
  "@openai",
  "esbuild",
  "rollup",
]);

const FORBIDDEN_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.sqlite(\-(wal|shm))?$/i,
  /\.db(\-(wal|shm))?$/i,
];

const EXTERNAL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const SCRIPT_TAG_PATTERN = /<script\b([^>]*)>/gi;
const LINK_TAG_PATTERN = /<link\b([^>]*)>/gi;
const ATTR_PATTERN =
  /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export function loadRuntimeManifest(manifestPath = DEFAULT_RUNTIME_MANIFEST_PATH) {
  const raw = readFileSync(manifestPath, "utf8");
  const parsed = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed.version !== "string" ||
    typeof parsed.archiveName !== "string" ||
    typeof parsed.downloadUrl !== "string" ||
    typeof parsed.shasumsUrl !== "string" ||
    typeof parsed.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/i.test(parsed.sha256)
  ) {
    throw new Error(`Invalid Node runtime manifest at ${manifestPath}`);
  }
  return parsed;
}

/** Parse official Node.js SHASUMS256.txt content into a filename -> sha256 map. */
export function parseShasumsText(shasumsText) {
  const map = new Map();
  for (const line of shasumsText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(trimmed);
    if (match) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

/** Compute lowercase SHA-256 digest of a file using Node built-in crypto. */
export function computeFileSha256(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex").toLowerCase();
}

/**
 * Verify an archive file's SHA-256 against the pinned manifest digest and, when
 * provided, against the official Node.js SHASUMS256.txt manifest.
 */
export function verifyArchiveChecksum({
  filePath,
  archiveName,
  expectedSha256,
  shasumsText,
}) {
  const normalizedExpected = expectedSha256.toLowerCase();
  if (shasumsText !== undefined) {
    const shasums = parseShasumsText(shasumsText);
    const officialDigest = shasums.get(archiveName);
    if (!officialDigest) {
      throw new Error(
        `Official SHASUMS256.txt does not contain an entry for "${archiveName}"`,
      );
    }
    if (officialDigest !== normalizedExpected) {
      throw new Error(
        `Pinned checksum mismatch for "${archiveName}": manifest=${normalizedExpected}, SHASUMS256.txt=${officialDigest}`,
      );
    }
  }

  const actualDigest = computeFileSha256(filePath);
  if (actualDigest !== normalizedExpected) {
    throw new Error(
      `SHA-256 verification failed for "${archiveName}": expected=${normalizedExpected}, actual=${actualDigest}`,
    );
  }
  return actualDigest;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function resolveInstalledPackageDir(packageName, searchRoots) {
  for (const root of searchRoots) {
    const candidate = join(root, "node_modules", packageName);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Walk the runtime dependency closure of `@mypersonaltutor/api` (excluding
 * workspace `@mypersonaltutor/shared` and all devDependencies) from the
 * repository's installed `node_modules`.
 */
export function collectApiProductionDependencies(repoRoot = REPO_ROOT) {
  const apiPkgPath = join(repoRoot, "apps/api/package.json");
  const apiPkg = readJson(apiPkgPath);
  const rootNodeModules = join(repoRoot, "node_modules");
  const apiDir = join(repoRoot, "apps/api");

  const visitedDirs = new Set();
  const topLevelPackages = new Map();
  const queue = [];

  for (const depName of Object.keys(apiPkg.dependencies ?? {})) {
    if (depName === "@mypersonaltutor/shared") {
      continue;
    }
    queue.push({ depName, fromDir: apiDir, optional: false });
  }

  while (queue.length > 0) {
    const { depName, fromDir, optional } = queue.shift();
    const searchRoots = [];
    let cursor = resolve(fromDir);
    const normalizedRepoRoot = resolve(repoRoot);

    while (true) {
      searchRoots.push(cursor);
      if (cursor === normalizedRepoRoot) {
        break;
      }
      const parent = dirname(cursor);
      if (parent === cursor) {
        break;
      }
      cursor = parent;
    }

    const resolvedDir = resolveInstalledPackageDir(depName, searchRoots);
    if (!resolvedDir) {
      if (optional) {
        continue;
      }
      throw new Error(
        `Missing production runtime dependency "${depName}" required by @mypersonaltutor/api. Run "npm install" first.`,
      );
    }

    const realDir = realpathSync(resolvedDir);
    if (visitedDirs.has(realDir)) {
      continue;
    }
    visitedDirs.add(realDir);

    // Record top-level packages resolved directly under repoRoot/node_modules.
    // Packages nested inside another package's own node_modules are copied with their parent.
    const directRootCandidate = resolve(rootNodeModules, depName);
    if (resolve(resolvedDir) === directRootCandidate) {
      topLevelPackages.set(depName, resolvedDir);
    }

    const pkgJson = readJson(join(resolvedDir, "package.json"));
    for (const childDep of Object.keys(pkgJson.dependencies ?? {})) {
      queue.push({ depName: childDep, fromDir: resolvedDir, optional: false });
    }
    for (const childOpt of Object.keys(pkgJson.optionalDependencies ?? {})) {
      queue.push({ depName: childOpt, fromDir: resolvedDir, optional: true });
    }
  }

  return Array.from(topLevelPackages.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, sourceDir]) => ({ name, sourceDir }));
}

function extractHtmlLocalAssets(html) {
  const stripped = html.replace(HTML_COMMENT_PATTERN, "");
  const refs = [];
  const pushRef = (raw) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("//") ||
      EXTERNAL_SCHEME_PATTERN.test(trimmed)
    ) {
      return;
    }
    refs.push(trimmed);
  };

  const parseAttrs = (rawAttrs) => {
    const map = new Map();
    ATTR_PATTERN.lastIndex = 0;
    let m;
    while ((m = ATTR_PATTERN.exec(rawAttrs)) !== null) {
      if (m[1]) {
        map.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
      }
    }
    return map;
  };

  SCRIPT_TAG_PATTERN.lastIndex = 0;
  let scriptMatch;
  while ((scriptMatch = SCRIPT_TAG_PATTERN.exec(stripped)) !== null) {
    pushRef(parseAttrs(scriptMatch[1] ?? "").get("src"));
  }

  LINK_TAG_PATTERN.lastIndex = 0;
  let linkMatch;
  while ((linkMatch = LINK_TAG_PATTERN.exec(stripped)) !== null) {
    const attrs = parseAttrs(linkMatch[1] ?? "");
    const rels = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (rels.includes("stylesheet") || rels.includes("modulepreload")) {
      pushRef(attrs.get("href"));
    }
  }

  return refs;
}

/**
 * Stage a self-contained, read-only production application directory suitable
 * for `MyPersonalTutor.app/Contents/Resources/app`.
 */
export function stageProductionApp({ repoRoot = REPO_ROOT, targetAppDir }) {
  const resolvedTarget = resolve(targetAppDir);
  const apiDistSrc = join(repoRoot, "apps/api/dist");
  const webDistSrc = join(repoRoot, "apps/web/dist");
  const sharedDistSrc = join(repoRoot, "packages/shared/dist");

  const requiredBuildOutputs = [
    join(apiDistSrc, "start-production.js"),
    join(webDistSrc, "index.html"),
    join(sharedDistSrc, "index.js"),
  ];
  for (const requiredFile of requiredBuildOutputs) {
    if (!existsSync(requiredFile)) {
      throw new Error(
        `Missing compiled production artifact "${requiredFile}". Run "npm run build" before packaging.`,
      );
    }
  }

  const rootPkg = readJson(join(repoRoot, "package.json"));
  const apiPkg = readJson(join(repoRoot, "apps/api/package.json"));
  const sharedPkg = readJson(join(repoRoot, "packages/shared/package.json"));
  const prodDeps = collectApiProductionDependencies(repoRoot);

  rmSync(resolvedTarget, { recursive: true, force: true });
  mkdirSync(join(resolvedTarget, "apps/api"), { recursive: true });
  mkdirSync(join(resolvedTarget, "apps/web"), { recursive: true });
  mkdirSync(join(resolvedTarget, "packages/shared"), { recursive: true });
  mkdirSync(join(resolvedTarget, "node_modules/@mypersonaltutor/shared"), {
    recursive: true,
  });

  // Minimal production manifests (no devDependencies or workspace dev scripts).
  writeFileSync(
    join(resolvedTarget, "package.json"),
    `${JSON.stringify(
      {
        name: rootPkg.name,
        version: rootPkg.version,
        private: true,
        type: "module",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  writeFileSync(
    join(resolvedTarget, "apps/api/package.json"),
    `${JSON.stringify(
      {
        name: apiPkg.name,
        version: apiPkg.version,
        private: true,
        type: "module",
        dependencies: apiPkg.dependencies ?? {},
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const minimalSharedManifest = `${JSON.stringify(
    {
      name: sharedPkg.name,
      version: sharedPkg.version,
      private: true,
      type: "module",
      main: sharedPkg.main ?? "./dist/index.js",
      exports: sharedPkg.exports ?? { ".": { import: "./dist/index.js" } },
    },
    null,
    2,
  )}\n`;

  writeFileSync(
    join(resolvedTarget, "packages/shared/package.json"),
    minimalSharedManifest,
    "utf8",
  );
  writeFileSync(
    join(resolvedTarget, "node_modules/@mypersonaltutor/shared/package.json"),
    minimalSharedManifest,
    "utf8",
  );

  // Copy compiled backend, built frontend, and compiled shared contracts (no symlinks).
  cpSync(apiDistSrc, join(resolvedTarget, "apps/api/dist"), {
    recursive: true,
    dereference: true,
  });
  cpSync(webDistSrc, join(resolvedTarget, "apps/web/dist"), {
    recursive: true,
    dereference: true,
  });
  cpSync(sharedDistSrc, join(resolvedTarget, "packages/shared/dist"), {
    recursive: true,
    dereference: true,
  });
  cpSync(
    sharedDistSrc,
    join(resolvedTarget, "node_modules/@mypersonaltutor/shared/dist"),
    {
      recursive: true,
      dereference: true,
    },
  );

  // Copy strictly the runtime dependency closure of @mypersonaltutor/api.
  for (const dep of prodDeps) {
    const destDir = join(resolvedTarget, "node_modules", dep.name);
    mkdirSync(dirname(destDir), { recursive: true });
    cpSync(dep.sourceDir, destDir, {
      recursive: true,
      dereference: true,
    });
  }

  // Strip any accidental .bin helper directories inside node_modules.
  rmSync(join(resolvedTarget, "node_modules/.bin"), {
    recursive: true,
    force: true,
  });

  validateStagedProductionApp(resolvedTarget);

  return {
    targetAppDir: resolvedTarget,
    backendEntry: join(resolvedTarget, "apps/api/dist/start-production.js"),
    webDistDir: join(resolvedTarget, "apps/web/dist"),
    copiedPackages: ["@mypersonaltutor/shared", ...prodDeps.map((d) => d.name)],
  };
}

/**
 * Audit a staged `Resources/app` tree for completeness, absence of dev tools or
 * mutable/secret files, and valid referenced frontend assets.
 */
export function validateStagedProductionApp(appDir) {
  const resolvedAppDir = resolve(appDir);
  const backendEntry = join(resolvedAppDir, "apps/api/dist/start-production.js");
  const webDistDir = join(resolvedAppDir, "apps/web/dist");
  const webIndex = join(webDistDir, "index.html");

  if (!existsSync(backendEntry) || !statSync(backendEntry).isFile()) {
    throw new Error(`Staged bundle is missing backend entry: ${backendEntry}`);
  }
  if (!existsSync(webIndex) || !statSync(webIndex).isFile()) {
    throw new Error(`Staged bundle is missing web index.html: ${webIndex}`);
  }

  // Verify every local JS/CSS/modulepreload asset referenced by index.html exists.
  const indexHtml = readFileSync(webIndex, "utf8");
  const refs = extractHtmlLocalAssets(indexHtml);
  const webDistPrefix = webDistDir.endsWith(sep) ? webDistDir : `${webDistDir}${sep}`;
  for (const ref of refs) {
    const clean = decodeURIComponent(ref.split("#")[0].split("?")[0]).replace(/^\/+/, "");
    const candidate = resolve(webDistDir, clean);
    if (!candidate.startsWith(webDistPrefix) || !existsSync(candidate)) {
      throw new Error(
        `Staged web bundle is missing referenced asset "${ref}" (resolved to ${candidate})`,
      );
    }
  }

  // Verify zero OPENAI_API_KEY references inside built frontend dist.
  const scanWebDist = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        scanWebDist(fullPath);
      } else if (entry.isFile()) {
        const content = readFileSync(fullPath, "utf8");
        if (content.includes("OPENAI_API_KEY")) {
          throw new Error(
            `Forbidden secret reference "OPENAI_API_KEY" detected in built web asset: ${fullPath}`,
          );
        }
      }
    }
  };
  scanWebDist(webDistDir);

  // Verify no forbidden devDependencies in top-level node_modules.
  const nmDir = join(resolvedAppDir, "node_modules");
  if (!existsSync(nmDir)) {
    throw new Error(`Staged bundle is missing production node_modules: ${nmDir}`);
  }
  for (const entry of readdirSync(nmDir)) {
    if (FORBIDDEN_DEV_PACKAGES.has(entry)) {
      throw new Error(
        `Forbidden development or client-only package "${entry}" found in staged node_modules`,
      );
    }
  }

  // Walk entire staged app tree to verify zero .env, SQLite files, mutable data/, or symlinks.
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const relPath = relative(resolvedAppDir, fullPath);
      const lstat = lstatSync(fullPath);
      if (lstat.isSymbolicLink()) {
        throw new Error(`Unexpected symlink in staged bundle: ${relPath}`);
      }
      if (entry.isDirectory()) {
        if (relPath === "data" || relPath === "apps/api/data") {
          throw new Error(`Forbidden mutable data directory in staged bundle: ${relPath}`);
        }
        walk(fullPath);
      } else {
        for (const pattern of FORBIDDEN_FILE_PATTERNS) {
          if (pattern.test(entry.name)) {
            throw new Error(`Forbidden file "${relPath}" found in staged bundle`);
          }
        }
      }
    }
  };
  walk(resolvedAppDir);
}

/**
 * Recursively restore owner write permissions on POSIX so a previously locked
 * read-only `.app` bundle or staging directory can be replaced or cleaned up.
 * No-op on Windows or when `targetPath` does not exist.
 */
export function makeTreeWritable(targetPath) {
  if (process.platform === "win32" || !existsSync(targetPath)) {
    return;
  }
  const st = lstatSync(targetPath);
  if (st.isSymbolicLink()) {
    return;
  }
  if (st.isDirectory()) {
    chmodSync(targetPath, 0o755);
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      makeTreeWritable(join(targetPath, entry.name));
    }
  } else if (st.isFile()) {
    const mode = st.mode & 0o111 ? 0o755 : 0o644;
    chmodSync(targetPath, mode);
  }
}

/**
 * Lock an assembled `MyPersonalTutor.app` bundle to read-only permissions on POSIX:
 * - Directories: 0555 (readable and traversable, not writable)
 * - Executables (`Contents/MacOS/MyPersonalTutor`, `Contents/Resources/runtime/node/bin/node`): 0555
 * - All other regular files: 0444 (readable, not writable)
 *
 * No-op on Windows where POSIX mode bits do not model read-only executable permissions.
 */
export function finalizeMacOSAppBundlePermissions(appPath) {
  if (process.platform === "win32") {
    return;
  }
  const resolvedApp = resolve(appPath);
  const executableFiles = new Set([
    join(resolvedApp, "Contents/MacOS/MyPersonalTutor"),
    join(resolvedApp, "Contents/Resources/runtime/node/bin/node"),
  ]);

  // First ensure we can traverse the tree even if partially locked already.
  makeTreeWritable(resolvedApp);

  const lockBottomUp = (currentPath) => {
    const st = lstatSync(currentPath);
    if (st.isSymbolicLink()) {
      throw new Error(
        `Unexpected symlink in MyPersonalTutor.app bundle: ${relative(resolvedApp, currentPath)}`,
      );
    }
    if (st.isDirectory()) {
      for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
        lockBottomUp(join(currentPath, entry.name));
      }
      chmodSync(currentPath, 0o555);
    } else if (st.isFile()) {
      chmodSync(currentPath, executableFiles.has(currentPath) ? 0o555 : 0o444);
    }
  };

  lockBottomUp(resolvedApp);
}

/**
 * Assemble a complete conventional `MyPersonalTutor.app` bundle directory.
 * By default, finalizes read-only permissions (`0555` dirs/executables, `0444` files)
 * on POSIX and validates all structural, security, and permission invariants.
 */
export function assembleMacOSAppBundle({
  repoRoot = REPO_ROOT,
  outputAppPath,
  launcherBinaryPath,
  nodeBinaryPath,
  nodeLicensePath,
  infoPlistPath = DEFAULT_INFO_PLIST_PATH,
  finalizeReadOnly = true,
}) {
  const resolvedOutput = resolve(outputAppPath);
  if (!existsSync(launcherBinaryPath)) {
    throw new Error(`Missing native launcher binary: ${launcherBinaryPath}`);
  }
  if (!existsSync(nodeBinaryPath)) {
    throw new Error(`Missing embedded Node binary: ${nodeBinaryPath}`);
  }
  if (!existsSync(infoPlistPath)) {
    throw new Error(`Missing Info.plist template: ${infoPlistPath}`);
  }

  const contentsDir = join(resolvedOutput, "Contents");
  const macosDir = join(contentsDir, "MacOS");
  const resourcesDir = join(contentsDir, "Resources");
  const nodeBinDir = join(resourcesDir, "runtime/node/bin");
  const appResourcesDir = join(resourcesDir, "app");

  makeTreeWritable(resolvedOutput);
  rmSync(resolvedOutput, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(nodeBinDir, { recursive: true });

  cpSync(infoPlistPath, join(contentsDir, "Info.plist"));
  writeFileSync(join(contentsDir, "PkgInfo"), "APPL????", "utf8");

  const destLauncher = join(macosDir, "MyPersonalTutor");
  cpSync(launcherBinaryPath, destLauncher);
  if (process.platform !== "win32") {
    chmodSync(destLauncher, 0o755);
  }

  const destNode = join(nodeBinDir, "node");
  cpSync(nodeBinaryPath, destNode);
  if (process.platform !== "win32") {
    chmodSync(destNode, 0o755);
  }

  if (nodeLicensePath && existsSync(nodeLicensePath)) {
    cpSync(nodeLicensePath, join(resourcesDir, "runtime/node/LICENSE"));
  }

  const staged = stageProductionApp({
    repoRoot,
    targetAppDir: appResourcesDir,
  });

  if (finalizeReadOnly) {
    finalizeMacOSAppBundlePermissions(resolvedOutput);
  }

  validateMacOSAppBundle(resolvedOutput, { requireReadOnly: finalizeReadOnly });

  return {
    outputAppPath: resolvedOutput,
    launcherBinary: destLauncher,
    nodeBinary: destNode,
    appResourcesDir,
    copiedPackages: staged.copiedPackages,
  };
}

/** Validate a completed `MyPersonalTutor.app` directory structure and invariants. */
export function validateMacOSAppBundle(appPath, { requireReadOnly = true } = {}) {
  const resolvedApp = resolve(appPath);
  const infoPlist = join(resolvedApp, "Contents/Info.plist");
  const pkgInfo = join(resolvedApp, "Contents/PkgInfo");
  const launcherBin = join(resolvedApp, "Contents/MacOS/MyPersonalTutor");
  const nodeBin = join(resolvedApp, "Contents/Resources/runtime/node/bin/node");
  const appDir = join(resolvedApp, "Contents/Resources/app");

  for (const requiredFile of [infoPlist, pkgInfo, launcherBin, nodeBin]) {
    if (!existsSync(requiredFile) || !statSync(requiredFile).isFile()) {
      throw new Error(`MyPersonalTutor.app is missing required file: ${requiredFile}`);
    }
  }

  if (process.platform !== "win32") {
    for (const execFile of [launcherBin, nodeBin]) {
      const mode = statSync(execFile).mode;
      if ((mode & 0o111) === 0) {
        throw new Error(`Bundled executable is missing execute permissions: ${execFile}`);
      }
      if ((mode & 0o400) === 0) {
        throw new Error(`Bundled executable is not readable: ${execFile}`);
      }
      if (requireReadOnly && (mode & 0o222) !== 0) {
        throw new Error(`Bundled executable must not be writable: ${execFile}`);
      }
    }

    if (requireReadOnly) {
      const checkReadOnlyTree = (currentPath) => {
        const st = lstatSync(currentPath);
        const relPath = relative(resolvedApp, currentPath) || ".";
        if (st.isSymbolicLink()) {
          throw new Error(`Unexpected symlink in MyPersonalTutor.app bundle: ${relPath}`);
        }
        const mode = st.mode;
        if ((mode & 0o222) !== 0) {
          throw new Error(
            `Bundle entry must be read-only (non-writable): ${relPath} (mode ${(mode & 0o777).toString(8)})`,
          );
        }
        if (st.isDirectory()) {
          if ((mode & 0o500) !== 0o500) {
            throw new Error(
              `Bundle directory must be readable and traversable: ${relPath} (mode ${(mode & 0o777).toString(8)})`,
            );
          }
          for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
            checkReadOnlyTree(join(currentPath, entry.name));
          }
        } else if (st.isFile()) {
          if ((mode & 0o400) !== 0o400) {
            throw new Error(
              `Bundle file must be readable: ${relPath} (mode ${(mode & 0o777).toString(8)})`,
            );
          }
        }
      };

      checkReadOnlyTree(resolvedApp);
    }
  }

  const plistContent = readFileSync(infoPlist, "utf8");
  for (const requiredKey of [
    "<key>CFBundleExecutable</key>",
    "<string>MyPersonalTutor</string>",
    "<key>CFBundleIdentifier</key>",
    "<string>com.mypersonaltutor.app</string>",
    "<key>LSMultipleInstancesProhibited</key>",
    "<key>NSAllowsLocalNetworking</key>",
  ]) {
    if (!plistContent.includes(requiredKey)) {
      throw new Error(`Info.plist is missing required configuration: ${requiredKey}`);
    }
  }

  validateStagedProductionApp(appDir);
}
