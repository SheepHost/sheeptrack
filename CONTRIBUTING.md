# Contributing to SheepTrack

Thanks for your interest. This page gets you from a fresh clone to a green build.

## Status of outside contributions

Outside contributions are **not accepted yet**: the contributor licence agreement (CLA) that lets us publish code under the AGPL and the commercial licence is not written. Issues, bug reports and discussions are welcome now. See [LICENSING.md](LICENSING.md).

## Set up

You need Node 24.15 or newer, pnpm 12 (`corepack enable`) and Docker.

```bash
pnpm install
cp apps/server/.env.example apps/server/.env
pnpm --filter @sheeptrack/server db:up     # PostgreSQL 17 + RustFS, bucket, migrations
pnpm -r build
pnpm --filter @sheeptrack/server start     # http://localhost:3000
pnpm --filter @sheeptrack/dashboard start  # dashboard with live reload, proxies /api to :3000
```

Optional demo data: `node apps/server/scripts/seed-demo.mjs --key pk_xxx` (see the README).

## Before you open a pull request

```bash
pnpm lint
pnpm -r build
pnpm -r test
pnpm --filter @sheeptrack/server test:e2e   # server changes; needs db:up
```

- One concern per pull request, branched from `main`.
- Add a test for a bug fix or a new behaviour, including the edge cases (empty input, limits, failures).
- Dashboard text goes in both `fr.json` and `en.json`.
- Keep `ee/` and the rest of the code apart: nothing outside `ee/` imports from `ee/`.
- No secrets, real keys or private URLs in the repository.

More detail for the code layout, conventions and pitfalls: [CLAUDE.md](CLAUDE.md) (useful for people as well as agents).

## Reporting a security problem

Do not open a public issue. See [SECURITY.md](SECURITY.md).
