# ADR-0005: Portable Local Runtime and Per-User Operating-System Data Directories

- Status: Accepted
- Date: 2026-12-20
- Extends: [ADR-0004](ADR-0004-local-first-runtime-and-preview-boundary.md)

## Context

MyPersonalTutor is transitioning toward a simple, non-technical desktop installation on macOS (primary learner laptop) while preserving Windows development and Google AI Studio Linux container preview workflows.

In an installed desktop application (such as a macOS `.app` bundle or read-only application folder), the application installation directory must be treated as read-only, the working directory (`process.cwd()`) is not guaranteed to be the application root, and learner data must survive application updates without living inside the install bundle. Previously, `apps/api` defaulted unconditionally to `./data/mypersonaltutor.sqlite` under the repository root, loaded repository `.env` in all modes, did not preflight built web assets before production startup, used `node dist/server.js` (development defaults) for `npm start`, and registered the owned SQLite `onClose` hook before background worker `onClose` hooks.

## Decision

1. **Read-only application root vs. writable per-user data directory**:
   - The application root (`APP_ROOT`, aliased with `REPO_ROOT`) is resolved exclusively relative to the compiled/source module URL (`import.meta.url`), never `process.cwd()`.
   - Built frontend assets (`apps/web/dist`) are read from `APP_ROOT`.
   - Writable learner persistence resolves deterministically in strict precedence order:
     1. Explicit `DATABASE_PATH` (highest priority; preserves `:memory:`, absolute paths, and relative paths resolved from `APP_ROOT`, never silently relocated).
     2. Explicit `APP_DATA_DIR` (validated absolute directory path; database file `mypersonaltutor.sqlite` inside `APP_DATA_DIR`).
     3. Desktop production default (`NODE_ENV === "production"` and not a verified `K_SERVICE` cloud container):
        - macOS (`darwin`): `~/Library/Application Support/MyPersonalTutor`
        - Windows (`win32`): `%LOCALAPPDATA%\MyPersonalTutor` (fallback `~/AppData/Local/MyPersonalTutor` when `LOCALAPPDATA` is unavailable)
        - Linux / other POSIX: `$XDG_DATA_HOME/mypersonaltutor` when `XDG_DATA_HOME` is an absolute path, otherwise `~/.local/share/mypersonaltutor`
     4. Development, test, and verified `K_SERVICE` cloud containers: preserve `<APP_ROOT>/data/mypersonaltutor.sqlite`.
2. **Managed data directory creation and filesystem permissions**:
   - When opening a file-backed SQLite database inside an application-managed data directory, create the directory before SQLite initialization.
   - On POSIX systems (macOS and Linux), newly created application-managed data directories receive restrictive `0700` permissions. Existing directories are never weakened or re-chmodded, and arbitrary custom `DATABASE_PATH` directories outside the managed data directory are never modified with `chmod`.
   - On Windows, directory security relies on OS per-user profile ACLs under `LOCALAPPDATA`; POSIX `chmod` is not used or claimed as Windows ACL enforcement.
   - SQLite WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`, and existing transactional migrations remain unchanged.
3. **Environment and `.env` loading separation**:
   - Outside production (`NODE_ENV !== "production"`), the API loads `<APP_ROOT>/.env` if present (host environment variables still take precedence; missing `.env` is valid).
   - In production (`NODE_ENV === "production"`), `<APP_ROOT>/.env` is **not** loaded; runtime configuration comes exclusively from process environment variables supplied by the launcher or shell.
   - The server never writes a plaintext `.env` file into the user data directory and starts cleanly without `OPENAI_API_KEY` (only OpenAI-backed features report unconfigured status).
4. **Cross-platform production startup and preflight**:
   - `npm start` executes `apps/api/dist/start-production.js`, which defaults `NODE_ENV` to `"production"` in TypeScript/Node without shell-specific syntax or `cross-env`, while `npm run dev` continues using development semantics (`src/server.ts`).
   - Production startup preflights `apps/web/dist/index.html` and all local JavaScript entry scripts, stylesheets, and module-preload resources it references—enforcing strict confinement within `apps/web/dist`, rejecting path escapes and symlinks outside the distribution root, and ignoring external URLs—before opening SQLite or accepting connections, failing fast with an actionable `StaticWebAssetsError` (`npm run build`) if any required asset is missing or unreadable. Missing static asset requests return `404` rather than silently falling back to `index.html`. API-only `buildApp()` test instances keep static assets optional.
5. **Diagnostics, post-listen worker activation, and deterministic graceful shutdown ordering**:
   - Loopback default (`127.0.0.1:3000`), `K_SERVICE` container binding (`0.0.0.0`), strict Realtime `Origin` validation, and zero wildcard CORS remain unchanged.
   - Background workers (stale-session recovery and post-session learning analysis) activate strictly via Fastify `onListen` hooks after the server acquires its configured listening socket, ensuring a second instance that fails with `EADDRINUSE` never mutates SQLite or initiates background provider calls.
   - `EADDRINUSE` listen failures emit an actionable diagnostic naming the configured local address (`http://host:port`) and advising the user to check whether another MyPersonalTutor instance is already running, without killing processes, writing PID lock files, or silently switching ports.
   - Graceful shutdown handles `SIGINT` and `SIGTERM` idempotently on all platforms plus `SIGBREAK` on Windows (`process.platform === "win32"`), without immediate `process.exit()`.
   - The owned SQLite `onClose` hook is registered **before** session recovery and learning analysis workers so Fastify/Avvio's LIFO (reverse registration) `onClose` sequence stops background workers before closing SQLite, verified by automated lifecycle tests.

## Consequences

- Desktop installations can treat the application bundle as read-only while storing SQLite data safely in each OS's standard per-user directory.
- Development on Windows, macOS, Linux, and Google AI Studio Build continues using `<REPO_ROOT>/data/mypersonaltutor.sqlite` and `<REPO_ROOT>/.env` without disruption.
- Future milestones build directly on `APP_DATA_DIR`, `start-production.js`, and launcher-injected environment variables:
  - **07.2 — macOS Packaging, Launcher & Secure Credential Integration** (primary end-user platform: native macOS launcher, bundled runtime/distribution packaging, browser launch lifecycle, and secure macOS credential integration).
  - **07.3 — Windows Development/Validation Compatibility** (preserving and validating the Windows development/validation workflow without requiring a Windows installer).
  - **07.4 — Backup, Restore, Update & Release Hardening** (local SQLite backup/restore, update/recovery handling, cost guardrails, and release hardening).

## Revisit when

- Native macOS packaging, launcher lifecycle, and OS credential storage are integrated in Milestone 07.2, or when backup, restore, update, and release hardening introduce additional managed files or workflows in Milestone 07.4.
