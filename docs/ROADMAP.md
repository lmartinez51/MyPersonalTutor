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

## Milestone 03 — Tutor Identity, Pedagogy, and Transcript UX (Next)

- Versioned tutor instructions grounded in `docs/TUTOR_PERSONALITY.md`.
- Target language, support language, CEFR level, scenario, and correction-preference adherence.
- Automated tests for persona consistency and correction modes.
- Transcript UI enhancements:
  - Bounded transcript container with vertical scrolling.
  - Preserve the complete session transcript in memory.
  - Collapse long individual messages by default with Show more / Show less controls.
  - Auto-scroll only when the learner is already at the bottom.
  - Provide a quick way to jump back to the latest message without interrupting reading earlier messages.

## Milestone 04 — Learner Memory, Multi-Path Persistence, and Local Storage

- Extend local SQLite schema and migrations to support independent English and Portuguese learning paths under one learner profile (separate CEFR level, sessions, vocabulary, progress, and correction preferences per target language).
- Persist session summaries, vocabulary items, and spaced-repetition review state locally.
- Privacy, retention, export, and delete behavior for local SQLite data.

## Milestone 05 — Learning Intelligence

- Session feedback and recurring-error evidence per target-language path.
- Vocabulary capture from approved transcript events.
- Spaced repetition and targeted practice recommendations.
- Avoid unsupported automated pronunciation scores.

## Milestone 06 — Product UI

- Tutor conversation workspace, transcript, voice controls, language-path switcher, state indicators, and text fallback.
- Integrate vocabulary and learning history.
- Accessibility and responsive behavior.

## Milestone 07 — Local Packaging, Delivery, and Hardening

- Simple, non-technical local startup and installation experience on the learner's laptop.
- Backup/restore guidance for local SQLite database files, cost/usage guardrails, and operational checks.
- If remote or multi-user hosting is ever desired in the future, perform a separate security design (authentication, TLS, persistent remote store, distributed rate limiting) prior to any public exposure.
