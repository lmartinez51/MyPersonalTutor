# ADR-0006: Native macOS SwiftUI Launcher, Embedded Node.js `arm64` Runtime, and macOS Keychain Integration

- **Status:** Accepted (implemented in source; pending real-device Apple M2 / macOS Sequoia validation)
- **Date:** 2026-12-27
- **Milestone:** 07.2 — macOS Packaging, Native Launcher & Secure Credential Integration
- **Related ADRs:** [ADR-0003](ADR-0003-node22-builtin-sqlite-baseline.md), [ADR-0004](ADR-0004-local-first-runtime-and-preview-boundary.md), [ADR-0005](ADR-0005-portable-runtime-and-user-data-directories.md)

## Context

MyPersonalTutor is a private, local-first language-tutoring application built for two users (the developer and his son). Its primary end-user machine is an Apple Silicon Mac (Apple M2, `arm64`, macOS Sequoia `15.7.4`), while active development and validation also continue on Windows (`Node.js >=22.13.0`) and Linux containers.

Milestone 07.1 established the read-only install root (`APP_ROOT`) vs. per-user OS data directory boundary (`~/Library/Application Support/MyPersonalTutor` on macOS), production asset preflight, post-listen worker activation, and deterministic graceful shutdown. To deliver a non-technical macOS desktop experience without requiring the learner to install Node.js, npm, Git, or use a terminal, we must choose:

1. How the macOS `.app` launcher is implemented and how the user interacts with the web client.
2. Which Node.js binary is embedded inside `MyPersonalTutor.app` and how it is verified.
3. How `OPENAI_API_KEY` is stored and supplied to the local backend without plaintext `.env` files.
4. How private-use macOS packaging handles code signing and Gatekeeper without an Apple Developer Program account.

## Decision

### 1. Native Swift / SwiftUI macOS launcher opening the default system browser

- Implement the launcher as a small native macOS SwiftUI application (`macos/MyPersonalTutorLauncher/`, Swift Package Manager, macOS 14+ deployment target, `arm64`) rather than adopting Electron, Tauri, or an embedded WebView (`WKWebView`).
- The launcher owns the bundled local Fastify backend lifecycle (`start`, readiness confirmation via `GET http://127.0.0.1:<port>/api/ready`, status inspection, restart, and graceful `SIGTERM` shutdown with bounded `SIGKILL` fallback strictly on its own child process).
- Once readiness is confirmed (`status == "ready"`, `service == "mypersonaltutor-api"`, `checks.database == "ok"`), the launcher opens `http://127.0.0.1:<port>` in the learner's default system browser via `NSWorkspace.shared.open(_:)`.
- Using the default system browser preserves standard browser WebRTC, microphone permission prompts, audio device selection, and DevTools/update security without bundling Chromium or fighting `WKWebView` WebRTC limitations.

### 2. Official embedded Node.js `26.15.0` (`darwin-arm64`) inside `MyPersonalTutor.app`

- Embed the official prebuilt `node-v26.15.0-darwin-arm64.tar.gz` Node.js binary (specifically `bin/node` and `LICENSE`, excluding npm/headers/docs) at `MyPersonalTutor.app/Contents/Resources/runtime/node/bin/node`.
- Pin the exact version, official `nodejs.org` URLs, and SHA-256 checksum in `scripts/macos/runtime-manifest.json`, and verify downloaded archives against both the pinned manifest checksum and official `https://nodejs.org/dist/v26.15.0/SHASUMS256.txt` before extraction.
- Preserve the repository development baseline of **Node.js `>=22.13.0`** (ADR-0003) so Windows development and existing environments continue working unchanged without forced upgrades or macOS-only npm dependencies.
- Keep `node:sqlite` (`DatabaseSync`) unchanged in application code: under Node 26, `DatabaseSync` remains a supported alias for `Database` (`DEP0210` documentation-only alias; `Database === DatabaseSync` at runtime with no emitted deprecation warning), preserving compatibility with both Node 22.13+ development and the embedded Node 26.15.0 runtime.

### 3. Native macOS Keychain Services for `OPENAI_API_KEY`

