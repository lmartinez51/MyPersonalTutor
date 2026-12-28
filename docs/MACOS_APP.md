# macOS Application Guide (`MyPersonalTutor.app`)

MyPersonalTutor includes a native Apple Silicon (`arm64`) macOS launcher and reproducible `.app` bundle builder designed for private local use on macOS Sequoia (`15.7.4+`, Apple M2). The learner launches `MyPersonalTutor.app` from **Applications** or **Finder** without installing Node.js, npm, Git, or using a terminal.

> **Verification status:** Packaging scripts, official Node.js `26.15.1` SHA-256 verification, real read-only `.app` bundle assembly and permission validation, backend startup/shutdown, secret isolation, and `@mypersonaltutor/api` compatibility have been verified via automated tests on Linux under both Node.js `v22.24.0` and official Node.js `v26.15.1` (`linux-x64`). Native Swift compilation (`swift build`), `swift test`, real macOS login Keychain operations, `.app` launch from Finder, Sequoia Gatekeeper approval, Windows runner execution, and real Safari/Chrome WebRTC voice sessions remain **pending validation on their respective native platforms (Apple M2 / macOS Sequoia and Windows)**.

## Architecture overview

```text
MyPersonalTutor.app (enforced read-only bundle: 0555 dirs/executables, 0444 files)
├── Contents/
│   ├── Info.plist                              # arm64 priority, single-instance, local networking
│   ├── PkgInfo                                 # APPL????
│   ├── MacOS/
│   │   └── MyPersonalTutor                     # Native SwiftUI launcher (macOS 14+, arm64, 0555)
│   └── Resources/
│       ├── runtime/
│       │   └── node/
│       │       ├── LICENSE                     # Official Node.js license (0444)
│       │       └── bin/
│       │           └── node                    # Embedded official Node.js 26.15.1 (darwin-arm64, 0555)
│       └── app/                                # Read-only staged production app (0555 dirs / 0444 files)
│           ├── package.json
│           ├── apps/api/dist/start-production.js
│           ├── apps/web/dist/                  # Built Vite SPA assets
│           ├── packages/shared/dist/
│           └── node_modules/                   # Minimal @mypersonaltutor/api runtime deps only
└── (no .env, no SQLite database, no devDependencies, no symlinks, no writable entries)

~/Library/Application Support/MyPersonalTutor/  # Writable per-user data directory (0700 on creation)
└── mypersonaltutor.sqlite (+ WAL/SHM sidecars)

macOS Login Keychain (~/Library/Keychains/login.keychain-db)
└── Generic Password: service="com.mypersonaltutor.app", account="openai-api-key", synchronizable=false
```

### Runtime lifecycle

1. **Launch:** Opening `MyPersonalTutor.app` starts the native SwiftUI launcher (window + menu bar icon). `LSMultipleInstancesProhibited` prevents duplicate app instances; clicking the Dock icon again focuses the launcher window without spawning a second backend.
2. **Credential lookup:** The launcher reads `OPENAI_API_KEY` from the user's traditional local macOS login Keychain (never from a plaintext `.env` file). On first run without a stored key, the launcher prompts the user to enter their key or explicitly continue without a key (non-voice Progress/Vocabulary/Settings views still work).
3. **Pre-spawn port check:** Before starting the bundled Node process, the launcher probes `127.0.0.1:<port>` (default `3000`). If the port is already occupied, it never kills the external process and never silently attaches to an unverified service; if another MyPersonalTutor instance is detected, it does not auto-open the browser and instead offers an explicit **Open Existing Instance** button alongside retry and alternate-port recovery.
4. **Controlled backend startup:** The launcher spawns `Contents/Resources/runtime/node/bin/node` with `Contents/Resources/app/apps/api/dist/start-production.js` and a minimal sanitized environment (`NODE_ENV=production`, `HOST=127.0.0.1`, `PORT`, `APP_ORIGIN`, `APP_DATA_DIR`, `HOME`, `PATH`, and `OPENAI_API_KEY` when stored). The API key is never passed in CLI arguments, written to disk, or logged.
5. **Readiness confirmation:** The launcher polls `GET http://127.0.0.1:<port>/api/ready` until it receives HTTP `200` with `status == "ready"`, `service == "mypersonaltutor-api"`, and `checks.database == "ok"`, distinguishing immediate child process exit from startup timeout (cleaning up the owned child on timeout).
6. **Browser handoff:** Only after readiness of its owned backend is confirmed does the launcher open `http://127.0.0.1:<port>` in the default system browser (`NSWorkspace.shared.open`).
7. **Graceful shutdown (including during pending startup):** Quitting `MyPersonalTutor.app` (`Cmd+Q`, menu bar Quit, or macOS logout/shutdown) cancels any in-flight startup, sends `SIGTERM` strictly to its owned child Node process, waits up to 5 seconds for Fastify to stop background workers and close SQLite cleanly, and uses `SIGKILL` only as a bounded fallback on its own child PID if it fails to exit.

