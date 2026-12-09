# SheepTrack — architecture & conventions (shared brief for all agents)

Full spec: `docs/specification.md` (the requirements document, as text). Read **only** the sections you need with `sed -n 'A,Bp' docs/specification.md`:

| Section | Lines |
|---|---|
| Goals, scope, M/S/C/W priorities | 1-187 |
| Projects, organizations, SaaS (FR-PRJ, FR-ORG) | 188-343 |
| Web & mobile SDK (FR-COL) | 344-435 |
| Consent (FR-CMP) | 436-539 |
| Web replay (FR-RPW) | 540-624 |
| Mobile / Android replay (FR-RPM, FR-RPF, FR-RPK) | 625-784 |
| Analytics (FR-ANA) | 785-829 |
| Flags & experiments (FR-FLG) | 830-901 |
| Advanced analytics (FR-ADV) | 902-963 |
| Debug (FR-DBG) | 964-997 |
| UI (FR-UI) + Design & motion | 998-1289 |
| NFR | 1290-1425 |
| Security (SEC) | 1426-1520 |
| Architecture, data model, API | 1521-1945 |
| Deployment, env vars | 1946-2023 |
| Acceptance tests | 2024-2140 |
| Settled questions (Q1-Q15) | 2359-2380 |

Requested scope: **everything** (M + S + C), except W. Flutter/Capacitor/iOS are out of v1 (extensions); Android Kotlin is in v1.

## Monorepo (pnpm workspaces, Node 24, pnpm 12)

```
packages/protocol   @sheeptrack/protocol  ingestion types + flag evaluation (REFERENCE, do not change without the orchestrator)
                    test-vectors/flags.json: every SDK/server must reproduce these results exactly
packages/sdk-web    @sheeptrack/web       browser SDK: core (<11.5 KB gzip), replay (rrweb, lazy), consent (lazy), flags, errors
packages/player     @sheeptrack/player    sandboxed player (iframe): DOM mode (@rrweb/replay) + image mode (Android)
apps/server         NestJS 11 monolith: /i/v1 (ingestion), /api/v1 (admin), serves the dashboard + player as static files
apps/dashboard      Angular (latest stable, standalone, signals, zoneless if possible)
sdks/android        Kotlin SDK (`sheeptrack` lib) + `sample` app
deploy/             Dockerfile, docker-compose (2 containers: app + postgres; external S3), k6
```

Adding dependencies: `pnpm --filter <pkg> add <dep>` (if the lockfile conflicts because another agent is installing in parallel: wait a few seconds and retry). Permissive licenses only (MIT/Apache-2.0/BSD/ISC) — NFR-14.

## Technical decisions (non-negotiable)

- **2 containers**: app + PostgreSQL 17. No Redis, Kafka, BullMQ or ClickHouse. Scheduled jobs = `@nestjs/schedule` inside the app, locked with `pg_advisory_lock`.
- **Prisma** for CRUD, **raw SQL** (parameterized `$queryRaw`) for analytics, behind an `EventStore` interface (so switching to ClickHouse stays possible).
- **Multi-org from v1**: every business table has `organization_id` (or derives it from `project_id`). **PostgreSQL RLS** is enabled on the event/session/config tables, with the context set per request via `set_config('app.org_id', …, true)` inside a transaction. The app connects with a role that does **not own** the tables (otherwise RLS is bypassed). `TENANCY_MODE=single|multi`.
- `events` is partitioned by month (raw SQL in the migration + future partitions created by a scheduled job); retention = DROP PARTITION, plus DELETE for projects with a shorter retention.
- Replay: S3 blobs `o/{org_id}/p/{project_id}/s/{session_id}/{seq}.json.gz` (FR-ORG-04), `replay_chunks` index unique on `(session_id, seq)`. S3 client = `@aws-sdk/client-s3` (RustFS compatible, `forcePathStyle`).
- Passwords use argon2id (`argon2`); sessions are a JWT in an httpOnly SameSite=Lax cookie + double-submit CSRF; TOTP (`otpauth`) with 10 single-use backup codes (SHA-256 hashes in `users.totp_backup_hashes`); a per-user `session_version` (JWT claim `sv`) is bumped on TOTP enable/disable, password reset and logout to revoke every session; OIDC (`openid-client`).
- Ingestion: batched insert **before** the 202 response (no external queue). In-memory rate limit per key, per IP and per org (token bucket) → 429 + `Retry-After`.
- JSON logs (`pino`/`nestjs-pino`), Prometheus `/metrics` (`prom-client`), `/healthz`, `/readyz`.
- GeoIP: `maxmind` (reads a local .mmdb at `GEOIP_DB_PATH`, optional); the IP is then truncated/dropped (SEC-04). `X-Forwarded-For` is honored only if `TRUST_PROXY` is set.

## Ingestion protocol (SDK ↔ server contract)

Types: `packages/protocol/src/index.ts`. Transport rules:

