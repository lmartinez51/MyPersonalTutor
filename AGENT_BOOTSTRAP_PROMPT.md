# First Agent Task — Milestone 00: Repository Foundation

> Copy the task below into the project's coding agent after extracting this scaffold into the local `MyPersonalTutor` directory.

---

You are the implementation agent for **MyPersonalTutor**. Read `AGENTS.md` first and follow it as persistent repository policy.

## Approved decisions

- Project directory: `MyPersonalTutor`
- Repository visibility: private (the user will create/configure GitHub separately)
- Development target: local Windows machine first
- Runtime: Node.js 26.x Active LTS
- Package manager: npm workspaces
- Language: TypeScript
- API: Fastify 5
- Web: Vite 8 with plain TypeScript (do not introduce React/Vue/Svelte)
- Validation: Zod 4
- Future persistence: SQLite; assess `better-sqlite3` on Node 26/Windows before adding it
- Future voice layer: OpenAI Realtime API, `@openai/agents`, WebRTC
- Preferred model setting: `gpt-realtime-2.1`; alternative: `gpt-realtime-2.1-mini`

## Task objective

Implement **Milestone 00 only**: turn the scaffold into a clean, runnable, locally verifiable repository foundation. Do not implement the Realtime API yet.

## Required work

1. Verify the project root, branch, Git status, Node version, npm version, and scaffold contents. Preserve any user files already present. If this directory is not yet a Git repository, initialize local Git on `main`; do not add a remote.
2. Review `README.md`, `docs/ARCHITECTURE.md`, `docs/TECH_BASELINE.md`, `docs/ROADMAP.md`, `docs/SECURITY.md`, and `docs/decisions/ADR-0001-technology-baseline.md`.
3. Inspect all workspace `package.json` files and TypeScript configurations. Resolve only genuine setup issues; do not make speculative architecture changes.
4. Install dependencies using npm and generate `package-lock.json` if the environment permits network access.
5. Verify the API health endpoint can start locally on `127.0.0.1:3000`.
6. Verify the Vite client can start locally on `127.0.0.1:5173` and reaches the API through the `/api` proxy.
7. Run type checks, tests, and production builds. Fix any problems caused by the scaffold.
8. Check `.gitignore` prevents `.env`, database files, logs, build output, and dependencies from entering Git.
9. Review that no API key, token, password, user data, or private local path is committed.
10. Update documentation with exact verified setup commands and any Windows-specific issues.

## Explicit non-goals

- Do not call OpenAI APIs.
- Do not implement `/api/realtime/client-secret` or any token endpoint.
- Do not install or configure `@openai/agents` yet.
- Do not implement a microphone, audio stream, transcript UI, or tutor chat.
- Do not add database tables or user authentication.
- Do not migrate or copy the old LinguaPath `index.html` into the application. It is a future design reference only.
- Do not create a GitHub repository, remote, branch protection, push, deployment, or cloud resource.
- Do not commit changes unless the user separately asks.

## Acceptance criteria

- `npm install` completes successfully, or any network/native-module blocker is clearly reported.
- `npm run dev:api` starts the API on loopback.
- `GET http://127.0.0.1:3000/api/health` returns HTTP 200 with a small JSON health response.
- `npm run dev:web` starts the Vite client on loopback.
- The web page shows API connectivity as healthy when the API is running, and a useful error when it is not.
- `npm run typecheck`, `npm run test`, and `npm run build` pass.
- No secrets are present in tracked files.
- The Git working tree and final changes are accurately reported.

## Stop conditions

Stop and report rather than improvising if:

- the directory contains unrelated or unreviewed user work;
- the installed Node version is not 26.x and changing it would affect other projects;
- a package's compatibility with Node 26 or Windows is uncertain;
- an API or SDK behavior cannot be verified from current official documentation;
- a change would require public exposure, external hosting, credentials, or a GitHub action not approved by the user.

Work incrementally. The goal is a verified foundation, not a premature implementation of the whole product.

---
