# CLAUDE.md

Guide for contributors and coding agents. Facts below come from the code and CI; when in doubt, trust the scripts in each `package.json`.

## What this is

SheepTrack is a self-hostable product analytics tool: event ingestion, session replay, feature flags and experiments, funnels/cohorts, GDPR consent, REST API and MCP server. One NestJS app (also serves the Angular dashboard, the replay player and the web SDK) plus PostgreSQL 17 and an external S3 (RustFS). Open core: AGPL core, MIT client SDKs, commercial `ee/`.

## Repository map

| Path | What |
|---|---|
| `apps/server` | NestJS 11 monolith (`@sheeptrack/server`, AGPL). Ingestion `/i/v1`, admin API `/api/v1`, MCP `/mcp`. Prisma schema and migrations in `prisma/`, e2e tests in `src/e2e/` |
| `apps/dashboard` | Angular 22 dashboard (standalone, signals, vitest unit tests, Playwright e2e in `e2e/` with a mocked API, and `e2e-live/` against a real server) |
| `packages/protocol` | `@sheeptrack/protocol` (MIT): ingestion types and flag evaluation, shared by server and SDKs. Consumed from `dist/` |
| `packages/sdk-web` | `@sheeptrack/web` (MIT): browser SDK with a gzip size budget |
| `packages/player` | Replay player, sandboxed in an iframe (AGPL) |
| `packages/cli` | `@sheeptrack/cli` (MIT) |
| `packages/action` | GitHub Action that uploads source maps with the CLI (MIT, not published to npm). See `docs/github-action.md` |
| `sdks/android` | Kotlin SDK (`sheeptrack`, `sheeptrack-compose`) and `sample` app (MIT), Gradle |
| `ee/` | Commercial modules (`ee/server` = `@sheeptrack/ee-server`, `ee/tools` = licence-key issuing). See `ee/README.md` |
| `deploy/` | `Dockerfile`, production compose (Dokploy), `selfhost/` (one server without Dokploy), dev compose (Postgres + RustFS), k6 load scripts |
| `docs/` | `ARCHITECTURE.md`, `install.md`, `ops.md`, `api.md`, `perf.md`, privacy templates, brand |

Workspace: `pnpm-workspace.yaml` covers `apps/*`, `packages/*`, `ee/*`. Android is not a pnpm package.

## Setup and commands

Requirements: Node >= 24.15 (CI uses 24), pnpm 12 (`corepack enable`), Docker. Run from the repo root unless stated.

```bash
pnpm install
cp apps/server/.env.example apps/server/.env
pnpm --filter @sheeptrack/server db:up        # Postgres 17 (:5433) + RustFS (:9100) + Mailpit (:1025 SMTP, :8025 inbox) + dex (:5556 OIDC), bucket, migrations
pnpm -r build                                  # builds everything (protocol first, via workspace deps)
pnpm --filter @sheeptrack/server start         # http://localhost:3000
```

