# MyPersonalTutor

**Independent Local-First AI Language Tutoring Platform**

MyPersonalTutor is a personal, single-learner, local-first language-tutoring application with a dedicated Fastify 5 backend, built-in `node:sqlite` persistence with transactional migrations, a framework-free TypeScript web client served by Fastify, and an OpenAI Realtime WebRTC voice tutor.

## Product direction

MyPersonalTutor is designed for one learner running the application locally on their own laptop (not as a commercial SaaS or public multi-user service). Google AI Studio Build is used for development and interactive preview.

Current and planned product capabilities:

- One learner profile with **Spanish** as the default native/support language.
- Independent target-language learning paths — **English** and **Portuguese** automatically provisioned for every new learner (with existing historical target languages preserved as migrated paths) — each maintaining its own CEFR level, correction preference, and practice-session history. (The preferred Portuguese regional variety has not yet been selected.)
- Per-path vocabulary items and spaced-repetition review scheduling, session lifecycle heartbeat/recovery, structured practice session summaries, AI-managed learning observations with session evidence, and local JSON data export and explicit deletion controls (Milestone 04B complete).
- Path-scoped deterministic Learning Intelligence powering **Learning Focus** practice recommendations and bounded, untrusted-data-delimited Realtime tutor context (`v3.1.0`, Milestone 05 complete).
- Integrated four-workspace language-learning interface (**Practice**, **Progress**, **Vocabulary**, and **Settings & Data**) keeping voice practice front and center, preserving live WebRTC sessions across workspace navigation, and providing contextual vocabulary capture without leaving the conversation (Milestone 06 complete).
- Portable local runtime foundation separating the read-only application root from OS-standard per-user data directories (`APP_DATA_DIR` and desktop production defaults), cross-platform production startup (`npm start`), full built-asset preflight validation, post-listen background worker activation, and deterministic graceful shutdown (Milestone 07.1 complete).
- Native Apple Silicon (`arm64`) macOS launcher (`macos/MyPersonalTutorLauncher/`), traditional macOS login Keychain credential integration, and checksum-verified embedded Node.js `26.15.1` read-only `MyPersonalTutor.app` packaging scripts (`scripts/macos/`, see [docs/MACOS_APP.md](docs/MACOS_APP.md) and [ADR-0006](docs/decisions/ADR-0006-macos-native-launcher-and-embedded-runtime.md); Milestone 07.2 implemented in source — pending Apple M2 / macOS Sequoia hardware validation; Milestones 07.3 Windows Development/Validation Compatibility and 07.4 Backup, Restore, Update & Release Hardening planned).

## Approved baseline

- **Runtime**: Node.js `>=22.13.0` (verified on `v22.24.0`) for development/builds; official embedded Node.js `26.15.1` (`darwin-arm64`) for the macOS `.app` bundle
- **Package manager**: npm `>=10.8.1` (verified on `10.9.9`, `packageManager: "npm@10.9.9"`) with npm workspaces and canonical `package-lock.json`
- **Language**: TypeScript (`@types/node` `^22.13.0`)
- **Backend**: Fastify 5 serving `/api/*` and built frontend static assets (`apps/web/dist`)
- **Frontend**: Vite 8 with framework-free TypeScript
- **Validation**: Zod 4
- **Data store**: Local SQLite via Node.js built-in `node:sqlite` (`DatabaseSync`) with transactional migrations
- **Voice AI**: OpenAI Realtime API via `@openai/agents` (`@openai/agents/realtime` WebRTC)
- **Configured Realtime models**: `gpt-realtime-2.1` (primary) and `gpt-realtime-2.1-mini` (cost-conscious alternative)

Versions and official references are tracked in [docs/TECH_BASELINE.md](docs/TECH_BASELINE.md) and [docs/decisions/README.md](docs/decisions/README.md).

## Repository layout

```text
MyPersonalTutor/
├── apps/
│   ├── api/                 # First-party Fastify backend + static frontend serving
│   └── web/                 # Browser application (Vite + TypeScript)
├── packages/
│   └── shared/              # Shared TypeScript contracts
├── macos/
│   └── MyPersonalTutorLauncher/  # Native SwiftUI macOS launcher & Keychain integration
├── docs/
│   ├── MACOS_APP.md         # macOS .app build, Keychain, Sequoia launch & validation guide
│   ├── decisions/           # Architecture Decision Records (ADR-0001..ADR-0006)
│   └── reference/           # Read-only source/reference material
├── tests/                   # Cross-workspace tests (future)
├── scripts/
│   └── macos/               # Checksum-verified Node fetch & MyPersonalTutor.app assembly
├── AGENTS.md                # Persistent coding-agent instructions
├── .env.example
└── package.json
```

