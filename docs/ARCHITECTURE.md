# Architecture Overview

## Product boundary

MyPersonalTutor is an independent application. It is not a Netlify Functions project and does not rely on a third-party application backend. The user operates the application API and database.

OpenAI remains the external AI inference provider for the initial voice tutor. The architecture must keep this provider behind a replaceable provider boundary so an alternative inference provider could be evaluated later without rewriting the learning domain.

## High-level components

```text
Browser (Vite client)
  | same-origin /api requests through local Vite proxy
  v
MyPersonalTutor API (Fastify, localhost)
  |-- Tutor domain: persona, learner settings, correction policy
  |-- Realtime module: short-lived credential creation (future)
  |-- Learning domain: vocabulary, sessions, learner memory (future)
  |-- Persistence adapter: SQLite (future)
  |
  +---- OpenAI Realtime API (external inference provider)
          ^
          | browser WebRTC media/data connection using ephemeral client secret
          +-------------------------------- Browser
```

The API does not relay the live audio stream in the browser-first WebRTC design. It authenticates/configures session creation, issues the short-lived client secret, and owns application policy. Browser-to-OpenAI WebRTC is used for low-latency speech-to-speech interaction.

## Workspace responsibilities

- `apps/api`: HTTP API, environment validation, security policy, tutor/session orchestration, persistence adapters.
- `apps/web`: presentation, microphone permission UX, Realtime client lifecycle, transcript rendering, learner-facing controls.
- `packages/shared`: shared request/response types, enums, and Zod schemas. Keep server-only values and secrets out of this package.
- `docs`: architecture, ADRs, personality policy, security rules, roadmap, verified references.

## Design principles

1. **Backend-owned policy:** the server is authoritative for allowed models, session limits, tutor policy versions, and persisted learner state.
2. **Client is untrusted:** browser input, transcripts, and client state are untrusted. Validate every API boundary.
3. **Ephemeral credentials:** long-lived OpenAI credentials never leave the API process.
4. **Local-first:** keep learner data on the user's machine in the first release; no telemetry or cloud sync by default.
5. **Provider isolation:** define narrow interfaces around model/session provisioning rather than scattering OpenAI calls through domain code.
6. **Observable, not invasive:** log operational metadata and error codes, not raw audio or full learner transcripts by default.
7. **Incremental delivery:** prove the end-to-end vertical slice before introducing complex lesson analytics.

## Local development topology

- Web dev server: `127.0.0.1:5173`
- API server: `127.0.0.1:3000`
- Vite proxies `/api/*` to the API.
- API must bind to loopback by default.
- SQLite file, when introduced, lives below the local ignored `data/` directory.

## Realtime session lifecycle (planned)

1. Browser calls the MyPersonalTutor API to request a new voice session.
2. API authenticates the local application context, validates learner settings, and constructs approved session configuration.
3. API creates a short-lived Realtime client secret using the official OpenAI endpoint.
4. API returns only the ephemeral client secret and the non-secret client session metadata required by the current SDK flow.
5. Browser constructs a `RealtimeAgent` and `RealtimeSession` and connects via WebRTC.
6. Browser consumes SDK events for connection state, user/assistant transcript, audio lifecycle, errors, and interruptions.
7. Session completion sends a bounded learning summary to the API for validation and persistence. Do not blindly persist the full audio stream.

The exact request/response schema and the placement of session instructions must be validated against the current OpenAI guide and SDK before implementation. Do not treat this conceptual sequence as an API schema.

## Future persistence domains

- Learner profile and preferences (target language, CEFR level, support language, voice, correction policy).
- Practice sessions and session summaries.
- Vocabulary items and spaced-repetition state.
- Observed learning needs and teacher-approved learning goals.
- Versioned tutor persona and policy configuration.

Avoid storing sensitive personal data unless there is a clear product requirement and explicit user consent.
