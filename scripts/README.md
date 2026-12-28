# Scripts

Place small, repeatable repository maintenance and developer scripts here. Scripts must not contain credentials or modify files outside this repository unless explicitly requested.

## macOS packaging (`scripts/macos/`)

- `runtime-manifest.json` — Pinned official Node.js `26.15.1` (`darwin-arm64`) distribution URL and verified SHA-256 checksum (`61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515`).
- `lib/stage-app.mjs` — Cross-platform Node ESM staging, checksum verification, read-only `.app` permission finalization (`0555` dirs/executables, `0444` files on POSIX), and bundle validation module.
- `fetch-node-runtime.mjs` — Downloads official Node.js `26.15.1` `darwin-arm64`, verifies its SHA-256 against both `runtime-manifest.json` and official `SHASUMS256.txt`, and extracts only `bin/node` and `LICENSE`.
- `assemble-app.mjs` — Assembles, locks read-only, and validates `MyPersonalTutor.app` (supports `--stage-only`, `--defer-readonly`, and `--finalize-readonly` for optional ad-hoc signing).
- `build-macos-app.sh` — Reproducible macOS `arm64` build script for Apple Silicon Macs (builds JS workspaces, runs `swift test`, compiles the native SwiftUI launcher, fetches/verifies embedded Node `26.15.1`, and assembles/locks `build/macos/MyPersonalTutor.app`).
