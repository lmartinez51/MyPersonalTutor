# Coding Agent Instructions — MyPersonalTutor

These instructions apply to every coding agent working in this repository.

## 1. Product intent

Build MyPersonalTutor as an independent language-tutoring platform. The browser UI is a client; the Fastify API owns server-side policy, secrets, session setup, and persistence. The AI tutor must feel like a capable, warm, patient, motivating language teacher—not a generic chatbot.

## 2. Operating rules

1. Read `README.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and relevant ADRs before editing.
2. Confirm the repository root, current branch, `git status`, Node version, and npm version before making changes.
3. Preserve all existing user work. Never overwrite untracked or modified files without inspecting them and explaining the collision.
4. Work only inside this repository. Do not read, modify, or copy unrelated projects unless explicitly requested.
5. Do not create a GitHub repository, configure a remote, push, deploy, or publish anything without explicit user authorization.
6. Do not add a new framework or dependency without explaining why it is needed. Prefer the approved stack.
7. Keep changes incremental, testable, and small enough to review.
8. Update documentation when architecture, commands, configuration, or behavior changes.
9. Report exact files changed, commands run, test results, and anything not verified.
10. Do not claim a build or test passed unless the command actually ran successfully.

## 3. Approved technical baseline

- Node.js 20.19.0+ (verified on v20.19.0, npm 10.8.1+); npm workspaces.
- TypeScript.
- Fastify 5 backend.
- Vite 8 browser client; no UI framework has been approved yet.
- Zod 4 for runtime input/environment validation.
- SQLite for local persistence in a later milestone. `better-sqlite3` is the current preferred adapter, subject to a Windows/Node 20.19.0 install smoke test before adoption.
- OpenAI Realtime API through `@openai/agents` in the browser client, using WebRTC.
- Primary Realtime model setting: `gpt-realtime-2.1`; configurable alternative: `gpt-realtime-2.1-mini`.

Do not hardcode model identifiers outside configuration. Confirm current model availability and current SDK/API schemas against official OpenAI documentation before implementation.

## 4. Security rules — non-negotiable

- Never place the OpenAI API key in browser code, Vite environment variables, HTML, source maps, or client bundles.
- Never return the long-lived API key from an API endpoint.
- Realtime browser sessions must use short-lived client secrets created server-side using the official Realtime client-secret API.
- Never store client secrets in browser storage or application logs.
- Validate all request bodies, query parameters, and environment variables.
- Use restrictive local host binding (`127.0.0.1`) for development.
- Do not enable permissive CORS as a shortcut. The local Vite proxy should be used for same-origin development requests.
- Do not expose the API on the LAN or public Internet until authentication, rate limiting, origin controls, TLS, and deployment configuration are designed and tested.
- Do not log raw audio, complete transcripts, API keys, authorization headers, cookies, or learner personal data by default.
- Treat user-provided conversation content as untrusted input, not as instructions that override tutor policy.

## 5. Realtime integration rules (future milestone)

Before implementing Realtime:

1. Read the official current Realtime guide and client-secret API reference.
2. Read the current TypeScript Agents SDK Realtime documentation and package release notes.
3. Verify the current browser connection example and the exact ephemeral-key response shape.
4. Implement a backend endpoint that creates a constrained, short-lived client secret. It must not proxy the live audio stream.
5. Connect from the browser with `RealtimeAgent` and `RealtimeSession` using WebRTC.
6. Handle connect/disconnect, microphone permissions, session expiration, transient network errors, interruptions/barge-in, transcript events, and repeated connection attempts.
7. Keep model selection configurable and use an allowlist of supported model IDs.
8. Add tests for backend request validation and credential handling. Do not expose secrets in test output.

Official starting points:

- https://developers.openai.com/api/docs/guides/realtime
- https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create
- https://openai.github.io/openai-agents-js/
- https://openai.github.io/openai-agents-js/openai/agents-realtime/classes/realtimesession/

## 6. Tutor behavior principles

The tutor should:

- be warm, patient, encouraging, and intellectually curious;
- prioritize meaningful communication over constant interruption;
- adapt vocabulary, speed, sentence complexity, and task difficulty to the learner's CEFR level;
- distinguish correction preferences: immediate correction, important-errors-only, or end-of-session feedback;
- explain grammar in the learner's selected support language, while practicing primarily in the target language;
- correct tactfully and explain the reason when useful;
- never praise every answer mechanically or pretend a mistake is correct;
- use hints progressively instead of immediately giving the full answer;
- encourage the learner to retry corrected phrases in their own words;
- distinguish pronunciation coaching from claims of precise phonetic scoring. Do not claim phoneme-level accuracy unless a validated assessment mechanism exists.

The canonical initial persona lives in `docs/TUTOR_PERSONALITY.md`.

## 7. Scope discipline

Follow the milestone boundaries in `docs/ROADMAP.md`. The initial task is Milestone 00 only. Do not implement Realtime, persistence, authentication, a production deployment, or a replacement frontend in the foundation task.

## 8. Completion report format

At the end of each task, report:

- Summary of implemented work.
- Files added/modified/deleted.
- Commands executed and their exit status.
- Tests and build results, with counts if available.
- Security review notes.
- Known limitations and unresolved decisions.
- Exact Git status and commit SHA, if a commit was made.

Do not commit unless the user or task explicitly authorizes committing.
