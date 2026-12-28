# ADR-0006: Native macOS SwiftUI Launcher, Embedded Node.js `arm64` Runtime, and Traditional macOS Login Keychain Integration

- **Status:** Accepted (implemented in source; pending real-device Apple M2 / macOS Sequoia validation)
- **Date:** 2026-12-27
- **Milestone:** 07.2 — macOS Packaging, Native Launcher & Secure Credential Integration
- **Related ADRs:** [ADR-0003](ADR-0003-node22-builtin-sqlite-baseline.md), [ADR-0004](ADR-0004-local-first-runtime-and-preview-boundary.md), [ADR-0005](ADR-0005-portable-runtime-and-user-data-directories.md)

## Context

MyPersonalTutor is a private, local-first language-tutoring application built for two users (the developer and his son). Its primary end-user machine is an Apple Silicon Mac (Apple M2, `arm64`, macOS Sequoia `15.7.4`), while active development and validation also continue on Windows (`Node.js >=22.13.0`) and Linux containers.

Milestone 07.1 established the read-only install root (`APP_ROOT`) vs. per-user OS data directory boundary (`~/Library/Application Support/MyPersonalTutor` on macOS), production asset preflight, post-listen worker activation, and deterministic graceful shutdown. To deliver a non-technical macOS desktop experience without requiring the learner to install Node.js, npm, Git, or use a terminal, we must choose:

1. How the macOS `.app` launcher is implemented and how the user interacts with the web client.
2. Which Node.js binary is embedded inside `MyPersonalTutor.app` and how it is verified.
3. How `OPENAI_API_KEY` is stored and supplied to the local backend without plaintext `.env` files, given a private unsigned / optional ad-hoc-signed distribution model.
4. How read-only bundle permissions and Gatekeeper authorization work without an Apple Developer Program membership.

## Decision

### 1. Native Swift / SwiftUI macOS launcher opening the default system browser

- Implement the launcher as a small native macOS SwiftUI application (`macos/MyPersonalTutorLauncher/`, Swift Package Manager, macOS 14+ deployment target, `arm64`) rather than adopting Electron, Tauri, or an embedded WebView (`WKWebView`).
- The launcher owns the bundled local Fastify backend lifecycle (`start`, readiness confirmation via `GET http://127.0.0.1:<port>/api/ready`, status inspection, restart, and graceful `SIGTERM` shutdown with bounded `SIGKILL` fallback strictly on its own child process, including cancellation when quitting while startup is still pending).
- Once readiness is confirmed (`status == "ready"`, `service == "mypersonaltutor-api"`, `checks.database == "ok"`), the launcher opens `http://127.0.0.1:<port>` in the learner's default system browser via `NSWorkspace.shared.open(_:)`.
- Using the default system browser preserves standard browser WebRTC, microphone permission prompts, audio device selection, and browser security updates without bundling Chromium or fighting `WKWebView` WebRTC limitations.

### 2. Official embedded Node.js `26.15.1` (`darwin-arm64`) inside `MyPersonalTutor.app`

- Embed the official prebuilt `node-v26.15.1-darwin-arm64.tar.gz` Node.js binary (specifically `bin/node` and `LICENSE`, excluding npm/headers/docs) at `MyPersonalTutor.app/Contents/Resources/runtime/node/bin/node`. Node.js `26.15.1` supersedes `26.15.0` to include the December 17, 2026 security fix for the critical `JSON.parse` memory-corruption vulnerability.
- Pin the exact version (`26.15.1`), official `nodejs.org` URLs, and official SHA-256 checksum (`61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515`) in `scripts/macos/runtime-manifest.json`, and verify downloaded archives against both the pinned manifest checksum and official `https://nodejs.org/dist/v26.15.1/SHASUMS256.txt` before extraction.
- Preserve the repository development baseline of **Node.js `>=22.13.0`** (ADR-0003) so Windows development and existing environments continue working unchanged without forced upgrades or macOS-only npm dependencies.
- Keep `node:sqlite` (`DatabaseSync`) unchanged in application code: under Node `26.15.1`, `DatabaseSync` remains a supported alias for `Database` (`DEP0210` documentation-only alias; `Database === DatabaseSync` at runtime with no emitted deprecation warning), preserving compatibility with both Node 22.13+ development and the embedded Node `26.15.1` runtime.

### 3. Traditional macOS login Keychain (`SecItem`) for `OPENAI_API_KEY`

