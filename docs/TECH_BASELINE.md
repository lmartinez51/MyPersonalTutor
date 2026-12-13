# Verified Technology Baseline

Verified on December 12, 2026 in the Google AI Studio Build runtime (`linux x64`). Re-check before dependency upgrades.

| Area | Approved baseline | Notes |
|---|---|---|
| Node.js | `>=22.13.0` (verified on `v22.23.5`) | Required for unflagged built-in `node:sqlite` (`22.13.0+`) and Vite 8 (`>=22.12.0`). Do not upgrade to Node 26 solely to silence the SQLite experimental warning. |
| npm | `>=10.8.1` (verified on `10.9.9`, `packageManager: "npm@10.9.9"`) | Canonical package manager using npm workspaces and committed `package-lock.json`. Platform-generated `bun.lock` is ignored. |
| Fastify | `5.12.8` | Fastify 5 backend serving `/api/*` and built static web assets (`apps/web/dist`) on a single dynamic `PORT`. |
| Vite | `8.4.1` | Builds framework-free TypeScript frontend (`apps/web/dist`); optionally used on `127.0.0.1:5173` for two-server local dev. |
| TypeScript | `7.0.2` | Confirm editor/agent compatibility before upgrades. |
| Zod | `4.6.7` | Runtime validation for environment variables and API contracts. |
| tsx | `4.23.15` | TypeScript execution (`node --watch --import tsx src/server.ts`) and `node:test` runner. |
| @types/node | `^22.13.0` | Aligned to Node.js 22 LTS with first-party `node:sqlite` TypeScript declarations. |
| OpenAI Agents SDK | `0.23.2` | Installed in `apps/web` (`@openai/agents/realtime` for browser WebRTC voice sessions). |
| Realtime model | `gpt-realtime-2.1` | Primary configurable model. |
| Realtime model alternative | `gpt-realtime-2.1-mini` | Lower-cost configurable model for comparison/testing. |
| SQLite adapter | Built-in `node:sqlite` (`DatabaseSync`, SQLite `3.54.1`) | Zero native dependencies. Emits Node 22 `ExperimentalWarning: SQLite is an experimental feature...` on startup (expected, not suppressed). |

## Official/current references

- Node release schedule: https://github.com/nodejs/Release#release-schedule
- Node.js built-in SQLite (`node:sqlite`): https://nodejs.org/api/sqlite.html
- Fastify: https://www.npmjs.com/package/fastify
- Vite: https://www.npmjs.com/package/vite
- TypeScript: https://www.npmjs.com/package/typescript
- Zod: https://www.npmjs.com/package/zod
- OpenAI Agents SDK: https://www.npmjs.com/package/@openai/agents
- Realtime getting started: https://developers.openai.com/api/docs/guides/realtime
- Realtime client-secret API: https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create
- Realtime session SDK: https://openai.github.io/openai-agents-js/openai/agents-realtime/classes/realtimesession/
- RealtimeAgent SDK: https://openai.github.io/openai-agents-js/openai/agents-realtime/classes/realtimeagent/

## Versioning policy

- Use `npm` and maintain `package-lock.json` across all workspaces as the single authoritative lockfile.
- Do not introduce unrelated dependency upgrades while implementing feature or alignment tasks.
- When a current API, model ID, or SDK method is uncertain, stop and verify official documentation rather than guessing.
- Never treat a model name mentioned in an old chat, code comment, or cached answer as proof that it remains available.
