# Development Roadmap

## Product direction

MyPersonalTutor is a personal, single-learner, local-first language-tutoring application intended to run locally on the learner's own laptop (with Google AI Studio Build used for development and interactive preview).

Target personal learning structure across upcoming milestones:

- One learner profile with **Spanish** as the learner's native/support language.
- Two independent target-language learning paths (**English** and **Portuguese**), each maintaining its own CEFR level, practice sessions, vocabulary, progress, and correction preferences.
- Portuguese regional variety has not yet been selected.
- A simple, non-technical local startup and installation experience on the learner's laptop is a future delivery requirement.

## Milestone 00 — Repository Foundation (Complete)

Built the npm workspace, Fastify health API, minimal Vite client, environment validation, baseline tests, and initial project documentation.

## Milestone 01 — Backend Foundation (Complete)

- Established API module conventions, Zod request schemas, centralized error envelope, structured logging with secret redaction, and configuration validation.
- Implemented SQLite persistence, transactional migrations (`001_initial_schema`), and learner/session repositories.
- Defined learner, preference, and session domain contracts.

## Milestone 02 — Realtime Voice Vertical Slice (Complete)

- Implemented server-side ephemeral Realtime client-secret provisioning (`POST /api/realtime/client-secret`) with allowlisted models (`gpt-realtime-2.1`, `gpt-realtime-2.1-mini`) and constrained session configuration.
- Connected the browser using `RealtimeAgent`, `RealtimeSession`, and WebRTC (`@openai/agents/realtime`).
- Implemented connection lifecycle indicators, microphone permission handling, interruption/barge-in, transcript rendering, and session cleanup.
- Validated two-way voice conversation end-to-end.

## Milestone 02.5 — Local-First Runtime and Security Alignment (Complete)

- Standardized on Node.js `>=22.13.0` (verified on `v22.23.5`), npm `>=10.8.1` (`npm@10.9.9`), `@types/node` `^22.13.0`, and built-in `node:sqlite` (`DatabaseSync`) with canonical `package-lock.json`.
- Aligned single-port Fastify static serving (`apps/web/dist` + `/api/*`) with dynamic `PORT` and explicit host binding (`127.0.0.1` by default locally; `0.0.0.0` automatically in `K_SERVICE` container previews).
- Hardened `POST /api/realtime/client-secret` origin validation (reject missing `Origin`, enforce strict parsed scheme/host/port matching, remove unrestricted `Host`-header fallback, support `APP_ORIGIN` -> `APP_URL` -> local default precedence).
- Restored loopback-only Vite dev configuration (`127.0.0.1:5173` -> `127.0.0.1:3000`) for optional dual-server local development.
- Reconciled repository documentation and recorded superseding ADRs (`ADR-0003`, `ADR-0004`).

## Milestone 03 — Tutor Identity, Pedagogy, and Transcript UX (Complete)

- Canonical versioned tutor instructions (`v3.0.0`, `TUTOR_INSTRUCTIONS_VERSION`) aligned with `docs/TUTOR_PERSONALITY.md` and generated exclusively on the server.
- Full CEFR (`A1`–`C1`) adaptation, dynamic target/support language policy without hardcoded languages or regional assumptions, graduated 3-level hints, pronunciation coaching boundaries, and distinct policies for all three correction modes (`after-every-reply`, `important-mistakes-only`, `end-of-session`, noting no persisted closing report yet).
- Single source of truth between server and browser: `RealtimeClientSecretResponse.session` carries `instructionsVersion` and `instructions`, which `VoiceTutorClient` passes verbatim into `RealtimeAgent`.
- Two-panel transcript UX improvements: bounded scrollable panels, complete active-session transcript retention in memory, per-message 8-line collapse with `Show more` / `Show less`, independent intelligent auto-scroll with `Jump to latest`, stable `itemId`-based DOM reconciliation, and safe `textContent` rendering.
- New-profile defaults updated to `English` target, `Spanish` support, and explicit required CEFR selection (existing saved profiles unchanged).
- Automated tests covering canonical tutor instructions (`@mypersonaltutor/api`) and transcript mapping/auto-scroll/client instruction parity (`@mypersonaltutor/web`).

## Milestone 04A — Independent Learning Paths and Session Migration (Complete)

