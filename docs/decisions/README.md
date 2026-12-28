# Architecture Decision Records

Accepted decisions are recorded as numbered ADRs. Do not silently reverse an accepted decision. Propose a new ADR or amend an existing one with rationale and consequences.

## Index

- [ADR-0001: Technology Baseline](ADR-0001-technology-baseline.md) — Historical initial baseline (Node.js 20.19.0 and `better-sqlite3` superseded by ADR-0003).
- [ADR-0002: Local-First Security Boundary](ADR-0002-local-first-security-boundary.md) — Historical loopback-only/Vite-proxy boundary (development topology superseded by ADR-0004; local-first security intent preserved).
- [ADR-0003: Node.js 22+ and Built-in `node:sqlite` Baseline](ADR-0003-node22-builtin-sqlite-baseline.md) — Active runtime and local SQLite baseline.
- [ADR-0004: Local-First Runtime, Single-Port Serving, and AI Studio Preview Boundary](ADR-0004-local-first-runtime-and-preview-boundary.md) — Active hosting, single-port Fastify serving, host binding, strict Realtime origin validation, and ephemeral preview boundary.
- [ADR-0005: Portable Local Runtime and Per-User Operating-System Data Directories](ADR-0005-portable-runtime-and-user-data-directories.md) — Active read-only install root vs. OS per-user data directories, `APP_DATA_DIR` precedence, production `.env` policy, static asset preflight, and graceful shutdown ordering.
- [ADR-0006: Native macOS SwiftUI Launcher, Embedded Node.js `arm64` Runtime, and Traditional macOS Login Keychain Integration](ADR-0006-macos-native-launcher-and-embedded-runtime.md) — Native SwiftUI launcher supervising the bundled Node.js `26.15.1` (`darwin-arm64`) backend, traditional non-synchronizable macOS login Keychain storage, enforced read-only `.app` layout, and private-use macOS packaging (implemented in source; pending Apple M2 / macOS Sequoia hardware validation).