- Store `OPENAI_API_KEY` exclusively in the macOS login Keychain via Apple's native `Security` framework (`SecItemAdd`, `SecItemCopyMatching`, `SecItemUpdate`, `SecItemDelete`) as a generic password (`kSecClassGenericPassword`) scoped to service `com.mypersonaltutor.app` and account `openai-api-key`.
- Protect the item with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` and `kSecAttrSynchronizable = false` so the key is never synced to iCloud Keychain and is accessible only while the Mac is unlocked.
- Inject the key into the local Node backend exclusively through `Process.environment["OPENAI_API_KEY"]` using a minimal sanitized environment dictionary (`NODE_ENV=production`, `HOST=127.0.0.1`, `PORT`, `APP_ORIGIN`, `APP_DATA_DIR`, `HOME`, `PATH`), never via command-line arguments, temporary files, bundle resources, `.env` files, or logs.
- Allow the backend to start cleanly even without a stored key so the learner can inspect saved Progress, Vocabulary, or Settings, while providing explicit first-run, replace, and remove Keychain controls in the launcher UI.

### 4. Strict read-only `.app` bundle vs. writable user data directory

- Assemble a conventional `MyPersonalTutor.app` bundle where `Contents/Resources/app/` holds only compiled production artifacts (`apps/api/dist`, `apps/web/dist`, `packages/shared/dist`) and the minimal production runtime `node_modules` closure of `@mypersonaltutor/api` (no devDependencies, no `.env`, no SQLite files, no symlinks).
- Because `apps/api/dist/config/paths.js` resolves `APP_ROOT` relative to `import.meta.url`, placing the staged app at `Contents/Resources/app/` works cleanly with zero backend path hacks, including when the bundle path contains spaces and regardless of `process.cwd()`.
- All mutable learner data continues to live in `~/Library/Application Support/MyPersonalTutor` (`0700` on newly created managed directories), keeping the `.app` bundle strictly read-only and preserving learner data across app replacements or upgrades.

### 5. Private-use local packaging without Apple Developer Program or notarization

- Because the app is strictly for private use on two machines, do not require an Apple Developer Program membership, Developer ID certificate, notarization, App Store distribution, or TestFlight.
- Build scripts produce an unsigned local `arm64` `.app` bundle by default, with an optional `--adhoc-sign` flag (`codesign --force --deep --sign -`).
- Document the standard per-app macOS Sequoia 15 authorization workflow (**System Settings -> Privacy & Security -> Security -> Open Anyway**) and explicitly forbid globally disabling Gatekeeper (`spctl --master-disable`).

### 6. Safe port-conflict and duplicate-instance handling

- Set `LSMultipleInstancesProhibited = true` in `Info.plist` and handle Dock reopen events by focusing the launcher or opening the running local URL rather than spawning a second backend.
- Before spawning the backend, probe `127.0.0.1:<port>`. If the port is occupied, never kill the external process and never silently attach to an unverified service; surface a clear recovery state allowing the user to retry or explicitly choose another local port (`127.0.0.1:<customPort>` with matching `APP_ORIGIN`).

## Consequences

### Positive

- Zero terminal usage, zero Node.js/npm/Git installation required on the target Apple M2 Mac.
- Native macOS Keychain protection with no plaintext API keys on disk or in process argument lists.
- Minimal bundle footprint (~100 MB including embedded Node `arm64`, far smaller than Electron) and native browser WebRTC reliability.
- Full preservation of the Windows Node 22 development workflow and Google AI Studio container workflow.
- Deterministic, checksum-verified Node runtime fetch and reproducible `.app` staging testable in CI/Linux even without macOS hardware.

### Negative / Trade-offs

- Compiling the Swift launcher binary (`swift build -c release --arch arm64`) and validating macOS Keychain, Finder launch, Sequoia Gatekeeper, and Safari/Chrome WebRTC must be performed directly on macOS hardware.
- Unsigned or ad-hoc signed private builds require a one-time per-app macOS Sequoia Privacy & Security approval on first launch (and ad-hoc re-signing may prompt Keychain re-authorization after rebuilding the binary).
- Upgrading the pinned embedded Node.js binary requires updating `scripts/macos/runtime-manifest.json` with a new verified `nodejs.org` SHA-256 digest and re-running the test suite under the target Node version.
