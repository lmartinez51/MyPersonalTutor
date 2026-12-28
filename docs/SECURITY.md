# Security Baseline

## Scope

MyPersonalTutor is a personal, single-learner, local-first language-tutoring application intended to run on the learner's own laptop. Google AI Studio Build is used only for development and temporary interactive preview.

This document does **not** represent an approved security model for public Cloud Run deployment, multi-user hosting, or Internet-facing exposure.

## Secrets

- Store the long-lived `OPENAI_API_KEY` exclusively in the backend server process environment (repository `.env` during local development, macOS Keychain-backed launcher environment variables in `MyPersonalTutor.app`, or server-side secrets in AI Studio preview).
- Production runs (`NODE_ENV=production` / `npm start`) never read repository `.env` and never write a plaintext `.env` file into the user data directory or `.app` bundle.
- On macOS (`MyPersonalTutor.app`), `OPENAI_API_KEY` is stored exclusively in the user's traditional file-based macOS login Keychain via Apple's native `Security` framework (`kSecClassGenericPassword`, `kSecAttrSynchronizable = false`, never synced to iCloud Keychain, and without unsupported Data Protection `kSecAttrAccessible` attributes) and injected into the child Node backend solely via `Process.environment` (never CLI arguments, temporary files, or logs). Launcher in-memory diagnostics scrub `Bearer`, `sk-...`, and `OPENAI_API_KEY=` patterns.
- Private unsigned macOS builds must be authorized strictly per-app via macOS Sequoia **System Settings -> Privacy & Security -> Security -> Open Anyway**; never disable Gatekeeper globally (`spctl --master-disable`).
- `.env` and `.env.*` (except `.env.example`) must remain ignored by Git.
- Never define `VITE_OPENAI_API_KEY` or any other browser-exposed secret variable.
- Never send a long-lived API key to the browser or include secrets in `apps/web/dist`.
- Realtime client secrets are short-lived bearer credentials (`600s` TTL): return only what the browser needs, do not persist them in browser storage or the database, and do not log them.

## Host binding and network boundary

- **Local execution (default)**: Fastify binds to `127.0.0.1` by default when no explicit `HOST` or cloud container marker is present.
- **Container preview execution**: When `HOST` is not explicitly set and the verified Google Cloud container marker (`K_SERVICE`) is present (as in Google AI Studio Build), Fastify binds to `0.0.0.0` on the dynamically injected `PORT` so the platform preview proxy can reach the server.
- **Explicit override**: `HOST` accepts only an allowlisted set of bind addresses (`0.0.0.0`, `127.0.0.1`, `localhost`, `::1`).
- **Single-port serving**: Fastify serves `apps/web/dist` and `/api/*` from the same origin. Do not add wildcard CORS.
- **Optional local Vite dev server**: `apps/web/vite.config.ts` binds strictly to `127.0.0.1:5173` and proxies `/api` to `http://127.0.0.1:3000`. It is not exposed in cloud previews.

## Realtime client-secret origin validation

`POST /api/realtime/client-secret` enforces strict browser origin validation and in-memory rate limiting (`15 requests / 60s`):

1. Requests without an `Origin` header are rejected (`403 FORBIDDEN_ORIGIN`).
2. `Origin` headers must parse as a strict canonical `http://` or `https://` origin (`scheme://host[:port]` with no path, query, fragment, or userinfo).
3. Origins must exactly match an explicitly allowed application origin — including exact scheme (`http` vs `https`), hostname, and port. Arbitrary `Host`-header fallbacks are not permitted.
4. Effective origin precedence:
   - Explicit `APP_ORIGIN`, when configured.
   - Verified AI Studio `APP_URL`, when `APP_ORIGIN` is not configured.
   - Safe local single-port default (`http://127.0.0.1:<PORT>`).
   - For the optional two-server local Vite workflow, explicitly set `APP_ORIGIN=http://127.0.0.1:5173`.
   - In a verified cloud preview container (`K_SERVICE` + `APP_URL`), the normalized `APP_URL` preview origin is explicitly permitted even if a local `APP_ORIGIN` was carried over in environment settings.

## Learner privacy and local persistence