## Prerequisites

- Node.js `22.13.0` or later (required for unflagged built-in `node:sqlite` and Vite 8)
- npm `10.8.1` or later
- Git
- A current Chromium-based browser or Firefox with microphone support for WebRTC voice sessions

Check installed versions:

```bash
node --version
npm --version
```

## Initial setup

From the repository root:

```bash
cp .env.example .env
npm install
```

Add `OPENAI_API_KEY` to `.env` when testing live OpenAI Realtime voice sessions. Never commit `.env` or local SQLite database files.

## Running locally

### Single-port workflow (default — matches production/local installation and AI Studio preview)

From the repository root:

```bash
npm run dev
```

This builds `@mypersonaltutor/shared` and `@mypersonaltutor/web`, then starts the Fastify API serving both `/api/*` and `apps/web/dist` on a single port:

- **On a local laptop**: binds to `127.0.0.1` by default on `PORT` (default `3000`). Open <http://127.0.0.1:3000>.
- **In Google AI Studio / Cloud Run-style containers**: when `HOST` is unset and `K_SERVICE` is detected, binds to `0.0.0.0` on the dynamically injected `PORT`.
- **Production build start** (runs in `production` mode by default across macOS, Windows, and Linux via `apps/api/dist/start-production.js`, skips repository `.env`, validates `apps/web/dist/index.html` and its referenced local JS/CSS/module-preload assets before opening SQLite, activates background workers only after binding the listening port, and stores SQLite in the OS per-user data directory unless `DATABASE_PATH` or `APP_DATA_DIR` is set):

```bash
npm run build
npm run start
```

Supply `OPENAI_API_KEY` (and optional `APP_DATA_DIR` / `PORT`) through the shell or launcher environment when starting in production mode. The server starts cleanly without `OPENAI_API_KEY`; voice sessions and post-session AI analysis report unconfigured status until a key is provided.

### Optional two-server Vite development workflow (local HMR)

If you want Vite hot reloading while working on the frontend locally, set `APP_ORIGIN=http://127.0.0.1:5173` in `.env` (required so Realtime origin validation accepts the Vite origin) and run two terminals:

Terminal 1 — API (`127.0.0.1:3000`):

```bash
npm run dev:api
```

Terminal 2 — Vite web dev server (`127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:3000`):

```bash
npm run dev:web
```

Open <http://127.0.0.1:5173>.

## Runtime, tutor, and transcript notes

- **Independent learning paths (`002_independent_learning_paths`)**: Learner profiles own `displayName` and `supportLanguage` (default `Spanish`). Each learner owns independent `learning_paths` (`English` and `Portuguese` created automatically with `cefrLevel: null`, plus any migrated legacy target languages). Each path independently stores its CEFR level, correction preference, and linked `practice_sessions`. Starting a voice session or creating a practice session requires a configured (`non-null`) CEFR level on the selected path.
- **Canonical tutor instructions (`v3.1.0`)**: Generated exclusively on the server (`apps/api/src/modules/realtime/tutor-instructions.ts`) from the saved learner profile, selected learning path, optional scenario, and optional bounded path-scoped learning context from `LearningIntelligenceService` (embedded as delimited untrusted JSON only when non-empty, with safe fallback to baseline instructions), passed to OpenAI Realtime, and returned verbatim to the browser `RealtimeAgent` so client and server instructions never diverge. See [docs/TUTOR_PERSONALITY.md](docs/TUTOR_PERSONALITY.md).
- **Learning Focus (`Milestone 05`)**: Path-scoped practice recommendations grounded in active learning observations and spaced-repetition review performance (30-day window), served via `GET /api/learners/:learnerId/paths/:pathId/learning-intelligence` and refreshed automatically across path switches, vocabulary/review/observation updates, and completed background session analysis.
- **Correction modes & `end-of-session` limitation**: All three correction modes (`after-every-reply`, `important-mistakes-only`, `end-of-session`) produce distinct pedagogical guidance. In `end-of-session` mode, a spoken review occurs only if the learner signals they are finishing before clicking **Disconnect**; no persisted end-of-session report is implemented yet.
- **Two-panel transcript UX**: The **You** and **Tutor** panels use bounded vertical scroll containers, preserve the complete active-session transcript in memory without truncation, collapse long messages (~8 lines) per message with **Show more / Show less** controls, and auto-scroll independently only when the learner is already at the bottom (showing **Jump to latest** when scrolled up).
- **SQLite `ExperimentalWarning`**: Node 22 emits `ExperimentalWarning: SQLite is an experimental feature and might change at any time` when `node:sqlite` loads. This warning is expected and intentionally not suppressed.
- **Local laptop persistence & storage precedence (`ADR-0005`)**: Learner profiles, learning paths, practice sessions, session summaries, vocabulary items, spaced-repetition reviews, and learning observations are stored locally in SQLite (`mypersonaltutor.sqlite` with WAL/SHM sidecar files). Resolution follows strict precedence independent of `process.cwd()`:
  1. Explicit `DATABASE_PATH` (`:memory:`, absolute path, or path relative to the application root).
  2. Explicit `APP_DATA_DIR` (absolute directory path; stores `mypersonaltutor.sqlite` inside it).
  3. Desktop production default (`NODE_ENV=production` outside `K_SERVICE`):
     - macOS: `~/Library/Application Support/MyPersonalTutor`
     - Windows: `%LOCALAPPDATA%\MyPersonalTutor` (fallback `~/AppData/Local/MyPersonalTutor`)
     - Linux: `$XDG_DATA_HOME/mypersonaltutor` (fallback `~/.local/share/mypersonaltutor`)
  4. Development, test, and `K_SERVICE` container default: `./data/mypersonaltutor.sqlite` under the repository root (ignored by Git).