- Dashboard dev server: `pnpm --filter @sheeptrack/dashboard start` (`ng serve`, proxies `/api` to `localhost:3000`).
- Lint: there is no `lint` script in this repo (CI runs `pnpm -r --if-present run lint`, which currently does nothing). Type checking is the compile step: `pnpm -r build`, plus `pnpm --filter @sheeptrack/web typecheck`.
- Unit tests, all packages: `pnpm -r test` (server tests build first, then run `node --test` on `dist/**/*.test.js`).
- Server e2e (needs `db:up` and `.env`): `pnpm --filter @sheeptrack/server test:e2e`. It builds, creates the bucket, migrates, then runs `dist/**/*.e2e.js` with concurrency 1. Without `ee/`: `SHEEPTRACK_EE=off pnpm --filter @sheeptrack/server test:e2e`.
- `ee/` tests: `pnpm --filter @sheeptrack/ee-server test`, `test:e2e`, and `pnpm --filter @sheeptrack/ee-tools test`.
- Dashboard unit tests: `pnpm --filter @sheeptrack/dashboard test`. Playwright: `pnpm --filter @sheeptrack/dashboard test:e2e` (starts `ng serve` on port 4300 itself and mocks the API; needs `pnpm exec playwright install chromium` once).
- Dev mail and SSO: to read the e-mails the server sends, set `SMTP_URL=smtp://localhost:1025` in `apps/server/.env` and open http://localhost:8025 (Mailpit). To try OIDC, set `OIDC_ISSUER=http://localhost:5556/dex`, `OIDC_CLIENT_ID=sheeptrack-dev`, `OIDC_CLIENT_SECRET=sheeptrack-dev-secret` (users `alice@example.com` and `bob@example.com`, password `password`; config in `deploy/dev/dex.yaml`, redirect URIs for ports 3000, 3101, 3102).
- Playwright against a real server (sign-up with and without e-mail verification, login with TOTP, logout and login, invitations, SSO and TOTP after SSO): `pnpm --filter @sheeptrack/dashboard test:e2e:live`. Needs `db:up`, `apps/server/.env` and `pnpm -r build` first. It starts two multi-tenant servers itself (ports 3101 with e-mail verification, 3102 without), reads the messages through Mailpit's API and signs in at dex. The suite is not part of CI. Specs are in `apps/dashboard/e2e-live/`; the SSO spec deletes `alice@example.com` and `bob@example.com` from the database first.
- SDK size budget (gzip, core must stay under 11.5 KB): `pnpm --filter @sheeptrack/web size` (writes `packages/sdk-web/SIZES.md`).
- Android: `cd sdks/android && ./gradlew :sheeptrack:test` (JDK 17).
- DB: `db:migrate` applies migrations, `db:generate` regenerates the Prisma client, `db:diff` prints SQL for schema changes, `db:down` stops the dev stack.
- OpenAPI snapshot (`apps/server/openapi/operations.txt`): after adding or changing a public route, run `UPDATE_OPENAPI=1 pnpm --filter @sheeptrack/server test:e2e` (see `docs/api.md`).

## Code conventions

- **Server language**: TypeScript ESM (`.js` suffix in imports), NestJS, Prisma 7 with the `pg` adapter. The generated client is in `apps/server/src/generated` (not committed; `build` runs `prisma generate`).
- **Migrations**: hand-written SQL in `apps/server/prisma/migrations/<timestamp>_<name>/migration.sql`, applied by `scripts/migrate.mjs` with `DATABASE_MIGRATE_URL` (owner role). Edit `schema.prisma`, then use `db:diff` to draft the SQL. Never edit a migration that has shipped; add a new one.
- **Multi-tenancy and RLS**: tenant tables have PostgreSQL row-level security. The app connects as a non-owner role, so queries return nothing unless the transaction sets `app.org_id`. Always go through `PrismaService.withOrg(orgId, tx => ...)`, or `prisma.tenant(...)` for the current request. New tenant tables need `ENABLE ROW LEVEL SECURITY` and a policy in their migration (see `20261020000100_tenancy`).
- **Auth decorators** (`apps/server/src/auth/decorators.ts`): `@Public()` (no auth), `@NoTenant()` (authenticated, no org), `@MinRole(role)` (default viewer for GET/HEAD, member otherwise), `@Scope()` / `@Resource()` for API-key scopes, `@Tenant()` param decorator for the resolved `{ principal, orgId, role }`. Every write route needs a role check; e2e sweeps all write routes against a foreign org and a viewer.
- **Dashboard i18n**: all UI text is in `apps/dashboard/src/app/i18n/fr.json` and `en.json`, used as `t('key', {name})` through the `I18n` service. Both files must have the same keys and placeholders (`i18n-parity.spec.ts` fails otherwise). Never hard-code UI strings.
- **Design**: `apps/dashboard/DESIGN.md` (visual system) and `apps/dashboard/PRODUCT.md` (users, positioning); read them before UI work. `apps/dashboard/FEATURES.md` lists features.
- **Config**: env vars are parsed in `apps/server/src/config.ts`; modes `TENANCY_MODE=single|multi`. Document new variables in `apps/server/.env.example`, `deploy/.env.example` and `docs/install.md` or `docs/ops.md`.
- **Dependencies**: only permissive licences (CI checks MIT, Apache-2.0, BSD, ISC and a few others). pnpm enforces a 7-day minimum release age and blocks exotic sub-dependencies; check `pnpm-workspace.yaml` before adding or pinning.

