# Architecture Overview

## Product intent and boundary

MyPersonalTutor is a personal, single-learner, local-first language-tutoring application built for one learner (the developer's son). It is not intended to become a commercial SaaS product or a publicly accessible multi-user service.

Intended product direction (future milestones — not yet implemented in the current schema):

- **One learner profile** with **Spanish** as the learner's native/support language.
- **Two independent target-language learning paths** — **English** and **Portuguese** — each retaining its own CEFR level, practice sessions, vocabulary, progress, and correction preferences.
- The preferred **Portuguese regional variety** has not yet been selected.
- A **simple, non-technical local startup and installation experience** on the learner's own laptop is a future delivery requirement.

OpenAI remains the external AI inference provider for the voice tutor behind a replaceable server-side provider boundary (`RealtimeClientSecretProvider`).

## High-level components

```text
Browser (apps/web — built static bundle served by Fastify, or optional local Vite dev)
  | same-origin /api requests
  v
MyPersonalTutor API (Fastify 5, single port)
  |-- Static web plugin: serves apps/web/dist (non-/api routes)
  |-- Tutor domain: persona, learner settings, correction policy
  |-- Realtime module: strict origin checks + short-lived client-secret provisioning
  |-- Learning domain: learner profiles and practice sessions
  |-- Persistence adapter: built-in node:sqlite (DatabaseSync + transactional migrations)
  |
  +---- OpenAI Realtime API (external inference provider)
          ^
          | browser WebRTC media/data connection using ephemeral client secret
          +-------------------------------- Browser
```

The API does not relay the live audio stream in the browser-first WebRTC design. It validates origin and learner settings, creates the short-lived client secret server-side, and owns application policy. Browser-to-OpenAI WebRTC provides low-latency speech-to-speech interaction.

## Workspace responsibilities

- `apps/api`: HTTP API, environment validation, host/origin security policy, static frontend serving, tutor/session orchestration, and `node:sqlite` persistence adapters.
- `apps/web`: presentation, microphone permission UX, Realtime WebRTC client lifecycle (`@openai/agents/realtime`), transcript rendering, and learner-facing controls.
- `packages/shared`: shared request/response TypeScript contracts. Keep server-only values and secrets out of this package.
- `docs`: architecture, ADRs, tutor personality policy, security baseline, roadmap, and verified technology baseline.

## Execution topologies

### 1. Single-port Fastify serving (primary workflow)

- **Local laptop (final target runtime)**:
  - Fastify binds to `127.0.0.1` by default on `PORT` (default `3000`).
  - Serves `apps/web/dist` and `/api/*` from the same origin (`http://127.0.0.1:3000`).
  - SQLite persists learner data locally at `./data/mypersonaltutor.sqlite`.
- **Google AI Studio Build (development and interactive preview)**:
  - Runs the same single-port Fastify workflow (`npm run dev`), building `@mypersonaltutor/shared` and `@mypersonaltutor/web` before starting `@mypersonaltutor/api`.
  - Detects the container runtime via `K_SERVICE` and binds to `0.0.0.0` on the dynamically injected `PORT` (e.g., `3000` behind the AI Studio preview proxy).
  - Resolves allowed Realtime browser origin from `APP_URL` when `APP_ORIGIN` is unset.
  - **Persistence caveat**: The AI Studio container `overlay` filesystem is ephemeral. SQLite data may survive an in-container process restart, but is wiped on container sleep, recreation, or redeployment. Treat preview data as temporary test data only.

### 2. Optional two-server local Vite development workflow

- Fastify API (`npm run dev:api`): `127.0.0.1:3000`
- Vite dev server (`npm run dev:web`): `127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:3000`
- Requires explicitly setting `APP_ORIGIN=http://127.0.0.1:5173` so Realtime client-secret origin validation accepts the Vite origin.

## Design principles

1. **Backend-owned policy:** the server is authoritative for allowed models, session limits, origin checks, tutor instructions, and persisted learner state.
2. **Client is untrusted:** browser input, transcripts, and client state are untrusted. Validate every API boundary with Zod.
3. **Ephemeral credentials:** long-lived OpenAI credentials never leave the API process.
4. **Local-first persistence:** learner data belongs in local SQLite on the learner's own laptop — no remotely managed database or SaaS sync.
5. **Provider isolation:** keep OpenAI API interactions behind narrow provider interfaces (`RealtimeClientSecretProvider`).
6. **Observable, not invasive:** log operational metadata and error codes with secret redaction, never raw audio or full transcripts by default.
7. **Incremental delivery:** validate each milestone before adding complexity.

## Realtime session lifecycle (implemented in Milestone 02)

1. Browser calls `POST /api/realtime/client-secret` on the MyPersonalTutor API with learner ID, scenario, and allowlisted model.
2. API validates the `Origin` header strictly, enforces the in-memory rate limit, loads the learner profile from SQLite, and builds server-side tutor instructions.
3. API calls OpenAI's `/v1/realtime/client_secrets` endpoint using the server-side `OPENAI_API_KEY` (`600s` TTL).
4. API returns only the ephemeral `clientSecret`, expiration timestamp, selected model, and non-secret session metadata.
5. Browser constructs `RealtimeAgent` and `RealtimeSession` (`@openai/agents/realtime`) and connects directly to OpenAI via WebRTC.
6. Browser consumes SDK events for connection state, user/tutor transcripts, interruptions/barge-in, and disconnects, recording practice session metadata via `/api/sessions`.

## Future persistence domains (Milestone 04+)

- Independent English and Portuguese learning paths under a single learner profile (each with its own CEFR level, sessions, vocabulary, progress, and correction preferences).
- Session summaries and recurring-error evidence.
- Vocabulary items and spaced-repetition review state.
- Versioned tutor persona and policy configuration.
