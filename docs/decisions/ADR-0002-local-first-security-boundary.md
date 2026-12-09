# ADR-0002: Local-First Security Boundary

- Status: Accepted
- Date: 2026-12-02

## Decision

During local development, the API binds to `127.0.0.1` and the browser accesses it through the Vite `/api` proxy. No public port, LAN binding, wildcard CORS, remote login, or hosted deployment is part of the foundation.

The long-lived OpenAI credential stays on the API. The browser receives only short-lived credentials required for an individual Realtime session.

## Rationale

The application is initially for one developer on one personal computer. Exposing a development API without authentication would create unnecessary risk. The local-only boundary keeps the first milestone small and auditable.

## Revisit when

The user requests remote access, another device, multi-user support, or deployment beyond the local machine. Before that change, design authentication, TLS, origin controls, rate limiting, abuse prevention, secret management, data retention, and backup/restore.
