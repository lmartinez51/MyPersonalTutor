# Development Roadmap

## Milestone 00 — Repository Foundation (Complete)

**Current scope.** Build the npm workspace, Fastify health API, minimal Vite client, environment validation, baseline tests, and project documentation.

Acceptance:
- Local API health endpoint returns HTTP 200.
- Web client reaches API through Vite proxy.
- Typecheck, tests, and production build pass.
- No secrets or local data are tracked.

## Milestone 01 — Backend Foundation (Complete)

- Established API module conventions, request schemas, centralized error envelope, structured logging policy, and configuration validation.
- Added `better-sqlite3@11.10.0` adapter, transactional migrations (`001_initial_schema`), and learner/session repositories on Windows/Node `20.19.0`.
- Defined learner, preference, and session domain contracts.
- Kept API loopback-only without premature remote authentication.

## Milestone 02 — Realtime Voice Vertical Slice (Current)

- Re-verify the official Realtime guide, client-secret endpoint, and current Agents SDK.
- Create server-side ephemeral Realtime client secrets with allowlisted models and constrained configuration.
- Connect the browser using `RealtimeAgent`, `RealtimeSession`, and WebRTC.
- Implement explicit connection lifecycle, microphone permission handling, reconnect policy, interruption/barge-in, transcript events, and cleanup.
- Prove a two-way voice conversation before adding learning-memory features.

## Milestone 03 — Tutor Identity and Pedagogy

- Versioned tutor instructions based on `TUTOR_PERSONALITY.md`.
- Target language, support language, CEFR level, scenario, and correction preference.
- Test persona consistency and correction modes.

## Milestone 04 — Learner Memory and Persistence

- Extend SQLite schema and migrations for vocabulary, session summaries, and spaced-repetition review state.
- Privacy, retention, export, and delete behavior.

## Milestone 05 — Learning Intelligence

- Session feedback and recurring-error evidence.
- Vocabulary capture from approved transcript events.
- Spaced repetition and targeted practice recommendations.
- Avoid unsupported automated pronunciation scores.

## Milestone 06 — Product UI

- Tutor conversation workspace, transcript, voice controls, state indicators, and text fallback.
- Integrate vocabulary and learning history.
- Accessibility and responsive behavior.

## Milestone 07 — Hardening and Deployment Design

- Security review, rate limits, cost controls, observability, backup/restore, and performance tests.
- Decide how the user will host the API on infrastructure they administer.
- Add TLS/authentication before any public or remote exposure.
