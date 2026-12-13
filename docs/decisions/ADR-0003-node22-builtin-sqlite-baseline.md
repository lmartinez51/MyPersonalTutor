# ADR-0003: Node.js 22+ and Built-in `node:sqlite` Baseline

- Status: Accepted
- Date: 2026-12-12
- Supersedes: Node.js `>=20.19.0` and `better-sqlite3` runtime/database decisions in [ADR-0001](ADR-0001-technology-baseline.md)

## Context

ADR-0001 initially selected Node.js `>=20.19.0` and `better-sqlite3` (`^11.10.0`) for local Windows development. When aligning the repository for seamless development and interactive preview in Google AI Studio Build (Linux x64 containers running Node.js `v22.23.5` without native addon build toolchains), native `better-sqlite3` compilation became a portability blocker.

Node.js `22.13.0+` ships `node:sqlite` (`DatabaseSync`) without requiring command-line flags, eliminating native addon builds while preserving full local SQLite functionality (foreign keys, WAL mode, transactional migrations, and synchronous repository queries).

## Decision

1. **Node.js baseline**: Require Node.js `>=22.13.0` (`engines.node: ">=22.13.0"`), verified on Node.js `v22.23.5` and npm `10.9.9`.
2. **TypeScript Node typings**: Align `@types/node` to `^22.13.0` so `node:sqlite` uses first-party TypeScript declarations.
3. **SQLite adapter**: Use Node.js's built-in `node:sqlite` (`DatabaseSync`) wrapped behind the internal `SqliteDatabase` adapter in `apps/api/src/database/connection.ts`. Do not depend on `better-sqlite3`.
4. **Canonical package manager**: Keep `npm` (`packageManager: "npm@10.9.9"`, `engines.npm: ">=10.8.1"`) with `package-lock.json` as the single authoritative lockfile. Ignore platform-generated `bun.lock` artifacts so they do not become a second lockfile.
5. **No premature Node 26 upgrade**: Do not target Node 26 solely to eliminate Node 22's `node:sqlite` warning, and do not suppress the `ExperimentalWarning` at runtime.

## Consequences

- Zero native C++ compilation is required on Linux x64 containers or developer laptops running Node.js `>=22.13.0`.
- Node.js 20.x is no longer supported because `node:sqlite` is unavailable in Node 20.
- Node 22 emits `ExperimentalWarning: SQLite is an experimental feature and might change at any time` when `node:sqlite` is loaded; this warning is expected and documented.
- Local SQLite schema, migrations, and repository contracts remain unchanged and portable to the learner's laptop.

## Revisit when

- `node:sqlite` stabilizes or changes API in a future Node.js LTS release adopted by both the development environment and the learner's local machine.
- A demonstrated runtime defect in `node:sqlite` requires evaluating an alternative local SQLite driver.