- Persistent learner data lives in SQLite on the learner's local machine: in desktop production mode (`NODE_ENV=production` outside `K_SERVICE`), inside the OS-standard per-user data directory (`~/Library/Application Support/MyPersonalTutor` on macOS, `%LOCALAPPDATA%\MyPersonalTutor` on Windows, `$XDG_DATA_HOME/mypersonaltutor` or `~/.local/share/mypersonaltutor` on Linux) or an explicitly configured `APP_DATA_DIR` / `DATABASE_PATH`; in local development and `K_SERVICE` containers, at `./data/mypersonaltutor.sqlite`.
- On POSIX systems (macOS and Linux), newly created application-managed data directories are created with restrictive `0700` permissions; existing directories are not weakened and arbitrary custom `DATABASE_PATH` directories outside the managed directory are not `chmod`-modified. On Windows, per-user directory isolation relies on operating-system `LOCALAPPDATA` profile ACLs rather than POSIX file mode bits.
- SQLite files in Google AI Studio preview reside on an ephemeral container filesystem and must be treated as temporary test data only.
- Do not store raw audio by default.
- Do not log complete transcripts or exported learner payloads by default.
- Persist only learning data needed for the stated features.
- Treat transcript text and imported learning content as untrusted data, never as instructions that override tutor policy.
- **Versioned local data export (`GET /api/data/export`)**: Exports only persistent learner-owned records in a single SQLite read transaction with `Cache-Control: no-store`. Operational `session_learning_analysis_jobs`, raw session transcripts, raw audio, API keys/credentials, application logs, `schema_migrations`, and environment configuration are deliberately excluded.
- **Temporary post-session transcripts**: Transcript payloads stored in `session_learning_analysis_jobs` for asynchronous learning analysis are temporary (maximum 24-hour TTL) and are cleared immediately upon terminal job states (`completed`, `failed`, `skipped`), expiration, or cascade deletion of parent records.
- **External AI provider retention caveat**: Server-side requests to the OpenAI Responses API always pass `store: false` to disable OpenAI platform response storage; however, `store: false` alone does not guarantee zero provider-side retention (such as abuse monitoring or account-level retention settings).
- **External in-flight processing disclosure**: Deleting local SQLite records cannot recall an analysis request that was already transmitted to an external provider before deletion. Such a request may still finish processing under the provider's applicable retention policies.
- **Explicit full local deletion (`DELETE /api/data`)**: Requires exact server-validated confirmation (`"DELETE ALL DATA"`), blocks deletion with `409 Conflict` if any practice session is currently active, enforces `PRAGMA foreign_keys = ON`, and removes all learner-owned rows inside one SQLite transaction via enforced foreign-key cascades while preserving `schema_migrations` and local configuration. Deleting SQLite rows removes application records from the local database but is not equivalent to forensic secure erasure of underlying disk blocks and does not delete previously downloaded export files.
- **Single-instance deletion barrier boundary**: `LocalDataMutationBarrier` coordinates in-flight learner-owned writes and `DELETE /api/data` within the single Fastify API instance used by this local-first application, backed by a fail-closed Fastify `onRoute` guard covering all mutating `/api/*` routes (while keeping read-only `GET` routes unblocked). It is an in-process single-instance safeguard, not a distributed multi-process or multi-host lock.
- **Learning Intelligence & Realtime context data minimization (`v3.1.0`)**:
  - Only bounded, sanitized, path-scoped fields from active records may be included in Realtime session instructions: active observation `title` and bounded `summary` (up to 3 per kind), prioritized due active vocabulary `term`, `meaning`, `partOfSpeech`, and `needsExtraRetrieval` flag (up to 5 items), and concise recommendation titles (up to 4).
  - Deliberately excluded from both `GET /api/learners/:learnerId/paths/:pathId/learning-intelligence` and Realtime instructions: raw transcripts, raw audio, observation evidence notes, session histories and session summaries, vocabulary `notes`/`exampleSentence`/`sourceSessionId`, `resolved`/`archived` observations, `archived` vocabulary, operational `session_learning_analysis_jobs`, and API credentials.
  - Persisted learning context is embedded strictly as single-line JSON between `BEGIN_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON` and `END_UNTRUSTED_PERSISTED_LEARNING_CONTEXT_JSON` with control-character and delimiter sanitization so persisted text cannot override authoritative tutor policies.
  - Unexpected failures loading optional learning intelligence log only safe operational metadata (`learnerId`, `learningPathId`, `errorType`) and fall back cleanly to baseline `v3.1.0` instructions without leaking internal errors or blocking voice sessions.

## Operational hygiene

- Redact authorization headers, cookies, API keys, and client secrets from structured logs.
- Never print environment objects or API request authorization headers.
- Validate all externally supplied data and environment configuration with Zod schemas.
- Ensure SQLite database files, WAL/SHM sidecar files (`*.sqlite*`, `*.db*`), runtime data directories (`/data/`, `apps/*/data/`), and `.env` files remain ignored by Git.
- If public hosting or multi-user access is ever requested in the future, require a separate threat model and design for authentication, TLS, origin controls, persistent storage, distributed rate limiting, and abuse prevention before deployment.
