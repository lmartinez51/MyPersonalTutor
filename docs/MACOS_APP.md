# macOS Application Guide (`MyPersonalTutor.app`)

MyPersonalTutor includes a native Apple Silicon (`arm64`) macOS launcher and reproducible `.app` bundle builder designed for private local use on macOS Sequoia (`15.7.4+`, Apple M2). The learner launches `MyPersonalTutor.app` from **Applications** or **Finder** without installing Node.js, npm, Git, or using a terminal.

> **Verification status:** Packaging scripts, SHA-256 verification, read-only bundle staging, backend startup/shutdown, secret isolation, and `@mypersonaltutor/api` compatibility have been verified via automated tests on Linux under both Node.js `v22.24.0` and official Node.js `v26.15.0` (`linux-x64`). Native Swift compilation, `.app` launch from Finder, macOS Keychain prompts, Sequoia Gatekeeper authorization, and real Safari/Chrome WebRTC voice sessions remain **pending real-device validation on Apple M2 / macOS Sequoia**.

## Architecture overview

```text
MyPersonalTutor.app (read-only bundle)
├── Contents/
│   ├── Info.plist                              # arm64 priority, single-instance, local networking
│   ├── PkgInfo                                 # APPL????
│   ├── MacOS/
│   │   └── MyPersonalTutor                     # Native SwiftUI launcher (macOS 14+, arm64)
│   └── Resources/
│       ├── runtime/
│       │   └── node/
│       │       ├── LICENSE                     # Official Node.js license
│       │       └── bin/
│       │           └── node                    # Embedded official Node.js 26.15.0 (darwin-arm64)
│       └── app/                                # Read-only staged production app
│           ├── package.json
│           ├── apps/api/dist/start-production.js
│           ├── apps/web/dist/                  # Built Vite SPA assets
│           ├── packages/shared/dist/
│           └── node_modules/                   # Minimal @mypersonaltutor/api runtime deps only
└── (no .env, no SQLite database, no devDependencies, no symlinks)

~/Library/Application Support/MyPersonalTutor/  # Writable per-user data directory (0700)
└── mypersonaltutor.sqlite (+ WAL/SHM sidecars)

macOS Login Keychain                            # Native Security framework storage
└── Generic Password: service="com.mypersonaltutor.app", account="openai-api-key"
```

### Runtime lifecycle

1. **Launch:** Opening `MyPersonalTutor.app` starts the native SwiftUI launcher (window + menu bar icon). `LSMultipleInstancesProhibited` prevents duplicate app instances; clicking the Dock icon again focuses the launcher or re-opens the running local app URL.
2. **Credential lookup:** The launcher reads `OPENAI_API_KEY` from the macOS login Keychain (never from a plaintext `.env` file). On first run without a stored key, the launcher prompts the user to enter their key or explicitly continue without a key (non-voice Progress/Vocabulary/Settings views still work).
3. **Pre-spawn port check:** Before starting the bundled Node process, the launcher probes `127.0.0.1:<port>` (default `3000`). If the port is already occupied, it never kills the external process and never silently attaches to an unverified service; instead, it reports the conflict and lets the user retry or pick another local port.
4. **Controlled backend startup:** The launcher spawns `Contents/Resources/runtime/node/bin/node` with `Contents/Resources/app/apps/api/dist/start-production.js` and a minimal sanitized environment (`NODE_ENV=production`, `HOST=127.0.0.1`, `PORT`, `APP_ORIGIN`, `APP_DATA_DIR`, `HOME`, `PATH`, and `OPENAI_API_KEY` when stored). The API key is never passed in CLI arguments, written to disk, or logged.
5. **Readiness confirmation:** The launcher polls `GET http://127.0.0.1:<port>/api/ready` until it receives HTTP `200` with `status == "ready"`, `service == "mypersonaltutor-api"`, and `checks.database == "ok"`, distinguishing immediate process exit from startup timeout.
6. **Browser handoff:** Only after readiness is confirmed does the launcher open `http://127.0.0.1:<port>` in the default system browser (`NSWorkspace.shared.open`).
7. **Graceful shutdown:** Quitting `MyPersonalTutor.app` (Cmd+Q, menu bar Quit, or macOS logout/shutdown) sends `SIGTERM` strictly to its owned child Node process, waits up to 5 seconds for Fastify to stop background workers and close SQLite cleanly, and uses `SIGKILL` only as a bounded fallback on its own child PID if it fails to exit.

