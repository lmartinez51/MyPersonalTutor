# MyPersonalTutor

**Independent AI Language Tutoring Platform**

MyPersonalTutor is a local-first application for building an intelligent language tutor with a dedicated backend, a browser client, and an extensible learning domain. The first milestone establishes the repository and a runnable local foundation. Realtime voice integration is intentionally deferred to the next milestone.

## Approved baseline

- Runtime: Node.js 20.19.0+ (verified on `v20.19.0`)
- Language: TypeScript
- Backend: Fastify 5
- Frontend: Vite 8 with framework-free TypeScript
- Validation: Zod 4
- Data store direction: SQLite, with `better-sqlite3` selected for the first persistence milestone
- Voice AI: OpenAI Realtime API via `@openai/agents`
- Initial Realtime model: `gpt-realtime-2.1`
- Cost-conscious alternative: `gpt-realtime-2.1-mini`
- Initial development: localhost only
- Repository visibility: private

Versions and current API references are recorded in [docs/TECH_BASELINE.md](docs/TECH_BASELINE.md). Re-check official documentation before implementing Realtime because models, SDKs, and request schemas can change.

## Repository layout

```text
MyPersonalTutor/
├── apps/
│   ├── api/                 # First-party Fastify backend
│   └── web/                 # Browser application (Vite + TypeScript)
├── packages/
│   └── shared/              # Shared contracts and schemas
├── docs/
│   ├── decisions/           # Architecture Decision Records
│   └── reference/           # Read-only source/reference material
├── tests/                   # Cross-workspace tests (future)
├── scripts/                 # Maintenance and developer scripts
├── AGENTS.md                # Persistent coding-agent instructions
├── AGENT_BOOTSTRAP_PROMPT.md# First task prompt for the coding agent
├── .env.example
└── package.json
```

## Prerequisites

- Node.js 20.19.0 or later (Vite 8 requires `^20.19.0 || >=22.12.0`)
- npm 10.8.1 or later
- Git
- A current Chromium-based browser or Firefox for later WebRTC work

Check installed versions:

```powershell
node --version
npm --version
git --version
```

## Initial setup

From the repository root:

```powershell
Copy-Item .env.example .env
if (-not (Test-Path .git)) { git init -b main }
npm install
```

`OPENAI_API_KEY` is not required for the foundation milestone. Add it to `.env` only when working on the Realtime integration. Never commit `.env`. The local Git repository is initialized on `main` if one does not already exist; no GitHub remote is configured by this scaffold.

## Run locally

Open two PowerShell terminals in the repository root.

Terminal 1 — API:

```powershell
npm run dev:api
```

Terminal 2 — web application:

```powershell
npm run dev:web
```

Open <http://127.0.0.1:5173>. The web app calls `/api/health` through the Vite development proxy. The API listens on `127.0.0.1:3000` by default.

## Verification

```powershell
npm run typecheck
npm run test
npm run build
```

## Windows / Node 20 notes

- `apps/api` uses `node --watch --import tsx src/server.ts` for `npm run dev:api` because `tsx watch` (`tsx@4.23.15`) hung before starting the server on Windows with Node `v20.19.0`.
- `npm install` / `npm ci` on Node `v20.19.0` logs an `EBADENGINE` warning for transitive dependency `cookie@2.0.2` (`light-my-request` -> `fastify`), which declares `node >= 22`. Its code uses standard ES2020 JavaScript and works at runtime via Node `20.19.0`'s `require(esm)` support.
- `better-sqlite3` is pinned to `^11.10.0` because `13.x` requires `node >= 22` and `12.11.1` lacked a Windows x64 Node 20 prebuilt binary; `11.10.0` installs via prebuilt binary without requiring `node-gyp` compilation.

## API endpoints (Milestone 01)

- `GET /api/health` — liveness check (`{ status: "ok", service, version }`)
- `GET /api/ready` — dependency readiness check verifying SQLite connectivity and migrations
- `POST|GET /api/learners`, `GET|PATCH|DELETE /api/learners/:id` — learner profile CRUD
- `POST|GET /api/sessions`, `GET|PATCH|DELETE /api/sessions/:id` — practice session metadata CRUD

## Milestone 00 scope

This repository foundation includes:

- npm workspaces and a documented project layout;
- a Fastify health endpoint;
- a small Vite page that checks the API;
- environment parsing and local-only defaults;
- baseline tests and TypeScript checks;
- architecture, security, tutor-personality, and roadmap documents.

It does **not** yet include OpenAI calls, Realtime token issuance, microphone capture, user authentication, database migrations, or production deployment. Do not add those features as part of Milestone 00.

## Security baseline

- Keep `OPENAI_API_KEY` exclusively on the backend.
- Do not commit `.env`, credentials, client secrets, audio recordings, or personal learning data.
- Browser clients must receive only short-lived Realtime client credentials when that milestone is implemented.
- Do not persist ephemeral credentials in localStorage, IndexedDB, cookies, logs, or the database.
- Keep the API bound to loopback during local development.
- Never expose the development API to the LAN or public Internet without a separately reviewed authentication and deployment design.

See [docs/SECURITY.md](docs/SECURITY.md).