## Embedded Node.js runtime

- **Pinned release:** Official Node.js **`26.15.1`** (`darwin-arm64`), defined in `scripts/macos/runtime-manifest.json` (remediating the critical `JSON.parse` memory-corruption vulnerability present in `26.15.0`).
- **Official archive:** `node-v26.15.1-darwin-arm64.tar.gz`
- **Official SHA-256:** `61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515`
- **Integrity verification:** `scripts/macos/fetch-node-runtime.mjs` downloads `node-v26.15.1-darwin-arm64.tar.gz` and official `SHASUMS256.txt` from `https://nodejs.org/dist/v26.15.1/`, verifies the archive's SHA-256 against both the pinned manifest digest and official `SHASUMS256.txt`, and extracts only `bin/node` and `LICENSE`.
- **`node:sqlite` compatibility:** Application code keeps `DatabaseSync` from `node:sqlite` so Windows development on Node `>=22.13.0` works without changes. Under Node `26.15.1`, `DatabaseSync` remains a documentation-only alias (`DEP0210`) pointing to `Database` (`Database === DatabaseSync` at runtime) with no emitted deprecation warning.

## Keychain credential management

- **Implementation choice (ADR-0006):** Uses the **traditional file-based macOS login Keychain** (`~/Library/Keychains/login.keychain-db`) via native `Security` framework `SecItem` generic-password APIs (`SecItemCopyMatching`, `SecItemUpdate`, `SecItemAdd`, `SecItemDelete`).
  - **Service:** `com.mypersonaltutor.app`
  - **Account:** `openai-api-key`
  - **iCloud sync:** Explicitly disabled (`kSecAttrSynchronizable = kCFBooleanFalse`) so the API key stays local to the Mac.
  - **Why not Data Protection Keychain / `kSecAttrAccessible`:** Because this private-use app is distributed without an Apple Developer Program Team ID, Developer ID signing, or provisioning profiles, `kSecUseDataProtectionKeychain = true` is incompatible (requiring code-signing entitlements). Apple documents that `kSecAttrAccessible` attributes (including `ThisDeviceOnly` variants) apply on macOS only when Data Protection or iCloud synchronization is enabled, so this store deliberately omits unsupported `kSecAttrAccessible` attributes and does not claim Data Protection `ThisDeviceOnly` semantics.
- **Actual security properties:** The credential is stored encrypted inside the user's local macOS login Keychain (protected by the login Keychain password/unlock state and macOS file-based Keychain ACLs), never synced to iCloud Keychain, never persisted in `.env`/SQLite/logs/browser storage, and injected solely through `Process.environment["OPENAI_API_KEY"]`.
- **Supported user flows in the launcher UI:**
  - **First-run entry:** Masked (`SecureField`) entry with whitespace/control-character validation and `sk-` prefix hint before saving to the login Keychain.
  - **Replace key:** Updates the existing login Keychain item in place and restarts the backend with the updated environment.
  - **Remove key:** Deletes the login Keychain item and stops the backend until a new key is saved (or the user chooses review-only mode).
  - **Error handling:** Handles missing items, duplicate-add races, access denial, locked/unavailable Keychain, invalid stored data, and unexpected `OSStatus` errors with actionable guidance and zero plaintext disk fallback.

## Read-only bundle permissions & user data location

