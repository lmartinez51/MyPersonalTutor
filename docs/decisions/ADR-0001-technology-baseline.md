# ADR-0001: Technology Baseline

- Status: Accepted
- Date: 2026-12-02
- Decision owners: Product owner

## Context

MyPersonalTutor is a greenfield local-first language tutor. It needs a browser UI, an independently operated backend, realtime voice integration, and local learning-data persistence. Initial development is on a Windows personal computer.

## Decision

- Node.js `>=20.19.0` (verified on `v20.19.0`, npm `10.8.1+`) and npm workspaces (adjusted from Node 26 to match the local Windows environment without disrupting existing Node 20 projects).
- TypeScript across API, client, and shared contracts.
- Fastify 5 for the API.
- Vite 8 with plain TypeScript for the first frontend; no UI framework selected yet.
- Zod 4 for validation.
- SQLite for local persistence; `better-sqlite3` is the preferred adapter, but it must pass a Windows + Node 20.19.0 install/build smoke test before adoption.
- OpenAI Realtime API via `@openai/agents` and WebRTC for browser voice sessions.
- `gpt-realtime-2.1` as the initial configured model and `gpt-realtime-2.1-mini` as a configurable cost alternative.
- Local development only until remote-hosting security is explicitly designed and approved.

## Rationale

This combination keeps the first implementation in one language and a small number of packages, uses a performant structured backend, avoids committing to a frontend framework before the tutor interaction is validated, and supports direct browser WebRTC for low-latency audio.

## Consequences

- npm lockfile must be generated and committed after dependency installation.
- OpenAI API credentials remain backend-only.
- Browser audio uses ephemeral client secrets; the API does not relay the live media stream in the initial architecture.
- SQLite schema/migrations are deferred until the API and Realtime vertical slice are understood.
- OpenAI model and SDK identifiers must remain configurable and be rechecked against current official docs.
- The first release is not a multi-user hosted service.

## Revisit when

- Multi-user accounts or remote hosting are introduced.
- Database concurrency or sync requirements exceed a single-machine SQLite deployment.
- An alternative AI provider is added.
- OpenAI Realtime session provisioning or SDK interfaces change.
