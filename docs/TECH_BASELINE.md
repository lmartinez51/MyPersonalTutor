# Verified Technology Baseline

Verified on December 2, 2026. Re-check before dependency upgrades and before implementing Realtime.

| Area | Approved baseline | Notes |
|---|---|---|
| Node.js | >=20.19.0 (verified on `v20.19.0`) | Adjusted from Node 26 to preserve compatibility with existing Node 20 projects on the local Windows machine; Vite 8 requires `^20.19.0 || >=22.12.0`. |
| npm | 10.8.1+ | Use npm workspaces and commit `package-lock.json` after install. |
| Fastify | 5.12.8 | Fastify 5 line; do not use Fastify 6 alpha. |
| Vite | 8.4.1 | Use framework-free TypeScript for the first client. |
| TypeScript | 7.0.2 | Confirm editor/agent compatibility before upgrades. |
| Zod | 4.6.7 | Runtime validation for env and API contracts. |
| tsx | 4.23.15 | Local TypeScript execution/watch and tests. |
| @types/node | 20.19.0 | Align Node typings to the selected runtime (`v20.19.0`). |
| OpenAI Agents SDK | 0.23.1 | Add at the Realtime milestone, not in foundation. |
| Realtime model | `gpt-realtime-2.1` | Primary configurable model. |
| Realtime model alternative | `gpt-realtime-2.1-mini` | Lower-cost model for comparison/testing. |
| SQLite adapter | `better-sqlite3` 11.10.0 | Verified on Windows + Node `v20.19.0` via prebuilt binary (`13.2.0` requires `node >=22`; `12.11.1` lacked a Windows Node 20 prebuild). |

## Official/current references

- Node release schedule: https://github.com/nodejs/Release#release-schedule
- Fastify: https://www.npmjs.com/package/fastify
- Vite: https://www.npmjs.com/package/vite
- TypeScript: https://www.npmjs.com/package/typescript
- Zod: https://www.npmjs.com/package/zod
- OpenAI Agents SDK: https://www.npmjs.com/package/@openai/agents
- Realtime getting started: https://developers.openai.com/api/docs/guides/realtime
- Realtime client-secret API: https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create
- Realtime session SDK: https://openai.github.io/openai-agents-js/openai/agents-realtime/classes/realtimesession/
- RealtimeAgent SDK: https://openai.github.io/openai-agents-js/openai/agents-realtime/classes/realtimeagent/
- better-sqlite3: https://www.npmjs.com/package/better-sqlite3

## Versioning policy

- Use the version ranges in package manifests as the initial dependency baseline.
- Generate and commit `package-lock.json` after a successful local npm install.
- Do not update all dependencies opportunistically while implementing a feature.
- When a current API, model ID, or SDK method is uncertain, stop and verify official documentation rather than guessing.
- Never treat a model name mentioned in an old chat, code comment, or cached answer as proof that it remains available.
