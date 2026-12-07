# Phase B — shared rules for server agents

First read `docs/ARCHITECTURE.md` (ponytail, graphify, no commits), then this file.

## Where you work
- You are in an **isolated git worktree**: your current directory is a copy of the repo on your own branch. Work only inside it. Run `pnpm install` at the worktree root on startup.
- Copy the dev env: `cp /home/rpinsolle/git/SheepTrack/apps/server/.env apps/server/.env` (Postgres :5433 and S3 are already running in docker, shared with the other agents — never run `db:down`, `prisma migrate reset` or `prisma migrate dev`).
- Commands (from `apps/server`): `pnpm db:migrate`, `pnpm test`, `pnpm test:e2e`, `pnpm db:generate`. E2E harness: `src/e2e/harness.ts` (creates random orgs, so parallel runs do not interfere with each other).

## Existing server code (reuse it, do not rewrite it)
- Access to an org's data: `prisma.tenant(tx => …)` (sets `app.org_id`, RLS). `:projectId` / `:orgId` route parameters are checked by the existing guards. Audit: `AuditService.log()` (`src/core`). Use `graphify query` to find guards, decorators, S3 services and config caches.
- The stub modules are already registered in `AppModule`: **do not modify `app.module.ts`**; only fill in the folders assigned to you (you may add files, providers and controllers there). If you need a service from another module, export it from its module without changing its logic.
- Sessions are keyed by `(project_id, id)`: replay read routes live under `/api/v1/projects/:projectId/sessions/:id/...`.

## Schema
- `prisma/schema.prisma`: **targeted** changes only (Edit), never a rewrite. Every change = a hand-written SQL migration in `prisma/migrations/<prefix>_<name>/migration.sql`, applied by `pnpm db:migrate`. The prefix is assigned per agent (see your mission). RLS is mandatory on any new table holding org data.

## Quality
- Every read endpoint must be covered by the existing leak test (it introspects the routes: check that it still passes).
- One test per non-trivial computation; parameterized analytics SQL (`$queryRaw` / `Prisma.sql`), never concatenation of user values.
- Document every endpoint in Swagger (DTO + `@ApiTags`): the dashboard generates its client from `/api/docs-json`.
- At the end: `pnpm build && pnpm test && pnpm test:e2e` green, `graphify update .`, then a report of ≤ 15 lines: endpoints (method + path + response shape in one line), deviations, risks.