- Public key: the `api_key` field of the body (events, consent) **or** the `?key=` query (required for replay, because `sendBeacon` cannot set a header). Replay sequence: `X-Seq` header **or** `?seq=` query.
- The body may be gzipped: the server detects the magic bytes `1f 8b` (no `Content-Encoding` needed). `Content-Type` may be `text/plain` (sendBeacon without a CORS preflight).
- Origin: `Origin` must belong to `projects.allowed_origins` (web). Mobile apps send no Origin: accepted if the project has an `allowed_app_ids` containing the `X-App-Id` header (or if no origin is configured, in dev).
- Codes: 202, 400, 401/403, 413, 429 (+Retry-After). SDKs retry with exponential backoff on 429/5xx/network errors, never on other 4xx.
- Server-side consent (FR-CMP-08/SEC-18): an `identified: true` event requires `consent.categories.personalization`, a replay chunk requires `consent.categories.replay`, both checked against the **latest** `consent_logs` entry for `consent.id` (short in-memory cache). Otherwise the event is rejected (identified) or anonymized; the chunk gets a 403.
- Anonymous `distinct_id`: `anon_` prefix. Without `analytics` consent, the SDK writes **no measurement data** (only the visitor's choice is stored): in-memory id (`sessionStorage` is also off limits) — exempt mode FR-CMP-04. With `exempt_analytics`, this in-memory measurement continues before the choice and after the banner is declined (it needs no consent; the server does not check `analytics`); replay, `identify` and any storage remain subject to consent, and a GPC/DNT signal stops it on web (Android has none).
- Flags: `GET /i/v1/flags/definitions?key=&env=` → `{ flags: FlagDefinition[], etag }` (without `server_only` flags); `POST /i/v1/flags` for server-side evaluation. The `$feature_flag_called` event (props `flag`, `variant`/`enabled`) is sent on the first evaluation of a flag per session.
- Reserved events: `$pageview`, `$screen`, `$autocapture`, `$identify`, `$error` (props `message`, `stack`, `type`, `fingerprint?`, `release`), `$feature_flag_called`, `$web_vitals`, `$rageclick`, `$deadclick`, `$errorclick` (a click followed by an error within 1 s; props: position + `fingerprint`, `type`), `$network`, `$console`, `$session_end`.

## Admin API: usage

`GET /api/v1/organizations/:orgId/usage` → `{ period: 'YYYY-MM', usage: {...}, limits: {...}, daily }`. `daily`: `Array<{ day: 'YYYY-MM-DD' (UTC), events, replay_sessions, replay_bytes, flag_evaluations, projects }>`, one entry per day from the 1st of the month to today, with days without activity set to 0 (recomputed from stored data; `flag_evaluations` is not stored per day, so it is 0; `projects` = projects created that day).

## Code conventions

- Strict TypeScript, ESM. Identifiers in English, UI text in i18n fr + en (FR-UI-04).
- Minimal code, no speculative abstraction; comment only the why.
- Any non-trivial logic has a test (Jest or `node:test` for the server; Vitest for the SDK; JUnit for Kotlin).
- **Do not run `git commit`**: the orchestrator commits after review.
- At the end, write a short report (≤ 15 lines): what is done, what remains, commands to run the tests, risks.

## Design (dashboard, player, banner)

Neo-Basque Tech theme (lines 998-1289 of the spec). CSS tokens to create in `apps/dashboard/src/styles/tokens.css`:
Vert Sommet (Summit Green) `#004D40` (light primary) / `hsl(162 65% 42%)` (dark primary), Rouge Piment (Chili Red) `#FC4F47`, light background Brume d'Iraty (Iraty Mist) `hsl(210 20% 98%)`, dark background Ardoise Roche (Rock Slate) `hsl(200 18% 16%)`, light text `hsl(200 18% 20%)`. Inter (UI) + JetBrains Mono (code/badges), tabular figures. Lucide icons, 1.5 px stroke. Animations: CSS / Web Animations / View Transitions only, transform+opacity only, `prefers-reduced-motion` and `prefers-reduced-transparency` respected.

## Mandatory tools for every agent

1. **At startup**: invoke the `ponytail:ponytail` skill (Skill tool) and apply it throughout: the smallest complete change, no code "for later", one test per non-trivial logic.
2. **To explore existing code**: use the `graphify` skill in query mode (`graphify query "<question>" --budget 1500`, `graphify explain "<Node>"`, `graphify path "A" "B"`) **before** reading files in bulk; then read only the targeted files. Never run the full `/graphify` pipeline (expensive).
3. **At the end** of your task: `graphify update .` from the repo root (AST only, no LLM) so the graph reflects your code.

## Node
Angular 22 requires Node ≥ 24.15 (or ≥ 22.22.3). If `node -v` gives 24.8, run the dashboard builds with `PATH=/usr/bin:$PATH` (system Node 22.23).
