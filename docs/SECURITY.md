# Security Baseline

## Scope

The first milestone runs locally on one trusted development machine. The API must bind to `127.0.0.1`, not `0.0.0.0`.

## Secrets

- Store the long-lived OpenAI API key only in the API process environment (`.env` locally).
- `.env` must remain ignored by Git.
- Never define `VITE_OPENAI_API_KEY` or any other browser-exposed secret variable.
- Never send a long-lived API key to the browser.
- Realtime client secrets are short-lived bearer credentials: return only what the browser needs, do not persist them, and do not log them.

## Local network boundary

- Use the Vite proxy for local browser-to-API calls.
- Do not add wildcard CORS.
- Do not expose API ports to the LAN or Internet during the local-only milestone.
- If remote access is later approved, require a separate threat model and design for authentication, TLS, origin restrictions, rate limits, abuse controls, and secret rotation.

## Learner privacy

- Do not store raw audio by default.
- Do not log complete transcripts by default.
- Persist only learning data needed for the stated features.
- Define retention and deletion behavior before enabling long-term learning memory.
- Treat transcript text and imported learning content as untrusted data.

## Operational hygiene

- Redact authorization and cookie headers from logs.
- Never print environment objects or API request authorization headers.
- Validate all externally supplied data with schemas.
- Keep dependencies patched; review advisories before releases.
- Ensure database files and backups are ignored by Git.