- Normalized local SQLite schema via forward-only transactional migration `002_independent_learning_paths`, preserving all existing learner profiles, historical sessions, and session snapshots while removing legacy target-language/CEFR/correction columns from `learner_profiles`.
- Introduced first-class `learning_paths` with case-insensitive per-learner uniqueness, automatic provisioning of `English` and `Portuguese` paths (`cefrLevel: null`, never invented) for new learners, and reconstruction of legacy historical language paths without data loss.
- Added learner-scoped path APIs (`GET /api/learners/:learnerId/paths`, `GET|PATCH /api/learners/:learnerId/paths/:pathId`), bound `POST /api/sessions` and `GET /api/sessions?learningPathId=...` to validated paths with server-owned snapshots, and bound `POST /api/realtime/client-secret` + canonical `v3.0.0` tutor instructions to `learningPathId` (rejecting unconfigured paths).
- Extended the web UI minimally with normalized learner profile controls, a visible learning-path switcher (English, Portuguese, plus labeled legacy paths), per-path CEFR/correction settings, session-start CEFR gating, active-session context locking, and a per-path recent sessions list while preserving Milestone 03 two-panel transcript UX.
- Added automated migration, repository, route, Realtime, and frontend learning-path/context-locking/cancellation tests (48 passing tests total, zero live OpenAI calls).

## Milestone 04B — Vocabulary Persistence, Spaced Repetition, and Local Data Controls (Complete)

Milestone 04B delivered four focused capabilities:

- **04B.1 — Vocabulary Management (Complete):** Path-scoped `vocabulary_items` persistence (`003_vocabulary_items`), server-side normalization and duplicate protection (active and archived), archive/restore and permanent-delete workflows, safe session-deletion provenance detaching, and manual learner-confirmed vocabulary capture from approved tutor transcript text.
- **04B.2 — Spaced Repetition (Complete):** Transactional `004_vocabulary_spaced_repetition` schema with backfilled per-item review states and immutable review event history, pure deterministic SM-2-inspired scheduling, server-enforced due-only review submissions, path-scoped due review queues, and a learner-facing `Review Due` card workflow with conflict reconciliation.
- **04B.3 — Session Learning Records (Complete):**
  - **04B.3A — Practice Session Lifecycle Recovery (Complete):** Forward-only `005_session_lifecycle_recovery` migration adding `last_activity_at` and server-owned `end_reason` (`normal_completion`, `unexpected_disconnect`, `stale_recovery`), `POST /api/sessions/:id/heartbeat` (30s client heartbeat), Fastify startup and 30s periodic stale-session recovery sweep (120s stale timeout), terminal-state protection, and clearer `Completed` vs `Interrupted` recent-session status display.
  - **04B.3B — Structured Practice Session Summaries (Complete):** Forward-only `006_practice_session_summaries` and `007_session_summary_session_id_not_null` migrations adding optional 1:1 learner-confirmed post-session reflections (`summary`, `strengths`, `corrections`, `next_session_focus`), `GET /api/sessions/:id/summary` and `PUT /api/sessions/:id/summary` enforcing terminal-session-only writes with server-authoritative timestamps, and an inline Recent Sessions reflection editor with request/context guards.
  - **04B.3C — AI-Managed Learning Observations (Complete):** Forward-only `008_learning_observations` and `009_session_learning_analysis_jobs` migrations adding path-scoped AI-generated observations (`recurring_error`, `demonstrated_strength`, `learning_strategy`), read-only session evidence links, atomic session finalization (`POST /api/sessions/:id/finalize`), bounded analysis job status polling (`GET /api/sessions/:id/analysis`), a durable local SQLite analysis worker calling a separate server-side learning analyst (`gpt-6-luna` via OpenAI Responses API with Structured Outputs and `store: false`), temporary transcript retention (max 24h TTL, cleared immediately on terminal states or parent session deletion), and learner edit/status/delete controls without manual creation or manual evidence linking.
- **04B.4 — Local Data Controls (Complete):** Versioned JSON export (`GET /api/data/export`, single SQLite read transaction, `formatVersion: 1` independent of migration numbers, excluding operational `session_learning_analysis_jobs` and raw transcripts, with `Content-Disposition` and `Cache-Control: no-store`), explicit strongly confirmed full deletion (`DELETE /api/data` requiring `"DELETE ALL DATA"`, blocking active sessions with `409 Conflict`, cascading cleanly across all learner-owned tables inside one SQLite transaction with enforced foreign keys while preserving `schema_migrations` and local config, and preventing racing analysis workers from recreating deleted rows), **Local Data & Privacy** UI controls (mutually exclusive export/delete operations, voice-start lock during deletion, complete post-deletion in-memory reset with reload-failure recovery), and privacy/external-processing disclosures.

## Milestone 05 — Learning Intelligence (Complete)