- **Local data controls & privacy (`04B.4`)**: Use **Local Data & Privacy** in the UI (or `GET /api/data/export` and `DELETE /api/data`) to download a version-1 JSON snapshot of persistent learner records (excluding operational analysis jobs, raw transcripts, credentials, and logs) or explicitly delete all local learner data by typing `DELETE ALL DATA` when no practice session is active. Post-session transcripts held for asynchronous analysis are temporary (24-hour maximum TTL, cleared earlier on completion/failure/deletion). OpenAI Responses API calls pass `store: false` to disable platform storage, which does not guarantee zero provider-side retention. Deleting local SQLite records cannot recall an analysis request that was already transmitted to an external provider before deletion; such a request may still finish processing under the provider's applicable retention policies. Deleting local SQLite records is not forensic disk erasure and does not remove previously downloaded export files.
- **AI Studio preview persistence**: The AI Studio container filesystem is ephemeral. SQLite data in preview may survive an in-container process restart, but is wiped when the container sleeps, is recreated, or is redeployed. Treat preview data as temporary test data only.

## Verification

```bash
npm run typecheck
npm run test
npm run build
```

## API endpoints

- `GET /api/health` — liveness check (`{ status: "ok", service, version }`)
- `GET /api/ready` — dependency readiness check verifying SQLite connectivity and applied migrations
- `POST|GET /api/learners`, `GET|PATCH|DELETE /api/learners/:id` — normalized learner profile CRUD (`POST` atomically provisions initial `English` and `Portuguese` paths)
- `GET /api/learners/:learnerId/paths`, `GET|PATCH /api/learners/:learnerId/paths/:pathId` — learner-scoped independent learning path inspection and configuration
- `GET /api/learners/:learnerId/paths/:pathId/learning-intelligence` — read-only deterministic path-scoped learning-intelligence snapshot and prioritized practice recommendations (`Cache-Control: no-store`)
- `POST|GET /api/sessions`, `GET|PATCH|DELETE /api/sessions/:id` — practice session CRUD bound to `learningPathId` with server-owned snapshots and `?learnerId=` / `?learningPathId=` filtering
- `POST /api/realtime/client-secret` — origin-validated, rate-limited provisioning of short-lived OpenAI Realtime ephemeral client secrets bound to `learnerId` + `learningPathId` with bounded `v3.1.0` learning context
- `GET /api/data/export` — version-1 JSON download of all persistent learner-owned local data (single SQLite read transaction, `Cache-Control: no-store`, excludes analysis jobs and raw transcripts)
- `DELETE /api/data` — explicitly confirmed (`{ "confirmationText": "DELETE ALL DATA" }`) transactional deletion of all local learner data (rejects active sessions with `409`, preserves `schema_migrations` and local config)

## Security baseline

- Keep `OPENAI_API_KEY` exclusively on the backend; never expose it in `VITE_*` variables or client bundles.
- Browser clients receive only short-lived Realtime client credentials (`600s` TTL) and must not persist them in storage, cookies, logs, or the database.
- `POST /api/realtime/client-secret` rejects missing `Origin` headers, scheme mismatches, and non-allowlisted origins without relying on a `Host`-header fallback.
- Bind to `127.0.0.1` by default on local machines; only bind to `0.0.0.0` automatically inside verified container runtimes (`K_SERVICE`) or when explicitly configured via `HOST`.

See [docs/SECURITY.md](docs/SECURITY.md).