## Embedded Node.js runtime

- **Pinned release:** Official Node.js **`26.15.0`** (`darwin-arm64`), defined in `scripts/macos/runtime-manifest.json`.
- **Integrity verification:** `scripts/macos/fetch-node-runtime.mjs` downloads `node-v26.15.0-darwin-arm64.tar.gz` and official `SHASUMS256.txt` from `https://nodejs.org/dist/v26.15.0/`, verifies the archive's SHA-256 against both the pinned manifest digest (`6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406`) and `SHASUMS256.txt`, and extracts only `bin/node` and `LICENSE`.
- **`node:sqlite` compatibility:** Application code keeps `DatabaseSync` from `node:sqlite` so Windows development on Node `>=22.13.0` works without changes. Under Node 26, `DatabaseSync` is a documentation-only alias (`DEP0210`) pointing to `Database` (`Database === DatabaseSync` at runtime) with no emitted deprecation warning.

## Keychain credential management

- Stored as a macOS Keychain generic password (`kSecClassGenericPassword`):
  - **Service:** `com.mypersonaltutor.app`
  - **Account:** `openai-api-key`
  - **Accessibility:** `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`
  - **iCloud sync:** Disabled (`kSecAttrSynchronizable = false`)
- Supported user flows in the launcher UI:
  - **First-run entry:** Masked (`SecureField`) entry with basic prefix/whitespace validation (`sk-...`) before saving to Keychain.
  - **Replace key:** Updates the Keychain item and offers/applies an immediate backend restart so the updated environment variable takes effect.
  - **Remove key:** Deletes the Keychain item and restarts the backend without `OPENAI_API_KEY`.
  - **Inaccessible Keychain:** Surfaces actionable guidance (unlock login Keychain or grant Keychain access) without crashing or falling back to plaintext disk storage.

## User data location

- Persistent SQLite learner data lives outside the `.app` bundle at:
  ```text
  ~/Library/Application Support/MyPersonalTutor/mypersonaltutor.sqlite
  ```
- Newly created application-managed directories are created with `0700` permissions.
- Replacing `MyPersonalTutor.app` in `/Applications` preserves all learner profiles, learning paths, sessions, summaries, observations, and vocabulary.

## Building `MyPersonalTutor.app` on macOS

### Build prerequisites (developer Mac only — not needed by the end user)

- Apple Silicon Mac (`arm64`) running macOS 14 or macOS Sequoia 15
- Xcode Command Line Tools (`xcode-select --install`, providing Swift `5.9+`)
- Node.js `>=22.13.0` and npm `>=10.8.1` (for building the workspace and running the packaging scripts)
- Internet access on first build to fetch and verify the pinned Node.js `26.15.0` `darwin-arm64` binary (subsequent builds reuse the verified local cache in `build/cache/`)

### Build commands

From the repository root on macOS:

```bash
# 1. Install workspace dependencies and run unit tests
npm install
npm run typecheck
npm run build
npm test --workspace @mypersonaltutor/api
npm test --workspace @mypersonaltutor/web

# 2. Run native Swift launcher unit tests
swift test --package-path macos/MyPersonalTutorLauncher

# 3. Build MyPersonalTutor.app (unsigned local arm64 bundle)
./scripts/macos/build-macos-app.sh
```

Output bundle:

```text
build/macos/MyPersonalTutor.app
```

Optional ad-hoc local signing (for testing locally on the same Mac):