- `scripts/macos/lib/stage-app.mjs` enforces read-only permissions directly when assembling `MyPersonalTutor.app` on POSIX:
  - Bundle directories (`MyPersonalTutor.app`, `Contents`, `Contents/MacOS`, `Contents/Resources/**`): `0555` (readable and traversable, non-writable).
  - Bundled executables (`Contents/MacOS/MyPersonalTutor`, `Contents/Resources/runtime/node/bin/node`): `0555` (readable and executable, non-writable).
  - All other bundled files (`Info.plist`, `PkgInfo`, `LICENSE`, `Contents/Resources/app/**`): `0444` (readable, non-writable).
  - `validateMacOSAppBundle()` rejects any bundle containing writable files or directories on POSIX.
- Persistent SQLite learner data lives outside the `.app` bundle at:
  ```text
  ~/Library/Application Support/MyPersonalTutor/mypersonaltutor.sqlite
  ```
- Newly created application-managed directories are created with `0700` permissions; existing user data directories are left untouched.
- Replacing `MyPersonalTutor.app` in `/Applications` preserves all learner profiles, learning paths, sessions, summaries, observations, and vocabulary.

## Cross-platform Windows development compatibility

- Windows development continues using Node.js `>=22.13.0` and npm `>=10.8.1` with zero macOS-only npm dependencies.
- `apps/api/test/macos-packaging.test.ts` remains part of `npm test --workspace @mypersonaltutor/api` and uses platform-aware child-process shutdown: POSIX platforms assert graceful `SIGTERM` exit code `0`, while Windows preserves the full bundle staging, API readiness, persistence, origin validation, and port-conflict assertions without asserting POSIX `SIGTERM` exit-code semantics that Windows does not provide.

## Building `MyPersonalTutor.app` on macOS

### Build prerequisites (developer Mac only — not needed by the end user)

- Apple Silicon Mac (`arm64`) running macOS 14 or macOS Sequoia 15
- Xcode Command Line Tools (`xcode-select --install`, providing Swift `5.9+`)
- Node.js `>=22.13.0` and npm `>=10.8.1` (for building the workspace and running the packaging scripts)
- Internet access on first build to fetch and verify the pinned Node.js `26.15.1` `darwin-arm64` binary (subsequent builds reuse the verified local cache in `build/macos/cache/`)

### Build commands

From the repository root on macOS:

```bash
# 1. Install workspace dependencies and run JS/TS verification
npm install
npm run typecheck
npm run build
npm test --workspace @mypersonaltutor/api
npm test --workspace @mypersonaltutor/web

# 2. Run native Swift launcher unit tests
swift test --package-path macos/MyPersonalTutorLauncher

# 3. Build MyPersonalTutor.app (unsigned local arm64 read-only bundle)
./scripts/macos/build-macos-app.sh
```

Output bundle:

```text
build/macos/MyPersonalTutor.app
```

Optional ad-hoc local signing (for testing locally on the same Mac — signs first, then locks the entire `.app` tree read-only and re-verifies `codesign --verify --deep --strict`):

```bash
./scripts/macos/build-macos-app.sh --adhoc-sign
```

> **Note on unsigned vs. `--adhoc-sign`:** Neither produces an Apple-notarized build. Under the traditional macOS login Keychain, rebuilding an unsigned or ad-hoc-signed binary changes its code identity and may cause macOS to prompt for login Keychain access confirmation again after a rebuild.

To install on the learner's Mac, copy `build/macos/MyPersonalTutor.app` to `/Applications/MyPersonalTutor.app`.

## First-launch authorization on macOS Sequoia 15 (private unsigned build)

Because this is a private-use application without an Apple Developer ID certificate or notarization, macOS Gatekeeper will block the first launch of a newly copied `.app` bundle.

Use the standard **per-app** macOS Sequoia approval flow:

1. Copy `MyPersonalTutor.app` into `/Applications` (or another local folder).
2. Double-click `MyPersonalTutor.app` in Finder.
3. When macOS displays the unidentified developer / verification warning, click **Done** (or **OK**).
4. Open **System Settings -> Privacy & Security** and scroll down to the **Security** section.
5. Locate the message stating that **MyPersonalTutor** was blocked from use, then click **Open Anyway**.
6. Authenticate with Touch ID or your macOS administrator password, and confirm **Open** in the follow-up dialog.

> **Security rule:** Never disable Gatekeeper globally (do **not** run `spctl --master-disable`). Authorize only `MyPersonalTutor.app` through Privacy & Security.

## Troubleshooting