- Store `OPENAI_API_KEY` exclusively in the user's **traditional file-based macOS login Keychain** (`~/Library/Keychains/login.keychain-db`) via Apple's native `Security` framework (`SecItemCopyMatching`, `SecItemAdd`, `SecItemUpdate`, `SecItemDelete`) as a non-synchronizable generic password (`kSecClassGenericPassword`, `kSecAttrService = "com.mypersonaltutor.app"`, `kSecAttrAccount = "openai-api-key"`, `kSecAttrSynchronizable = kCFBooleanFalse`).
- **Why the traditional login Keychain instead of the Data Protection Keychain:** On macOS, opting into the Data Protection Keychain (`kSecUseDataProtectionKeychain = true`) requires code-signing with a valid Apple Developer Team ID and Keychain Access Group / Application Identifier entitlements (failing with `errSecMissingEntitlement` on unsigned or ad-hoc-signed private builds). Furthermore, Apple documents that `kSecAttrAccessible` attributes (such as `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`) only apply on macOS when the Data Protection Keychain or iCloud synchronization (`kSecAttrSynchronizable = true`) is enabled.
- Accordingly, `KeychainCredentialStore` deliberately does **not** set `kSecUseDataProtectionKeychain = true`, does **not** set `kSecAttrSynchronizable = true` (avoiding iCloud Keychain sync), does **not** pass unsupported `kSecAttrAccessible` attributes, and does **not** claim Data Protection `ThisDeviceOnly` semantics. Protection relies on the user's encrypted local macOS login Keychain, its unlock state, and file-based macOS Keychain ACLs.
- Inject the key into the local Node backend exclusively through `Process.environment["OPENAI_API_KEY"]` using a minimal sanitized environment dictionary (`NODE_ENV=production`, `HOST=127.0.0.1`, `PORT`, `APP_ORIGIN`, `APP_DATA_DIR`, `HOME`, `PATH`), never via command-line arguments, temporary files, bundle resources, `.env` files, or logs.

### 4. Enforced read-only `.app` bundle vs. writable user data directory

- Assemble a conventional `MyPersonalTutor.app` bundle where `Contents/Resources/app/` holds only compiled production artifacts (`apps/api/dist`, `apps/web/dist`, `packages/shared/dist`) and the minimal production runtime `node_modules` closure of `@mypersonaltutor/api` (no devDependencies, no `.env`, no SQLite files, no symlinks).
- Enforce read-only permissions directly during `.app` assembly on POSIX (`finalizeMacOSAppBundlePermissions()`): all bundle directories and the two bundled executables (`Contents/MacOS/MyPersonalTutor` and `Contents/Resources/runtime/node/bin/node`) are locked to `0555` (readable/executable, non-writable), and all other regular files inside `MyPersonalTutor.app` are locked to `0444` (readable, non-writable). `validateMacOSAppBundle()` rejects any writable file or directory in the bundle. For `--adhoc-sign` builds, `build-macos-app.sh` signs first and then finalizes and validates read-only permissions (and re-verifies `codesign --verify --deep --strict`).
- Because `apps/api/dist/config/paths.js` resolves `APP_ROOT` relative to `import.meta.url`, placing the staged app at `Contents/Resources/app/` works cleanly with zero backend path hacks, including when the bundle path contains spaces and regardless of `process.cwd()`.
- All mutable learner data continues to live outside the bundle in `~/Library/Application Support/MyPersonalTutor` (`0700` on newly created managed directories), preserving learner data across app replacements or upgrades without modifying permissions on an existing user data directory.

### 5. Private-use local packaging without Apple Developer Program or notarization

- Because the app is strictly for private use on two machines, do not require an Apple Developer Program membership, Developer ID certificate, notarization, App Store distribution, or TestFlight.
- Build scripts produce an unsigned local `arm64` `.app` bundle by default, with an optional `--adhoc-sign` flag (`codesign --force --deep --sign -`).
- Document the standard per-app macOS Sequoia 15 authorization workflow (**System Settings -> Privacy & Security -> Security -> Open Anyway**) and explicitly forbid globally disabling Gatekeeper (`spctl --master-disable`).

### 6. Safe port-conflict, pending-quit, and duplicate-instance handling

- Set `LSMultipleInstancesProhibited = true` in `Info.plist` and handle Dock reopen events by focusing the launcher window rather than spawning a second backend.
- Before spawning the backend, probe `127.0.0.1:<port>`. If the port is occupied, never kill the external process and never silently attach to an unverified service; if another MyPersonalTutor instance is detected, surface an explicit user button (`Open Existing Instance`) rather than auto-opening the browser, and always offer retry or alternate local port recovery (`127.0.0.1:<customPort>` with matching `APP_ORIGIN`).
- Track pending startups and active child termination in `BackendSupervisor.needsGracefulShutdown` so quitting during startup or restart cleanly cancels the pending launch and terminates any owned child process before `AppDelegate` replies to `applicationShouldTerminate`.

## Consequences

### Positive

- Zero terminal usage, zero Node.js/npm/Git installation required on the target Apple M2 Mac.
- Embedded Node.js `26.15.1` remediates the `26.15.0` `JSON.parse` memory-corruption vulnerability while remaining SHA-256 verified against official `nodejs.org` checksums.
- Traditional macOS login Keychain integration works cleanly with unsigned and ad-hoc-signed private builds without unsupported attributes or Apple Developer Program entitlements, and without syncing secrets to iCloud.
- Enforced read-only `.app` permissions guarantee at assembly time that runtime execution cannot mutate bundled code or resources.
- Full preservation of the Windows Node 22 development workflow (including platform-aware packaging tests in the standard API test suite) and Google AI Studio container workflow.

### Negative / Trade-offs

- Compiling the Swift launcher binary (`swift build -c release --arch arm64`), running `swift test`, and validating real macOS login Keychain access, Finder launch, Sequoia Gatekeeper approval, and Safari/Chrome WebRTC must be performed directly on macOS hardware.
- Traditional file-based login Keychain ACLs may prompt the user to confirm Keychain access after rebuilding an unsigned or ad-hoc-signed binary (expected trade-off for private distribution without a paid Apple Developer Team ID).
- Unsigned or ad-hoc-signed private builds require a one-time per-app macOS Sequoia Privacy & Security approval on first launch.
