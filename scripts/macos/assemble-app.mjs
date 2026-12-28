#!/usr/bin/env node
import { join, resolve } from "node:path";
import {
  assembleMacOSAppBundle,
  finalizeMacOSAppBundlePermissions,
  REPO_ROOT,
  stageProductionApp,
  validateMacOSAppBundle,
} from "./lib/stage-app.mjs";

function parseArgs(argv) {
  const args = {
    stageOnly: false,
    deferReadOnly: false,
    finalizeReadOnly: false,
    output: join(REPO_ROOT, "build/macos/MyPersonalTutor.app"),
    launcher: undefined,
    nodeBin: join(REPO_ROOT, "build/macos/runtime/node/bin/node"),
    nodeLicense: join(REPO_ROOT, "build/macos/runtime/node/LICENSE"),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--stage-only") {
      args.stageOnly = true;
    } else if (arg === "--defer-readonly") {
      args.deferReadOnly = true;
    } else if (arg === "--finalize-readonly") {
      args.finalizeReadOnly = true;
    } else if (arg === "--output" && argv[i + 1]) {
      args.output = resolve(argv[++i]);
    } else if (arg === "--launcher" && argv[i + 1]) {
      args.launcher = resolve(argv[++i]);
    } else if (arg === "--node-bin" && argv[i + 1]) {
      args.nodeBin = resolve(argv[++i]);
    } else if (arg === "--node-license" && argv[i + 1]) {
      args.nodeLicense = resolve(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete argument: "${arg}"`);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.finalizeReadOnly) {
    finalizeMacOSAppBundlePermissions(args.output);
    validateMacOSAppBundle(args.output, { requireReadOnly: true });
    console.log(`Finalized read-only permissions and validated ${args.output}.`);
    return;
  }

  if (args.stageOnly) {
    const staged = stageProductionApp({
      repoRoot: REPO_ROOT,
      targetAppDir: args.output,
    });
    console.log(
      `Staged production app at ${staged.targetAppDir} (${staged.copiedPackages.length} runtime packages).`,
    );
    return;
  }

  if (!args.launcher) {
    throw new Error(
      'Missing --launcher <path> argument pointing to compiled macOS arm64 "MyPersonalTutor" binary.',
    );
  }

  const result = assembleMacOSAppBundle({
    repoRoot: REPO_ROOT,
    outputAppPath: args.output,
    launcherBinaryPath: args.launcher,
    nodeBinaryPath: args.nodeBin,
    nodeLicensePath: args.nodeLicense,
    finalizeReadOnly: !args.deferReadOnly,
  });

  console.log(
    `Assembled and validated ${result.outputAppPath} (${result.copiedPackages.length} runtime packages, readOnly=${!args.deferReadOnly}).`,
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