## Open core rules

- Code outside `ee/` must never import from `ee/`. The server loads the edition at runtime through `apps/server/src/modules/ee-loader.ts` and works without it. `ee/` uses the core through the package name (`@sheeptrack/server/<path>.js`), never relative paths.
- Paid module keys live in `apps/server/src/modules/keys.ts` and `MODULE_KEYS` in `ee/tools/license-lib.mjs` (a test checks they match). Gate routes with `@RequireModule('<key>')`; an unavailable module answers 402 `module_required`. Adding a module: `ee/README.md`.
- Licences are per folder: AGPL for `apps/server`, `apps/dashboard`, `packages/player`; MIT for `packages/sdk-web`, `packages/cli`, `packages/action`, `packages/protocol`, `sdks/android`; commercial for `ee/`. Details in `LICENSING.md`. Do not move code across these boundaries without a decision from the maintainer.
- No secrets in the repo: no real keys, tokens, passwords or private URLs. `.env.example` files hold dev placeholders only. The licence signing key is never committed.
- The contributor licence agreement (CLA) is not written yet, so outside contributions are not accepted for now.
- "SheepTrack" name and logo are not covered by the licences.

## Known pitfalls

- `@sheeptrack/protocol` is consumed from its `dist/`. After changing `packages/protocol/src`, run `pnpm --filter @sheeptrack/protocol build` before server or SDK tests, otherwise they use stale code. `pnpm -r build` handles the order.
- Server tests (`pnpm test`) run on compiled output in `dist/`; a stale or partial `dist/` gives confusing failures. Rebuild first.
- Server e2e tests share one database and run with concurrency 1. The harness creates random orgs, so reruns do not collide, but do not run two e2e suites against the same database at once.
- Dashboard unit tests that read `document.cookie` (CSRF specs in `src/app/core/`) have been seen to fail depending on test order; rerun a single failing spec before assuming a regression.
- The root `docker-compose.yml` is the local stack (port bound to 127.0.0.1, dev secrets). Production uses `deploy/docker-compose.yml`. Hostnames are set in Dokploy, not in compose labels.
- Some docs (`docs/ARCHITECTURE.md`, `docs/TODO.md`) are historical notes and may lag the code.

## Pull request flow

1. Branch from `origin/main` (`feat/...`, `fix/...`, `docs/...`); keep one concern per PR.
2. Before pushing, run build, unit tests and, for server changes, the e2e suite; test edge cases yourself rather than leaving them to review.
3. Open a PR to `main`. CI (`.github/workflows/ci.yml`) runs: build, unit tests, server e2e on Postgres 17 + S3, SDK size budget, `pnpm audit --prod` (high), licence check, Semgrep (`p/default`, `p/typescript`, must be clean), and Android JUnit tests. All must pass.
4. Renovate (`renovate.json`) opens dependency PRs on Monday mornings, grouping minor and patch updates and waiting 7 days after release. Major Node and PostgreSQL bumps are disabled on purpose.
5. Tags `v*` publish the Docker image to GHCR and trigger the deploy; `sdk-web-v*` tags record the SDK sizes. Do not tag without the maintainer.
6. Write commit messages, PR titles and descriptions, and issues **in English**, in plain language. Do not add AI attribution lines.
7. Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and PR titles: `feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:`, `perf:`, `ci:`; `feat!:` or a `BREAKING CHANGE:` footer for a breaking change. A scope is welcome (`feat(sdk-web): ...`).
8. npm and Android SDK releases are automatic (release-please, `.github/workflows/release.yml`). Merged `feat:` / `fix:` commits that touch `packages/sdk-web` or `packages/cli` open a release PR with the version bump and changelog; merging it tags, creates the GitHub release and publishes to npm (secret `NPM_TOKEN`). `sdks/android` works the same way, but only gets an `android-v*` tag: JitPack builds the SDK from it. Never bump versions, edit those changelogs or run `npm publish` by hand.
