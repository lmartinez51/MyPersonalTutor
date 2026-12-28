# Architecture Overview

## Product intent and boundary

MyPersonalTutor is a personal, single-learner, local-first language-tutoring application built for one learner (the developer's son). It is not intended to become a commercial SaaS product or a publicly accessible multi-user service.

Implemented and intended product structure:

- **One learner profile** (`learner_profiles`) owning `displayName` and `supportLanguage` (default **Spanish**).
- **Independent target-language learning paths** (`learning_paths`, implemented in Milestone 04A) — **English** and **Portuguese** automatically created for every new learner (with existing historical languages preserved as migrated paths) — each owning its own nullable `cefrLevel`, `correctionMode`, and linked `practice_sessions`.
- The preferred **Portuguese regional variety** has not yet been selected.
- **Implemented learning & UX features (Milestones 04B.1–06)**: per-path vocabulary management (04B.1), spaced-repetition review scheduling and due queues (04B.2), practice session lifecycle recovery (04B.3A), structured learner-confirmed session summaries (04B.3B), AI-managed learning observations with read-only session evidence generated automatically after practice sessions (04B.3C), local data export and explicit destructive reset controls (04B.4), deterministic path-scoped Learning Intelligence powering learner-facing practice recommendations and bounded Realtime tutor context (`v3.1.0`, Milestone 05), and an integrated four-workspace UI (**Practice**, **Progress**, **Vocabulary**, **Settings & Data**, Milestone 06).
- **Portable runtime foundation & macOS desktop delivery (Milestone 07)**: Milestone 07.1 separates the read-only application root from OS-standard per-user data directories, hardens production startup/asset preflight, activates background workers strictly post-listen (`onListen`), and verifies graceful shutdown ordering (see [ADR-0005](decisions/ADR-0005-portable-runtime-and-user-data-directories.md)). Milestone 07.2 adds the native SwiftUI macOS launcher (`macos/MyPersonalTutorLauncher/`), traditional macOS login Keychain credential integration, and checksum-verified embedded Node.js `26.15.1` (`darwin-arm64`) read-only `.app` bundle assembly (`scripts/macos/`, see [docs/MACOS_APP.md](MACOS_APP.md) and [ADR-0006](decisions/ADR-0006-macos-native-launcher-and-embedded-runtime.md); pending Apple M2 / macOS Sequoia hardware validation). Milestones 07.3–07.4 cover Windows Development/Validation Compatibility (07.3) and Backup, Restore, Update & Release Hardening (07.4).

OpenAI remains the external AI inference provider behind replaceable server-side provider boundaries:
- **Voice tutor (`RealtimeClientSecretProvider`)**: OpenAI Realtime API (`gpt-realtime-2.1` / `gpt-realtime-2.1-mini`) for low-latency speech-to-speech tutoring.
- **Post-session learning analyst (`LearningAnalysisProvider`)**: OpenAI Responses API (`POST /v1/responses`) using `gpt-6-luna` (configurable via `OPENAI_LEARNING_ANALYSIS_MODEL`) with Structured Outputs and `store: false` for asynchronous post-session observation extraction.

## High-level components

```text
macOS Native Launcher (macos/MyPersonalTutorLauncher — SwiftUI, login Keychain, child process supervision)
  | spawns bundled Node 26.15.1 (darwin-arm64) -> validates GET /api/ready -> opens default browser
  v
Browser (apps/web — built static bundle served by Fastify, or optional local Vite dev)
  | same-origin /api requests
  v
MyPersonalTutor API (Fastify 5, single port)
  |-- Static web plugin: serves apps/web/dist (non-/api routes)
  |-- Tutor domain: canonical persona (v3.1.0), CEFR adaptation, correction policy, bounded persisted learning context
  |-- Realtime module: strict origin checks + path-bound short-lived client-secret provisioning
  |-- Learning domain: normalized learner profiles, independent learning paths, practice sessions, structured session summaries, AI-managed learning observations & read-only session evidence, vocabulary, spaced-repetition reviews
  |-- Learning intelligence: deterministic path-scoped snapshot & recommendations (GET /api/learners/:learnerId/paths/:pathId/learning-intelligence) + bounded Realtime context
  |-- Session recovery worker: startup + 30s periodic sweep recovering stale active sessions (>120s without heartbeat)
  |-- Learning analysis worker: bounded local worker processing durable SQLite post-session analysis jobs via Responses API (gpt-6-luna, store: false)
  |-- Local data controls: versioned JSON export (GET /api/data/export), confirmed full reset (DELETE /api/data), and single-instance LocalDataMutationBarrier with fail-closed mutating-route coverage
  |-- Persistence adapter: built-in node:sqlite (DatabaseSync + transactional migrations 001..009)
  |
  +---- OpenAI Realtime API (live voice tutor via ephemeral client secret)
  |       ^
  |       | browser WebRTC media/data connection
  |       +-------------------------------- Browser
  |
  +---- OpenAI Responses API (server-side post-session learning analyst, gpt-6-luna, store: false)
```

The API does not relay the live audio stream in the browser-first WebRTC design. It validates origin, learner ownership, and learning-path settings, creates the short-lived client secret server-side, and owns application policy. Browser-to-OpenAI WebRTC provides low-latency speech-to-speech interaction.

## Workspace responsibilities

- `apps/api`: HTTP API, environment validation, host/origin security policy, static frontend serving, tutor/session orchestration, and `node:sqlite` persistence adapters.
- `apps/web`: presentation, microphone permission UX, learning-path selector and configuration controls, Realtime WebRTC client lifecycle (`@openai/agents/realtime`), two-panel transcript rendering, and per-path recent sessions.
- `packages/shared`: shared request/response TypeScript contracts. Keep server-only values and secrets out of this package.
- `macos/MyPersonalTutorLauncher`: native macOS Swift/SwiftUI launcher supervising the embedded Node production backend, integrating the traditional macOS login Keychain, confirming `/api/ready`, and launching the default system browser.
- `scripts/macos`: reproducible SHA-256-verified Node.js `26.15.1` (`darwin-arm64`) download and enforced read-only `MyPersonalTutor.app` bundle assembly scripts.
- `docs`: architecture, ADRs, macOS app guide, tutor personality policy, security baseline, roadmap, and verified technology baseline.

## Execution topologies

### 1. Single-port Fastify serving (primary workflow)

- **Local laptop (final target runtime — `npm start` / desktop production)**:
  - Runs `apps/api/dist/start-production.js`, which defaults `NODE_ENV` to `"production"` across macOS, Windows, and Linux without shell-specific syntax.
  - Resolves `APP_ROOT` exclusively from `import.meta.url` (independent of `process.cwd()`), preflights `apps/web/dist/index.html` and all referenced local JS/CSS/module-preload assets (enforcing strict directory confinement) before opening SQLite or binding the socket, and skips repository `.env` loading (reading configuration exclusively from launcher/process environment variables).
  - Fastify binds to `127.0.0.1` by default on `PORT` (default `3000`), serving `apps/web/dist` and `/api/*` from the same origin (`http://127.0.0.1:3000`) while returning `404` for missing static asset requests instead of silently falling back to `index.html`. If the port is occupied (`EADDRINUSE`), startup fails with an actionable diagnostic naming the configured local address without activating background workers, switching ports, or terminating other processes.
  - Background workers (stale-session recovery and post-session learning analysis) start only via Fastify's `onListen` hook after the server acquires its listening socket.
  - SQLite persists learner data in the OS-standard per-user directory (`~/Library/Application Support/MyPersonalTutor` on macOS, `%LOCALAPPDATA%\MyPersonalTutor` with `~/AppData/Local/MyPersonalTutor` fallback on Windows, `$XDG_DATA_HOME/mypersonaltutor` or `~/.local/share/mypersonaltutor` on Linux), overridable via `APP_DATA_DIR` or explicit `DATABASE_PATH`.
  - Graceful shutdown handles `SIGINT` and `SIGTERM` idempotently (plus `SIGBREAK` on Windows) and stops background recovery and learning-analysis workers before closing the owned SQLite connection.
- **Local development & Google AI Studio Build (`npm run dev`)**:
  - Runs `apps/api/src/server.ts` in development mode, loading `<REPO_ROOT>/.env` when present (host environment variables take precedence) and defaulting SQLite to `<REPO_ROOT>/data/mypersonaltutor.sqlite`.
  - In Google AI Studio Build, detects the container runtime via `K_SERVICE`, preserves `<REPO_ROOT>/data/mypersonaltutor.sqlite`, binds to `0.0.0.0` on the dynamically injected `PORT`, and resolves allowed Realtime browser origin from `APP_URL` when `APP_ORIGIN` is unset.
  - **Persistence caveat**: The AI Studio container `overlay` filesystem is ephemeral. SQLite data may survive an in-container process restart, but is wiped on container sleep, recreation, or redeployment. Treat preview data as temporary test data only.

### 2. Optional two-server local Vite development workflow

- Fastify API (`npm run dev:api`): `127.0.0.1:3000`
- Vite dev server (`npm run dev:web`): `127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:3000`
- Requires explicitly setting `APP_ORIGIN=http://127.0.0.1:5173` so Realtime client-secret origin validation accepts the Vite origin.

## Design principles

1. **Backend-owned policy:** the server is authoritative for allowed models, session limits, origin checks, tutor instructions, learning-path ownership, and persisted session snapshots.
2. **Client is untrusted:** browser input, transcripts, and client state are untrusted. Validate every API boundary with Zod and ignore client-supplied language/CEFR/correction overrides on session creation.
3. **Ephemeral credentials:** long-lived OpenAI credentials never leave the API process.
4. **Local-first persistence:** learner data belongs in local SQLite on the learner's own laptop — no remotely managed database or SaaS sync.
5. **Provider isolation:** keep OpenAI API interactions behind narrow provider interfaces (`RealtimeClientSecretProvider`).
6. **Observable, not invasive:** log operational metadata and error codes with secret redaction, never raw audio or full transcripts by default.
7. **Incremental delivery:** validate each milestone before adding complexity.

## Realtime session lifecycle and recovery (Milestones 02, 03, 04A, and 04B.3A)

1. Browser calls `POST /api/realtime/client-secret` on the MyPersonalTutor API with `learnerId`, `learningPathId`, optional `scenario`, and allowlisted `model`.
2. API validates the `Origin` header strictly, enforces the in-memory rate limit, loads the learner profile and verifies `learningPathId` belongs to that learner and has a non-null `cefrLevel`, loads optional bounded path-scoped `TutorLearningContext` from `LearningIntelligenceService` (falling back safely to baseline instructions on unexpected intelligence errors), and generates canonical server-side tutor instructions (`v3.1.0`).
3. API calls OpenAI's `/v1/realtime/client_secrets` endpoint using the server-side `OPENAI_API_KEY` (`600s` TTL).
4. API returns only the ephemeral `clientSecret`, expiration timestamp, selected model, and non-secret session metadata (including `learningPathId` and the exact canonical `instructions`).
5. Browser constructs `RealtimeAgent` (using the exact server-generated `instructions`) and `RealtimeSession` (`@openai/agents/realtime`) and connects directly to OpenAI via WebRTC.
6. Browser consumes SDK events for connection state, user/tutor transcripts, interruptions/barge-in, and disconnects, recording practice session metadata via `POST /api/sessions` bound to `learnerId` and `learningPathId`.
7. Once `POST /api/sessions` persists the `active` session, the browser sends a lightweight server-timed liveness heartbeat (`POST /api/sessions/:id/heartbeat`, no transcript content) every **30 seconds**, clearing the timer immediately on Stop, unexpected disconnect, or page teardown.
8. Server-owned termination assigns `end_reason`: `normal_completion` when completed via Stop, `unexpected_disconnect` when cancelled after an unexpected disconnect, and `stale_recovery` when Fastify's startup/30-second periodic recovery sweep atomically cancels active sessions whose `last_activity_at` is at least **120 seconds** old.

## Post-session AI learning analysis (Milestone 04B.3C)

1. **Two-model separation**: The Realtime voice model (`gpt-realtime-2.1` / `gpt-realtime-2.1-mini`) remains dedicated exclusively to live conversation. A separate server-side learning analyst (`gpt-6-luna` via OpenAI Responses API, `POST /v1/responses`, strict Structured Outputs JSON Schema, `store: false`, no tools) analyzes completed or unexpectedly disconnected sessions asynchronously.
2. **Atomic finalization & durable local job queue**: When a voice session ends (Stop -> `completed / normal_completion`, unexpected disconnect -> `cancelled / unexpected_disconnect`), the browser snapshots the ordered in-memory session transcript and calls `POST /api/sessions/:id/finalize`. In one SQLite transaction, the backend finalizes the session and records a durable job in `session_learning_analysis_jobs` (`queued` when transcript is non-empty and within bounds, or `skipped` when empty, already stale-recovered, or oversized).
3. **Bounded worker & transactional persistence**: A bounded in-process worker (concurrency `1`, lease recovery on startup/maintenance, exponential backoff up to `4` attempts for retryable failures, immediate fail-fast for non-retryable errors) calls the learning analyst with session metadata, ordered transcript, and current active path observations (omitting personal identifiers such as learner display names). Returned proposals are strictly validated and applied atomically (creating up to 3 new observations and/or appending evidence to up to 5 existing active same-path observations). If the parent session or job was deleted before completion, `applyProposalAndComplete()` returns `false` without creating any rows and the worker logs a skipped persistence outcome rather than completion.
4. **Temporary transcript retention & deletion policy**:
   - Transcripts are **not** stored as permanent learner history. They are held only inside `session_learning_analysis_jobs.transcript_payload` while a job is `queued` or `processing`, with a hard **24-hour maximum TTL** (`expires_at`).
   - A database `CHECK` constraint guarantees `transcript_payload IS NULL` for all terminal statuses (`completed`, `failed`, `skipped`). Payloads are cleared immediately on completion, terminal failure, or 24-hour expiration, and cascade-deleted if the parent `practice_sessions` row is deleted.
   - Transcripts are never logged by Fastify/Pino and never returned by `GET /api/sessions/:id/analysis`.
   - **External provider caveat**: Requests to OpenAI Responses API always pass `store: false`, which disables OpenAI platform response storage, but `store: false` alone does not guarantee zero provider-side retention (for example, abuse monitoring or account-level retention settings). Deleting local SQLite records cannot recall an analysis request that was already transmitted to an external provider before deletion; such a request may still finish processing under the provider's applicable retention policies.
5. **Learner ownership & controls**: Learners do not manually create observations or add/remove evidence links. They can inspect automatically generated observations and read-only session evidence history, edit titles/descriptions, resolve (`recurring_error` only), archive/restore, or permanently delete observations.
6. **Milestone 05 consumption**: Active observations and spaced-repetition performance feed the deterministic `LearningIntelligenceService` described below, powering both the learner-facing **Learning Focus** view and bounded Realtime `v3.1.0` tutor context.

## Local Data Controls (Milestone 04B.4)

1. **Versioned JSON export (`GET /api/data/export`)**:
   - Reads all persistent learner-owned records in a single SQLite read transaction with explicit column projections and deterministic ordering across all learner profiles.
   - Emits version-1 JSON directly at the response root (`format: "mypersonaltutor-data-export"`, `formatVersion: 1`, `exportedAt`, and `data` containing `learners`, `learningPaths`, `practiceSessions`, `sessionSummaries`, `vocabularyItems`, `vocabularyReviewStates`, `vocabularyReviewEvents`, `learningObservations`, and `learningObservationEvidence`). The export schema version is intentionally decoupled from SQLite migration numbers.
   - Sets `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename="mypersonaltutor-export-YYYY-MM-DD.json"`, and `Cache-Control: no-store`, and never logs exported payloads.
   - Deliberately excludes `session_learning_analysis_jobs`, raw transcripts, raw audio, API keys/credentials, application logs, `schema_migrations`, and environment configuration.
2. **Explicit destructive deletion (`DELETE /api/data`)**:
   - Requires an exact server-validated JSON confirmation body (`{ "confirmationText": "DELETE ALL DATA" }`).
   - Ensures `PRAGMA foreign_keys = ON` is active on both owned and injected database connections (`registerDatabase()` and `LocalDataRepository.deleteAllLearnerData()`).
   - Checks inside the same SQLite transaction whether any `practice_sessions` row has `status = 'active'` and rejects with `409 Conflict` without mutating any data if a session is still active.
   - Executes `DELETE FROM learner_profiles` inside one SQLite transaction, relying on enforced foreign-key `ON DELETE CASCADE` constraints across all learner-owned tables (including `learning_paths`, `practice_sessions`, `practice_session_summaries`, `vocabulary_items`, `vocabulary_review_states`, `vocabulary_review_events`, `learning_observations`, `learning_observation_evidence`, and pending `session_learning_analysis_jobs`).
   - Preserves `schema_migrations`, the SQLite database file and schema, and `.env`/runtime configuration so the app immediately returns to a clean empty-learner state ready for new profiles.
   - If a background learning analysis job was already claimed before deletion, `applyProposalAndComplete()` verifies the job still exists in `processing` state before writing, preventing stale worker results from recreating deleted records.
   - Coordinates in-flight learner-owned write requests with `DELETE /api/data` via `LocalDataMutationBarrier`, backed by a fail-closed Fastify `onRoute` registration guard requiring every mutating `/api/*` route (`POST`, `PUT`, `PATCH`, `DELETE`) to be explicitly classified while leaving read-only `GET` routes unblocked.
   - **Single-instance runtime boundary**: `LocalDataMutationBarrier` coordinates concurrency within the single Fastify API process used by this local-first application; it is not a distributed multi-process or multi-host lock.
3. **Browser UX & privacy disclosures**:
   - The **Local Data & Privacy** section serializes **Export My Data** and **Delete All Local Data** so they cannot run concurrently, blocks new voice sessions while deletion is in flight (including the discard-and-start confirmation flow and async credential/connect continuations), and disables destructive controls during active voice sessions.
   - On failed deletion (including `409`, network errors, or malformed responses), browser-side state and confirmation input are preserved untouched.
   - On confirmed server deletion, a centralized in-memory reset clears all learner-owned UI slices (including **Learning Focus**), stops timers, and advances a monotonic reset epoch so pre-deletion async responses cannot repopulate stale records; if the subsequent learner-list reload fails, the app stays cleanly empty, keeps the deletion success notice truthful, and offers one-click refresh recovery.
   - Surfaces clear disclosures covering local SQLite storage, 24-hour temporary transcript TTL for analysis jobs, the OpenAI `store: false` caveat, the fact that deleting local SQLite records cannot recall an already-transmitted external analysis request, and the fact that SQLite row deletion is not forensic disk erasure and does not remove previously downloaded export files.

## Learning Intelligence (Milestone 05)

1. **Single deterministic backend source (`LearningIntelligenceService` + `LearningIntelligenceRepository`)**:
   - Performs zero AI calls and introduces no new SQLite tables (reusing indexed tables from migrations `001`–`009`).
   - Reads active path-scoped observations, active vocabulary counts and all four card states (`new`, `learning`, `review`, `relearning`), 30-day active review rating distributions (`again`, `hard`, `good`, `easy`), and a prioritized sample of due active vocabulary items inside one consistent SQLite read transaction.
   - Applies strict deterministic bounds: `30`-day review window, up to `3` active observations per kind (ordered by `evidence_count DESC, updated_at DESC, id ASC`), up to `5` due active vocabulary items (prioritizing `relearning` and lapsed/difficult cards before `learning`, `review`, and `new`), bounded sanitized text fields, and up to `4` prioritized practice recommendations (`recurring_error_practice`, `vocabulary_recall`, `strength_extension`).
   - Strictly isolates each `learningPathId` and excludes archived vocabulary, resolved/archived observations, observation evidence notes, vocabulary `notes`/`exampleSentence`/`sourceSessionId`, transcripts, and operational analysis jobs.
2. **Read-only learner API (`GET /api/learners/:learnerId/paths/:pathId/learning-intelligence`)**:
   - Validates UUID parameters and learner-path ownership, returns `{ data: LearningIntelligenceSnapshot }` with `Cache-Control: no-store`, and never acquires a `LocalDataMutationBarrier` mutation lease.
3. **Realtime tutor integration (`v3.1.0`)**:
   - `ClientSecretService` invokes the same `LearningIntelligenceService.getTutorContextForPath()` and passes the bounded `TutorLearningContext` into `buildTutorInstructions()`.
   - When non-empty, context is embedded strictly as single-line JSON delimited by `BEGIN_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON` and `END_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON` with control-character/delimiter sanitization and explicit untrusted-data and pedagogical-discretion instructions. When empty, baseline `v3.1.0` instructions are produced verbatim without an empty context block.
   - If optional learning-intelligence loading throws unexpectedly, `ClientSecretService` logs safe operational metadata (`learnerId`, `learningPathId`, `errorType`) and falls back cleanly to baseline `v3.1.0` instructions so voice sessions remain available.
4. **Learning Focus UI (`apps/web`)**:
   - Displays path-scoped recommendations and a concise metrics summary above **Learning Observations** using `textContent`-only DOM rendering.
   - Uses `DataResetEpoch` and monotonic request-sequence guards to prevent stale cross-path or pre-deletion responses from overwriting current state, refreshes automatically after learner/path switches, vocabulary/review/observation mutations, and background analysis completion, and clears immediately on post-deletion reset.

## Persistence model (Milestones 04A and 04B.1–04B.4 implemented)

- **Implemented (`001_initial_schema` through `009_session_learning_analysis_jobs`)**:
  - `learner_profiles`: `id`, `display_name`, `support_language`, `created_at`, `updated_at`.
  - `learning_paths`: `id`, `learner_id` (FK -> `learner_profiles`), `target_language` (case-insensitive unique per learner), nullable `cefr_level`, `correction_mode`, `created_at`, `updated_at`.
  - `practice_sessions`: `id`, `learner_id`, `learning_path_id` (FK -> `learning_paths`), `topic`, `status`, `end_reason` (`normal_completion` | `unexpected_disconnect` | `stale_recovery` | `NULL`), immutable session snapshots (`target_language`, `support_language`, `cefr_level`, `correction_mode`), legacy `summary_notes` (preserved untouched for backward compatibility), `last_activity_at` (partially indexed for `status = 'active'`), and timestamps.
  - `practice_session_summaries`: optional 1:1 learner-confirmed structured reflection (`session_id` `TEXT NOT NULL PRIMARY KEY` / FK -> `practice_sessions(id) ON DELETE CASCADE`, non-empty `summary`, `strengths`, `corrections`, `next_session_focus`, server-authoritative `created_at` and `updated_at`), editable via `GET|PUT /api/sessions/:id/summary` for terminal (`completed` or `cancelled`) sessions without raw transcript storage or AI generation.
  - `learning_observations` & `learning_observation_evidence`: AI-created path-scoped observations (`recurring_error`, `demonstrated_strength`, `learning_strategy`) with database-enforced status rules (`resolved` allowed only for `recurring_error`), derived `evidenceCount`, and read-only session evidence associations enforced by composite same-path foreign keys (`(observation_id, learning_path_id)` and `(session_id, learning_path_id)` with `ON DELETE CASCADE`). Deleting a practice session removes only its evidence rows while preserving the observation; deleting an observation removes its evidence rows while preserving the practice session.
  - `session_learning_analysis_jobs`: 1:1 per-session durable analysis queue (`session_id TEXT NOT NULL PRIMARY KEY`, composite same-path FK `(session_id, learning_path_id) REFERENCES practice_sessions(id, learning_path_id) ON DELETE CASCADE`) tracking analysis lifecycle (`queued`, `processing`, `completed`, `failed`, `skipped`), bounded attempts/leases, 24-hour expiration, and temporary `transcript_payload` enforced to `NULL` on terminal states.
  - `vocabulary_items`, `vocabulary_review_states`, `vocabulary_review_events`: path-scoped vocabulary entries with normalized duplicate protection, deterministic SM-2-inspired spaced-repetition state, and append-only review history.
  - **Local data controls (`04B.4`)**: `LocalDataRepository` provides single-transaction version-1 JSON export (`GET /api/data/export`) of persistent learner tables and single-transaction cascade deletion (`DELETE /api/data`) guarded against active sessions while preserving `schema_migrations`.
