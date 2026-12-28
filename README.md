<p align="center">
  <a href="https://tracking.sheephost.fr"><img src="docs/brand/social-preview.png" alt="SheepTrack: every visit leaves a trace" width="720"></a>
</p>

<h1 align="center"><img src="docs/brand/logo.svg" alt="SheepTrack" width="280" height="64"></h1>

<p align="center">
  <b>Self-hosted product analytics, session replay, feature flags and GDPR consent.</b><br>
  Your data stays on your server.
</p>

<p align="center">
  <a href="https://tracking.sheephost.fr">Website</a> ·
  <a href="docs/install.md">Install</a> ·
  <a href="docs/self-hosting.md">Self-hosting</a> ·
  <a href="docs/api.md">API and MCP</a> ·
  <a href="docs/ops.md">Operations</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="https://github.com/SheepHost/sheeptrack/actions/workflows/ci.yml"><img src="https://github.com/SheepHost/sheeptrack/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSING.md"><img src="https://img.shields.io/badge/license-AGPL--3.0%20%2B%20MIT-007c80" alt="License: AGPL-3.0 core, MIT SDKs"></a>
  <a href="https://www.npmjs.com/package/@sheeptrack/web"><img src="https://img.shields.io/npm/v/@sheeptrack/web?label=%40sheeptrack%2Fweb&color=007c80" alt="npm version"></a>
</p>

## What you get

- **Product analytics**: events, funnels, cohorts, returning visitors, errors.
- **Session replay**: recorded sessions played back in a sandboxed player.
- **Feature flags and experiments**, evaluated by a shared protocol in the server and the SDKs.
- **GDPR consent** banner and consent log.
- **Small SDKs**: browser core under 11.5 KB gzip, plus Android (Kotlin) and a CLI.
- **REST API and MCP server** for scripts and AI assistants.
- **Simple to run**: one NestJS application (it also serves the dashboard) and PostgreSQL 17; object storage is an external S3 (RustFS).

Try it or read more at **[tracking.sheephost.fr](https://tracking.sheephost.fr)**.

## Monorepo structure

```
packages/protocol   ingestion types and flag evaluation (shared reference)
packages/sdk-web    browser SDK (@sheeptrack/web): core < 11.5 KB gzip, replay and consent loaded separately
packages/player     replay player, sandboxed in an iframe
apps/server         NestJS API: ingestion /i/v1, administration /api/v1, serves the dashboard, player and SDK
apps/dashboard      Angular interface
sdks/android        Kotlin SDK (sheeptrack module) and sample application
deploy/             Dockerfile, Dokploy docker-compose, k6 load scripts
docs/               specification, architecture, installation, GDPR templates
```

## Getting started in development

Requirements: Node 24.15 or later, Docker, pnpm 12 (via corepack).

```bash
corepack enable && pnpm install
cp apps/server/.env.example apps/server/.env
pnpm --filter @sheeptrack/server db:up      # PostgreSQL 17 + RustFS (+ Mailpit and a test OIDC provider), bucket, migrations
pnpm -r build
pnpm --filter @sheeptrack/server start      # http://localhost:3000
```

The published Docker image includes the commercial `ee/` modules; they stay inactive without a licence key. Set `SHEEPTRACK_EE=off` to run without that code.

Quick trial without Node: `docker compose up --build` (full stack, http://localhost:3000). The port only listens on `127.0.0.1` and the secrets are dev values: for production, see [docs/self-hosting.md](docs/self-hosting.md) (your own server) or [docs/install.md](docs/install.md) (Dokploy).

Demo data (optional): add `http://localhost:3000` to a project's allowed origins, then
`node apps/server/scripts/seed-demo.mjs --key pk_xxx` (sessions, funnel, errors, returning visitors over 14 days).

## First steps in the application

1. **Create an account** at `/login`. On first sign-in, the **Welcome** screen asks for the project name and the site address: it becomes the allowed origin (only this site can send events).
2. **Install**: Settings > Installation is a three-step guide (allow the site, copy the snippet for your stack or the prompt for an AI agent, verify). Step 3 is checked off as soon as the first event arrives.
3. **Explore**: the "What's next?" suggestions lead to the overview, business events, funnels, the team and consent. Each view has its "?" link and its empty states point to the matching guide (`/help`, 29 guides in fr/en).

For a coding agent: `GET /llms.txt` (integration guide) and `GET /i/v1/doctor?key=pk_…&origin=…` (diagnostic with the fix for each problem).
For a script or a server: REST API `/api/v1` with a private key `sk_…` (scopes per domain, rate limit per key), OpenAPI specification at `/api/v1/openapi.json`, interface at `/api/docs`.
For an AI assistant (Claude, Cursor…): MCP server `POST /mcp` with the same key, to be enabled in Settings > AI agents (MCP).

## Tests

- `pnpm -r test`: unit tests for each package.
- `pnpm --filter @sheeptrack/server test:e2e`: server e2e (requires `db:up`).
- `cd sdks/android && ./gradlew :sheeptrack:test`: JUnit tests for the Android SDK (JDK 17).
- Load: `k6 run -e BASE_URL=... -e API_KEY=... deploy/k6/ingest.js` (NFR-03) and `deploy/k6/two-orgs.js` (NFR-19).

## Documentation

- [Installing on Dokploy](docs/install.md): going to production in under 15 minutes.
- [Self-hosting on one server](docs/self-hosting.md): without Dokploy, with the memory and disk to plan for.
- [API and MCP](docs/api.md): authentication, scopes, rate limits, pagination, OpenAPI, compatibility policy, MCP tools.
- [Sign in with Google](docs/google-sign-in.md): the Google Cloud settings and the three variables to set.
- [Operations](docs/ops.md): scheduled tasks, backups, metrics, Stripe billing (SaaS mode).
- SDK references: [web SDK](docs/sdk-web.md) (options, methods, events, limits, framework recipes), [Android SDK](docs/sdk-android.md) and the [ingestion protocol](docs/ingestion-protocol.md) (`/i/v1`, for third-party clients).
- User guides: in the application at `/help` (sources in `apps/dashboard/src/app/features/help/content/`).
- [Specification](docs/specification.md) and [architecture](docs/ARCHITECTURE.md).
- GDPR templates: [docs/privacy/](docs/privacy/).
- [Visual identity](docs/brand/BRAND.md): logo, grid, colors and usage.

## License

Server, dashboard and player: GNU AGPL v3 (`LICENSE`). Web SDK, Android SDK, CLI and protocol: MIT. `ee/` folder: commercial license (the official Docker image includes it, locked without a license key). Details, trademark and contributions: [LICENSING.md](LICENSING.md).

CI checks that the production dependencies of the server, dashboard and web SDK use permissive licenses (MIT, Apache-2.0, BSD, ISC and a few others), with one reviewed exception listed in LICENSING.md.
