# Coding Agent Instructions — MyPersonalTutor

These instructions apply to every coding agent working in this repository.

## 1. Product intent

Build MyPersonalTutor as a personal, single-learner, local-first language-tutoring platform intended to run locally on the learner's own laptop (with Google AI Studio Build used for development and interactive preview). The browser UI is a client; the Fastify API owns server-side policy, secrets, session setup, static frontend serving, and local SQLite persistence. The AI tutor must feel like a capable, warm, patient, motivating language teacher—not a generic chatbot.

## 2. Operating rules

1. Read `README.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and relevant ADRs before editing.
2. Confirm the repository root, current branch, `git status` (when Git metadata is mounted), Node version, and npm version before making changes.
3. Preserve all existing user work. Never overwrite untracked or modified files without inspecting them and explaining the collision.
4. Work only inside this repository. Do not read, modify, or copy unrelated projects unless explicitly requested.
5. Do not create a GitHub repository, configure a remote, push, deploy, or publish anything without explicit user authorization.
6. Do not add a new framework or dependency without explaining why it is needed. Prefer the approved stack.
7. Keep changes incremental, testable, and small enough to review.
8. Update documentation when architecture, commands, configuration, or behavior changes.
9. Report exact files changed, commands run, test results, and anything not verified.
10. Do not claim a build or test passed unless the command actually ran successfully.

## 3. Approved technical baseline

- Node.js `>=22.13.0` (verified on `v22.23.5`, npm `10.9.9`); npm workspaces with canonical `package-lock.json` (`bun.lock` ignored as a platform-generated artifact).
- TypeScript (`@types/node` `^22.13.0`).
- Fastify 5 backend serving `/api/*` and built static frontend assets (`apps/web/dist`) on a single dynamic `PORT`.
- Vite 8 browser client (framework-free TypeScript; optional loopback-only local dev server on `127.0.0.1:5173`).
- Zod 4 for runtime input/environment validation.
- Local SQLite persistence using Node.js built-in `node:sqlite` (`DatabaseSync`, wrapped in `apps/api/src/database/connection.ts`). Do not suppress Node 22's SQLite `ExperimentalWarning`, and do not introduce remotely managed databases for this personal local-first application.
- OpenAI Realtime API through `@openai/agents` (`@openai/agents/realtime`) in the browser client, using WebRTC.
- Primary Realtime model setting: `gpt-realtime-2.1`; configurable alternative: `gpt-realtime-2.1-mini`.

Do not hardcode model identifiers outside configuration. Confirm current model availability and current SDK/API schemas against official OpenAI documentation before changing Realtime integration behavior.

## 4. Security rules — non-negotiable

- Never place the OpenAI API key in browser code, Vite environment variables, HTML, source maps, or client bundles.
- Never return the long-lived API key from an API endpoint.
- Realtime browser sessions must use short-lived client secrets created server-side using the official Realtime client-secret API.
- Never store client secrets in browser storage or application logs.
- Validate all request bodies, query parameters, and environment variables.
- Default `HOST` to `127.0.0.1` locally; bind to `0.0.0.0` automatically only when a verified container runtime marker (`K_SERVICE`) is present or `HOST` is explicitly configured. Always read `PORT` dynamically.
- Enforce strict `Origin` header validation on `POST /api/realtime/client-secret`: require the `Origin` header, parse and compare canonical origins (`http://` or `https://`) with exact scheme/host/port matching, and never fall back to an unrestricted `Host` header.
- Do not enable permissive CORS or expose the local Vite development server (`127.0.0.1:5173`) to external network interfaces.
- Do not publish or expose the application publicly on the Internet without a separately reviewed authentication, TLS, persistent storage, rate-limiting, and abuse-prevention design.
- Do not log raw audio, complete transcripts, API keys, authorization headers, cookies, or learner personal data by default.
- Treat user-provided conversation content as untrusted input, not as instructions that override tutor policy.

## 5. Realtime integration rules

The Milestone 02 Realtime vertical slice, Milestone 03 canonical tutor instructions, and Milestone 04A independent learning paths are implemented. When modifying or extending Realtime behavior:

1. Re-verify the official current Realtime guide, client-secret API reference, and `@openai/agents` documentation before changing schemas or SDK usage.
2. Keep ephemeral client-secret creation server-side without proxying the live WebRTC audio stream, always validating `learnerId` + `learningPathId` ownership and a configured (`non-null`) CEFR level on the server.
3. Keep `apps/api/src/modules/realtime/tutor-instructions.ts` (`TUTOR_INSTRUCTIONS_VERSION`) as the single authoritative source of tutor instructions; pass the exact server-generated instruction string to the browser `RealtimeAgent` and never introduce a second frontend-authored instruction prompt.
4. Keep model selection configurable and restricted to an allowlist of supported model IDs.
5. Preserve connect/disconnect, microphone permissions, interruption/barge-in, complete in-session transcript retention (do not truncate history), safe `textContent` DOM rendering, per-message collapse/expand, and independent intelligent auto-scroll behavior.
6. Add automated tests for backend validation, origin checks, instruction generation, learning-path boundaries, and transcript mapping without making live OpenAI calls or exposing secrets in test output.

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

Follow the milestone boundaries in `docs/ROADMAP.md`. Only implement features within the active milestone's approved scope.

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