- Implemented one deterministic, path-scoped backend `LearningIntelligenceService` and read-only `LearningIntelligenceRepository` (no additional AI calls or SQLite migrations) reading active learning observations, active vocabulary card states, 30-day review rating distributions, and prioritized due vocabulary inside one consistent SQLite read transaction.
- Exposed read-only `GET /api/learners/:learnerId/paths/:pathId/learning-intelligence` (`Cache-Control: no-store`, strict learner/path ownership validation, no mutation-barrier lease) returning bounded metrics and up to 4 prioritized deterministic recommendations (`recurring_error_practice`, `vocabulary_recall`, `strength_extension`) while excluding resolved/archived records, evidence notes, vocabulary notes/examples, transcripts, and operational jobs.
- Upgraded canonical server-generated Realtime tutor instructions to `v3.1.0` (`TUTOR_INSTRUCTIONS_VERSION = "3.1.0"`), embedding bounded path-scoped `TutorLearningContext` strictly as delimited untrusted JSON (`BEGIN_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON` / `END_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON`) only when non-empty, with pedagogical discretion rules, pronunciation-scoring limits preserved, and safe fallback to baseline `v3.1.0` instructions if optional context assembly fails.
- Hardened `LocalDataMutationBarrier` with a fail-closed Fastify `onRoute` guard so any future mutating `/api/*` route must be explicitly classified before registration, while documenting the barrier's single-instance local runtime boundary.
- Added the learner-facing **Learning Focus** section in the web UI using safe `textContent`-only DOM rendering, `DataResetEpoch` + request-sequence guards, automatic refreshes on learner/path switches, vocabulary/review/observation mutations, and background analysis completion, and immediate clearing during post-deletion in-memory resets.
- Added comprehensive backend, Realtime, and frontend automated tests (zero live OpenAI calls, zero new dependencies).

## Milestone 06 — Product UI (Complete)

- Redesigned the web client into a cohesive four-workspace language-learning experience (**Practice**, **Progress**, **Vocabulary**, and **Settings & Data**) with **Practice** as the primary initial destination.
- Preserved live WebRTC voice sessions and active transcripts across workspace navigation, added in-conversation vocabulary capture, surfaced Learning Focus and session reflections in **Progress**, unified vocabulary management and spaced-repetition review in **Vocabulary**, and organized profile/path settings and local-data privacy controls in **Settings & Data**.
- Added comprehensive frontend accessibility, keyboard navigation, responsive layout, and controller lifecycle regression tests.

## Milestone 07 — Local Packaging, Delivery, and Hardening

Milestone 07 delivers a non-technical local desktop experience on macOS (primary end-user platform) while preserving Windows development/validation compatibility and Google AI Studio container workflows:

- **07.1 — Portable Local Runtime & User Data Foundation (Complete):** Separated the read-only module-relative application root (`APP_ROOT`) from writable OS-standard per-user data directories (`APP_DATA_DIR` and desktop defaults for macOS, Windows, and Linux), enforced strict 4-level storage precedence, added POSIX `0700` creation for newly created managed data directories, disabled `.env` loading in production mode, made `npm start` cross-platform production-by-default (`apps/api/dist/start-production.js`), extended production static-web preflight to validate `index.html` and all referenced local JS/CSS/module-preload assets with strict directory confinement (returning `404` for missing static asset requests), activated session recovery and background learning analysis workers strictly post-listen (`onListen`) so failed `EADDRINUSE` startups never touch SQLite or start timers, improved `EADDRINUSE` startup diagnostics, added Windows `SIGBREAK` support, verified Fastify LIFO `onClose` ordering so background workers stop before SQLite closes, and recorded [ADR-0005](decisions/ADR-0005-portable-runtime-and-user-data-directories.md).
- **07.2 — macOS Packaging, Launcher & Secure Credential Integration (Implemented in source — pending Apple M2 / macOS Sequoia hardware validation):** Added the native Swift/SwiftUI macOS launcher (`macos/MyPersonalTutorLauncher/`) using the traditional file-based macOS login Keychain (`kSecClassGenericPassword`, `kSecAttrSynchronizable = false`, without unsupported Data Protection `kSecAttrAccessible` attributes), pre-spawn port checks, `/api/ready` confirmation, default browser handoff (`NSWorkspace.shared.open`), pending-startup quit cancellation, and clean owned-child `SIGTERM`/`SIGKILL` supervision; added reproducible checksum-verified Node.js `26.15.1` (`darwin-arm64`) runtime fetch and enforced read-only `MyPersonalTutor.app` bundle packaging scripts (`scripts/macos/`); added platform-aware packaging, read-only `.app` bundle execution, secret-isolation, and Swift unit tests; and documented setup, Sequoia per-app Gatekeeper approval, and the real-device Mac validation checklist in [docs/MACOS_APP.md](MACOS_APP.md) and [ADR-0006](decisions/ADR-0006-macos-native-launcher-and-embedded-runtime.md). Native Swift compilation, real macOS login Keychain tests, Finder launch, Sequoia approval, and Safari/Chrome WebRTC verification on Apple M2 / macOS Sequoia remain required before marking 07.2 complete.
- **07.3 — Windows Development/Validation Compatibility (Planned):** Preserve and validate the Windows development and validation workflow (a Windows installer is not required).
- **07.4 — Backup, Restore, Update & Release Hardening (Planned):** Local SQLite backup and restore workflows, update/recovery handling, cost/usage guardrails, and release hardening.
- If remote or multi-user hosting is ever desired in the future, perform a separate security design (authentication, TLS, persistent remote store, distributed rate limiting) prior to any public exposure.
