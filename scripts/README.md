# Scripts

Place small, repeatable repository maintenance and developer scripts here. Scripts must not contain credentials or modify files outside this repository unless explicitly requested.

## macOS packaging (`scripts/macos/`)

- `runtime-manifest.json` — Pinned official Node.js `26.15.0` (`darwin-arm64`) distribution URL and verified SHA-256 checksum.
- `lib/stage-app.mjs` — Cross-platform Node ESM staging, checksum verification, and `.app` bundle validation module.
- `fetch-node-runtime.mjs` — Downloads official Node.js `26.15.0` `darwin-arm64`, verifies its SHA-256 against both `runtime-manifest.json` and official `SHASUMS256.txt`, and extracts only `bin/node` and `LICENSE`.
- `assemble-app.mjs` — Assembles and validates `MyPersonalTutor.app` (or stages `Contents/Resources/app` standalone with `--stage-only`).
- `build-macos-app.sh` — Reproducible macOS `arm64` build script for Apple Silicon Macs (builds JS workspaces, runs `swift test`, compiles the native SwiftUI launcher, fetches/verifies embedded Node `26.15.0`, and assembles `build/macos/MyPersonalTutor.app`).
