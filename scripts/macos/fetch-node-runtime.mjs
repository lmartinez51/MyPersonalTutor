#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  computeFileSha256,
  loadRuntimeManifest,
  REPO_ROOT,
  verifyArchiveChecksum,
} from "./lib/stage-app.mjs";

function parseArgs(argv) {
  const args = {
    cacheDir: join(REPO_ROOT, "build/macos/cache"),
    outDir: join(REPO_ROOT, "build/macos/runtime/node"),
    manifestPath: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cache-dir" && argv[i + 1]) {
      args.cacheDir = resolve(argv[++i]);
    } else if (arg === "--out-dir" && argv[i + 1]) {
      args.outDir = resolve(argv[++i]);
    } else if (arg === "--manifest" && argv[i + 1]) {
      args.manifestPath = resolve(argv[++i]);
    }
  }
  return args;
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.text();
}

async function downloadFile(url, destinationPath) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  writeFileSync(destinationPath, buffer);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = loadRuntimeManifest(args.manifestPath);

  mkdirSync(args.cacheDir, { recursive: true });
  const archivePath = join(args.cacheDir, manifest.archiveName);
  const shasumsPath = join(args.cacheDir, `SHASUMS256-v${manifest.version}.txt`);

  let shasumsText;
  if (existsSync(archivePath) && computeFileSha256(archivePath) === manifest.sha256.toLowerCase()) {
    console.log(`Using verified cached archive: ${archivePath}`);
    if (existsSync(shasumsPath)) {
      const { readFileSync } = await import("node:fs");
      shasumsText = readFileSync(shasumsPath, "utf8");
    }
  } else {
    console.log(`Downloading official Node.js checksums from ${manifest.shasumsUrl}...`);
    shasumsText = await fetchText(manifest.shasumsUrl);
    writeFileSync(shasumsPath, shasumsText, "utf8");

    console.log(`Downloading official Node.js ${manifest.version} (${manifest.platform}-${manifest.arch}) from ${manifest.downloadUrl}...`);
    await downloadFile(manifest.downloadUrl, archivePath);
  }

  const verifiedDigest = verifyArchiveChecksum({
    filePath: archivePath,
    archiveName: manifest.archiveName,
    expectedSha256: manifest.sha256,
    shasumsText,
  });
  console.log(`Verified SHA-256 (${manifest.archiveName}): ${verifiedDigest}`);

  // Extract strictly the required runtime files (bin/node and LICENSE).
  rmSync(args.outDir, { recursive: true, force: true });
  mkdirSync(args.outDir, { recursive: true });

  const archiveMembers = manifest.requiredFiles.map(
    (relFile) => `${manifest.extractedRoot}/${relFile}`,
  );

  execFileSync(
    "tar",
    ["-xzf", archivePath, "--strip-components=1", "-C", args.outDir, ...archiveMembers],
    { stdio: "inherit" },
  );

  const extractedNodeBin = join(args.outDir, "bin/node");
  if (!existsSync(extractedNodeBin)) {
    throw new Error(`Expected extracted Node binary at ${extractedNodeBin}`);
  }
  if (process.platform !== "win32") {
    chmodSync(extractedNodeBin, 0o755);
  }

  console.log(`Extracted minimal Node.js ${manifest.version} runtime to ${args.outDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