- **Port `3000` is already in use:** Close the other local service using port `3000` and click **Retry Port 3000**, or click **Use Port 3001** in the launcher. The launcher automatically sets `APP_ORIGIN=http://127.0.0.1:<port>` to match.
- **Voice tutor reports API key not configured:** Open the launcher window (or menu bar menu) and click **Set API Key…** / **Replace API Key…** to save your OpenAI API key into your macOS login Keychain.
- **Login Keychain access prompt appears after a rebuild:** Click **Always Allow** (or **Allow**) for `MyPersonalTutor` when macOS prompts after replacing an unsigned or ad-hoc-signed binary.
- **Microphone does not work in the browser:** Check **System Settings -> Privacy & Security -> Microphone** and ensure your default browser (Safari or Chrome) is allowed, then grant microphone permission when prompted for `http://127.0.0.1:<port>`.
- **Inspecting redacted diagnostics:** Open **Backend Diagnostics (secrets redacted)** in the launcher window. Output is bounded in memory and automatically scrubs `Bearer` tokens, `sk-...` keys, and `OPENAI_API_KEY=...` assignments; no log file is written to disk.

## Real-device Apple M2 / macOS Sequoia acceptance checklist

**Status: Pending native Mac hardware validation.** Complete and record results on the target Apple M2 (`arm64`) / macOS Sequoia `15.7.4` Mac before declaring Milestone 07.2 hardware-verified:

- [ ] `swift test --package-path macos/MyPersonalTutorLauncher` compiles and passes cleanly on macOS.
- [ ] `./scripts/macos/build-macos-app.sh` produces `build/macos/MyPersonalTutor.app` with embedded `arm64` Node `v26.15.1` (`file Contents/MacOS/MyPersonalTutor` and `file Contents/Resources/runtime/node/bin/node` both report `arm64`, and `Contents/Resources/runtime/node/bin/node --version` prints `v26.15.1`).
- [ ] Bundle permissions on macOS confirm `0555` on directories/executables and `0444` on files for both unsigned and `--adhoc-sign` builds (`codesign --verify --deep --strict` passes on `--adhoc-sign`).
- [ ] Copying `MyPersonalTutor.app` to `/Applications` and authorizing via Sequoia **Privacy & Security -> Open Anyway** succeeds without disabling Gatekeeper.
- [ ] Launching `MyPersonalTutor.app` from Finder on an account/shell without Node.js in `PATH` starts cleanly and opens `http://127.0.0.1:3000` in the default browser only after `/api/ready` succeeds.
- [ ] **Real macOS Login Keychain tests (both unsigned and `--adhoc-sign`):**
  - [ ] First-run credential creation stores the key in local login Keychain (`synchronizable = false`, not synced to iCloud).
  - [ ] Retrieval succeeds after quitting (`Cmd+Q`) and reopening `MyPersonalTutor.app`.
  - [ ] Replacing the existing credential updates the Keychain item and takes effect after restart.
  - [ ] Deleting the credential removes the Keychain item and returns to key-required state.
  - [ ] Access works after a normal application rebuild (confirming expected macOS ACL prompt behavior).
  - [ ] Zero fallback to plaintext `.env` files in the bundle or `~/Library/Application Support/MyPersonalTutor`.
  - [ ] Zero credential exposure in `ps aux | grep node`, diagnostics, SQLite, browser storage, or API responses.
- [ ] Read-only bundle verification: `/Applications/MyPersonalTutor.app` remains unmodified; SQLite database is created at `~/Library/Application Support/MyPersonalTutor/mypersonaltutor.sqlite` (`0700` on newly created managed directory).
- [ ] Browser WebRTC voice session works in **Safari** and **Chrome** (microphone permission, two-way live voice audio, transcript rendering, barge-in, clean disconnect, and post-session analysis).
- [ ] Learner data persists across browser refresh, full quit (`Cmd+Q`) + relaunch, and `.app` replacement.
- [ ] Quitting `MyPersonalTutor.app` (both while running and while startup is pending) leaves zero orphaned bundled `node` processes (`pgrep -fl start-production.js` returns empty).
- [ ] Occupied-port conflict on `127.0.0.1:3000` shows actionable recovery UI without killing the existing listener, never auto-attaches to an unrelated service, requires explicit user action to open an existing MyPersonalTutor instance, and recovers cleanly on an alternate port.
- [ ] Clicking `MyPersonalTutor.app` again while already running focuses the existing instance without spawning a second backend.