```bash
./scripts/macos/build-macos-app.sh --adhoc-sign
```

> **Note on unsigned vs. `--adhoc-sign`:** Neither produces an Apple-notarized build. On macOS Sequoia, ad-hoc signing (`codesign --force --deep --sign -`) gives the binary a consistent local code signature on that machine, whereas rebuilding an unsigned or ad-hoc signed binary changes its CDHash and may cause macOS Keychain to ask for access confirmation again after a rebuild.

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

- **Port `3000` is already in use:** Close the other local service using port `3000` and click **Retry**, or enter an alternate port (for example `3001`) in the launcher and click **Retry on Port**. The launcher automatically sets `APP_ORIGIN=http://127.0.0.1:<port>` to match.
- **Voice tutor reports API key not configured:** Open the launcher window (or menu bar menu) and click **Manage API Key** to save your OpenAI API key into macOS Keychain, then restart the backend if prompted.
- **Keychain access prompt appears after an app update:** Click **Always Allow** (or **Allow**) for `MyPersonalTutor` when macOS prompts after replacing an unsigned/ad-hoc-signed binary.
- **Microphone does not work in the browser:** Check **System Settings -> Privacy & Security -> Microphone** and ensure your default browser (Safari or Chrome) is allowed, then grant microphone permission when prompted for `http://127.0.0.1:<port>`.
- **Inspecting redacted diagnostics:** Open **Diagnostics** in the launcher window. Output is bounded in memory and automatically scrubs `Bearer` tokens, `sk-...` keys, and `OPENAI_API_KEY=...` assignments; no log file is written to disk.

## Real-device Apple M2 / macOS Sequoia acceptance checklist

**Status: Pending native Mac hardware validation.** Complete and record results on the target Apple M2 (`arm64`) / macOS Sequoia `15.7.4` Mac before declaring Milestone 07.2 hardware-verified:

- [ ] `swift test --package-path macos/MyPersonalTutorLauncher` passes cleanly on macOS.
- [ ] `./scripts/macos/build-macos-app.sh` produces `build/macos/MyPersonalTutor.app` with embedded `arm64` Node `26.15.0` (`file Contents/MacOS/MyPersonalTutor` and `file Contents/Resources/runtime/node/bin/node` both report `arm64`).
- [ ] Copying `MyPersonalTutor.app` to `/Applications` and authorizing via Sequoia **Privacy & Security -> Open Anyway** succeeds without disabling Gatekeeper.
- [ ] Launching `MyPersonalTutor.app` from Finder on an account/shell without Node.js in `PATH` starts cleanly and opens `http://127.0.0.1:3000` in the default browser.
- [ ] First-run Keychain prompt saves `OPENAI_API_KEY` into macOS Login Keychain; replacing and removing the key works and survives app restart; no `.env` file is created in the bundle or `~/Library/Application Support/MyPersonalTutor`.
- [ ] `ps aux | grep node` confirms `OPENAI_API_KEY` does not appear in process command-line arguments.
- [ ] Read-only bundle verification: `/Applications/MyPersonalTutor.app` remains unmodified; SQLite database is created at `~/Library/Application Support/MyPersonalTutor/mypersonaltutor.sqlite` with `0700` directory permissions.
- [ ] Browser WebRTC voice session works in **Safari** and **Chrome** (microphone permission, two-way live voice audio, transcript rendering, barge-in, clean disconnect, and post-session analysis).
- [ ] Learner data persists across browser refresh and full quit (`Cmd+Q`) + relaunch of `MyPersonalTutor.app`.
- [ ] Quitting `MyPersonalTutor.app` leaves zero orphaned bundled `node` processes (`pgrep -fl start-production.js` returns empty).
- [ ] Occupied-port conflict on `127.0.0.1:3000` shows actionable recovery UI without killing the existing listener and recovers cleanly on an alternate port.
- [ ] Clicking `MyPersonalTutor.app` again while already running focuses the existing instance or re-opens the browser URL without spawning a second backend.
