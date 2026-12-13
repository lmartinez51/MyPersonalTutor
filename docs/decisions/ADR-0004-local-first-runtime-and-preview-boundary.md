# ADR-0004: Local-First Runtime, Single-Port Serving, and AI Studio Preview Boundary

- Status: Accepted
- Date: 2026-12-12
- Supersedes: Loopback-only and Vite-proxy-only development topology in [ADR-0002](ADR-0002-local-first-security-boundary.md)

## Context

MyPersonalTutor is a personal, single-learner language-tutoring application intended to run locally on the learner's own laptop with local SQLite persistence. However, active development and interactive testing take place inside Google AI Studio Build, which runs a single container process on a dynamically injected `PORT` behind a preview proxy (`K_SERVICE`, `APP_URL`) and exposes an ephemeral container filesystem.

ADR-0002 mandated unconditional `127.0.0.1` binding and a two-server Vite `/api` proxy, which prevented the application from running inside AI Studio preview while leaving Realtime origin validation misaligned with single-port hosting.

## Decision

1. **Local-first persistence boundary**:
   - The learner's laptop remains the authoritative runtime and persistent storage boundary using local SQLite (`data/mypersonaltutor.sqlite`).
   - Google AI Studio Build is treated strictly as a temporary development and interactive preview environment. Its container `overlay` filesystem is ephemeral (data may survive in-container process restarts, but is wiped on container sleep, recreation, or redeployment).
   - Do not adopt Firestore, Cloud SQL, PostgreSQL, or other remotely managed databases for this personal single-learner architecture.
2. **Single-port Fastify serving (primary workflow)**:
   - Fastify serves both `/api/*` endpoints and the built frontend assets from `apps/web/dist` (with SPA fallback for non-`/api` GET routes and preserved JSON 404 envelopes for unknown `/api/*` paths).
   - `PORT` is read dynamically from `process.env.PORT` (default `3000`).
3. **Optional two-server local Vite workflow**:
   - Developers may still run `npm run dev:api` (`127.0.0.1:3000`) and `npm run dev:web` (`127.0.0.1:5173`, proxying `/api` to `127.0.0.1:3000`) locally by setting `APP_ORIGIN=http://127.0.0.1:5173`.
   - The Vite development server remains loopback-only (`127.0.0.1`) and is not exposed in cloud previews.
4. **Explicit local vs. container host binding**:
   - Explicit `HOST` environment variable takes precedence (allowlisted to `0.0.0.0`, `127.0.0.1`, `localhost`, `::1`).
   - When `HOST` is unset, bind to `0.0.0.0` only when the verified Google Cloud container marker (`K_SERVICE`) is present; otherwise default to `127.0.0.1`.
5. **Strict Realtime origin validation**:
   - `POST /api/realtime/client-secret` requires an `Origin` header and validates it against parsed, normalized `http://` or `https://` origins with exact scheme, hostname, and port matching.
   - Missing `Origin` headers, scheme mismatches, and arbitrary `Host`-header fallbacks are rejected (`403 FORBIDDEN_ORIGIN`).
   - Effective origin precedence: explicit `APP_ORIGIN` -> verified `APP_URL` -> local single-port default (`http://127.0.0.1:<PORT>`).
6. **Non-goal — no public deployment approval**:
   - This ADR does **not** approve public Cloud Run deployment, multi-user access, or a production Internet-facing authentication architecture.

## Consequences

- Local laptop runs bind strictly to `127.0.0.1` by default and persist data on local disk.
- AI Studio preview runs cleanly on `0.0.0.0:<PORT>` with built frontend assets and verified `APP_URL` origin protection.
- OpenAI API keys remain exclusively server-side; browser sessions continue using short-lived ephemeral Realtime client secrets.

## Revisit when

- The product owner explicitly requests public hosting, remote access from other devices, or multi-user support — which would require a dedicated threat model, user authentication, durable remote storage, and distributed rate limiting before deployment.
