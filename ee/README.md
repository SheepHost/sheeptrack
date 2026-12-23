# ee/: enterprise edition

This folder contains SheepTrack's paid modules. They are under a commercial license (`ee/LICENSE`), not the AGPL.

## Rule

Code outside `ee/` must not import code from `ee/`. It may only load it if it is present, so that an AGPL instance works without it. The published Docker image does include `ee/`; it is inactive without a licence key.
In the other direction, `ee/` can use the core: it does so through the package name `@sheeptrack/server/<path>.js` (the server's `dist`), never through a relative path. This way `ee/` and the server share the same classes (Nest injection, request context).

## Contents

| Folder | Role |
|---|---|
| `server/` | Package `@sheeptrack/ee-server`: Nest modules loaded at startup. Today: `sso` (organization SSO, `server/src/sso`), `audit_log_advanced` (`server/src/audit-advanced`), `extended_replay` (per-project replay retention route, `server/src/extended-replay`), `live_replay` (follow a visit while it happens, `server/src/live-replay`), `s3_export` (daily event files to the customer's own bucket, `server/src/s3-export`), `alerts` (`server/src/alerts`), `ai_replay` (AI session summaries on the Anthropic API, `server/src/replay-ai`) and `scheduled_reports` (dashboards by e-mail, `server/src/scheduled-reports`). |
| `tools/` | Publisher tools: issuing license keys. Never installed on a customer's side. |

## How the server finds `ee/`

`apps/server/src/modules/ee-loader.ts` runs an `import()` whose path is computed at startup. In order:

1. `SHEEPTRACK_EE=off`: nothing is loaded (community instance, even if `ee/` is there, as in the published image).
2. `SHEEPTRACK_EE_DIR`: explicit path (a folder with `dist/index.js`, or a file). A wrong path stops startup.
3. `<repo>/ee/server/dist/index.js`, then the `@sheeptrack/ee-server` package installed next to the server (Docker image).

Nothing found: one info line, and the server starts with the core only. Found but broken (missing dependency, wrong API version): a clearly visible error in the logs, and the server still starts without the modules.

`ee/server/src/index.ts` exports `edition`: the list of Nest modules to add, with `apiVersion: 1`.

## Adding a module

1. Create the folder in `ee/server/src/<module>/` with its Nest module; put its routes there under `@RequireModule('<key>')` (`@sheeptrack/server/modules/require-module.js`).
2. Add it to `edition.modules` and `edition.provides` in `ee/server/src/index.ts`.
3. If the core needs to depend on it (an MCP tool, for example), define an optional injection token in `apps/server/src/modules/` and provide it from `ee/` (see `SSO_ENFORCEMENT` for `sso`). The core checks whether it is present; it imports nothing.
4. The valid module keys are in `apps/server/src/modules/keys.ts` (and `MODULE_KEYS` in `ee/tools/license-lib.mjs`; a test checks that they are identical).
5. Which plan sells it: `PLAN_OFFER` in `apps/server/src/billing/catalog.ts`. While `MODULE_INFO[key].implemented` is false the hosted offer does not grant it and the catalog lists it as `upcoming`; switch it to true in the change that ships the code.
6. Give every route its capability for custom roles (module `custom_roles`): `@Capability('<capability>')` from `@sheeptrack/server/auth/decorators.js`, next to `@MinRole()`, on the method or the class (`@Capability(x, 'write')` counts for writes only, so the read routes of that class still need their own decision). Pick the capability of what the route shows or changes: `manage_organization` for organization settings (alerts, reports, SSO), `manage_project` for project settings (custom domain), `export_data` for anything that sends data out of SheepTrack, `view_replays` / `view_personal_data` for sessions, users or raw events (an AI summary of a replay needs `view_replays`), and the area's own capability (`manage_flags`, `edit_dashboards`, ...) for its writes. A route that every member its role lets in may use takes `@NoCapability()` (method only). If the route returns analyses, run them through `AnalyticsService.run` so breakdowns and property filters stay refused without `view_personal_data`. Then run the ee e2e with `UPDATE_OPENAPI=1` and review the diff of `ee/server/openapi/capabilities.txt`: a route with neither decorator fails the ee e2e and the core `tenancy.e2e.ts` (which loads the edition when it is built, as in CI), so it cannot let a restricted member through unnoticed.

## Modules

| Key | Status |
|---|---|
| `ai_replay` | In `ee/server/src/replay-ai`. `GET`/`POST /projects/:projectId/sessions/:sessionId/ai-summary` (read, generate; members and above generate), `GET /organizations/:orgId/ai-summaries` (the month's use) behind the guard; `GET`/`PATCH /operator/ai-summaries` (instance operator: key status, monthly cap per organization). One Messages API call with the official `@anthropic-ai/sdk` on the instance key `ANTHROPIC_API_KEY`, model `claude-haiku-5-5`, structured output; the prompt is only the anonymized timeline of `apps/server/src/core/timeline.ts`. Counted in `org_usage` (`ai_summaries`) against `ai_replay_settings.summaries_per_month` (default 500): 429 `ai_summary_limit` at the cap, a failed call is given back. The MCP tool `summarize_session` reaches it through the `SESSION_SUMMARIZER` token (opt-in per project). Tests run against a local fake of the API (`fake-anthropic.ts`). See docs/ops.md "AI session summaries". |
| `sso` | In `ee/server/src/sso`. Routes `/organizations/:orgId/sso*` and `/auth/sso/login`, `/auth/sso/callback`. Without the module: setup is refused (402: save connection, add or verify a domain, switch enforcement on); reading, removal and switching enforcement off stay open; sign-in and enforcement keep working, so a lapsed module never turns password login back on. `GET` returns `moduleActive`. Enforcement is provided to the core through the `SSO_ENFORCEMENT` token. Without `ee/` (or with `SHEEPTRACK_EE=off`) the code is absent: nothing is enforced and password login works again. The tables (`sso_connections`, `org_domains`) stay in the core schema. |
| `extended_replay` | In `ee/server`: `PUT`/`DELETE /projects/:projectId/extended-replay` set the duration (91 to 730 days) behind the guard; removing it stays open. The daily retention job in the core (`apps/server/src/retention`) honours it only while `gate.has(orgId, 'extended_replay')`; otherwise the base duration (at most 90 days for new settings) applies. |
| `live_replay` | In `ee/server/src/live-replay`. `GET /projects/:projectId/sessions/:sessionId/live` behind the guard: chunks, events and state of a session since the last call, stateless, polled every 2 s by the dashboard. The core decides what is live (`apps/server/src/replay/live.ts`), for the badge and the `live` filter of the list, which stay free. `settings.replay.live = false` switches it off for a project. See `docs/api.md`, "Live sessions". |
| `audit_log_advanced` | In `ee/server/src/audit-advanced`. Search with filters, streamed CSV/NDJSON export and the long retention are behind the guard; the base log stays free. The core retention job reads the duration through the `AUDIT_RETENTION` token. |
| `s3_export` | In `ee/server`. Settings, test, run and schedule behind the guard (reading and removing stay open). Core hooks: the `s3_export_configs` table, `external-s3.ts` (SSRF-safe client for a customer bucket) and the `PERSON_ERASURE_HOOK` token. See `docs/ops.md`, "S3 export". |
| `alerts` | In `ee/server/src/alerts`. Per-project rules on an event count, page views, JS errors, unique visitors or a funnel's conversion; above / below a value or a % drop / rise over the last hour or day; e-mail, Slack and signed webhook (SSRF guard). Reading and deleting rules stay open; creating, changing, testing and previewing need the module, and an organization without it is not evaluated. Evaluation: a timer under the `alerts.tick` lock. Tables `alert_rules` (RLS), `organizations.alerts_enabled`, `users.language` stay in the core schema. See `docs/ops.md`, "Alerts". |
| `scheduled_reports` | In `ee/server/src/scheduled-reports`. A dashboard e-mailed every week or every month to organization members, each in their own language, with a one-click unsubscribe link. Creating, changing and testing schedules is behind the guard; listing and deleting stay open, and a lapsed module stops the sending without deleting anything. Routes are session-only (they list members' e-mail addresses) and are not in the public OpenAPI spec. Core pieces: the tables `report_schedules`, `report_recipients`, `report_deliveries`, `report_optouts`, the function `due_report_schedules`, `users.language` (shared with alerts) and the mailer's HTML and header support. See `docs/ops.md`, "Scheduled reports". |
| `custom_roles` | In `ee/server/src/custom-roles`. Routes `/organizations/:orgId/custom-roles*`, `PUT /organizations/:orgId/members/:userId/custom-role` and `PUT /projects/:projectId/members/:userId/custom-role`. A custom role is a built-in base role (viewer, member or admin) minus capabilities, so it never grants more than its base. The core checks capabilities in its guard (`@Capability()` next to `@MinRole()`, 403 `capability_required`) and reads roles through the `CUSTOM_ROLES` token. Without the module: creating, editing and assigning are refused (402); reading, taking a role away and deleting it with a built-in replacement stay open, and assigned roles keep restricting. Without `ee/` (or with `SHEEPTRACK_EE=off`) a member who has a custom role acts as a viewer without any capability until an admin gives them a built-in role. The `custom_roles` table and the `custom_role_id` columns stay in the core schema. Other modules (SCIM) call `CustomRolesService.assign()`. Details: `docs/ops.md`, "Custom roles". |
| `custom_domain` | In `ee/server/src/custom-domain`. Routes `/projects/:projectId/custom-domains*` (adding and checking behind the guard; reading and removal stay open) and `/operator/custom-domains*`. DNS check (CNAME + TXT), Dokploy API or manual registration, HTTPS probe. The core holds the `custom_domains` table (RLS), the `custom_domain_index()` function and the `CUSTOM_HOSTS` token: its middleware serves only ingestion and the SDK on a customer host, and ingestion refuses another project's key there, then answers 402 once the 30-day grace period after losing the module is over. See `docs/ops.md`, "Custom tracking domains". |
| `scim` | In `ee/server/src/scim` (Enterprise). SCIM 2.0 (RFC 7643/7644) under `/scim/v2/:orgId` (`Users`, `Groups`, discovery), authenticated by an organization bearer token (`stscim_…`, stored hashed) through its own guard, not the session cookie or CSRF; rate limited per organization. Admin routes `/organizations/:orgId/scim*` (tokens, default role, group roles; owners change, admins read). Seats go through `EntitlementsService.withSeat`; the last owner is never removed or demoted. Group roles go through the `SCIM_ROLE_MAPPER` token (`scim-roles.ts`), the extension point for `custom_roles`. Without the module: SCIM answers 402 in the SCIM format, members stay, tokens can still be revoked. Tables (`scim_tokens`, `scim_configs`, `scim_users`, `scim_groups`, `scim_group_members`) are in the core schema with RLS. See `docs/ops.md`, "SCIM provisioning". |

## Who decides whether a module is available

`ModuleGate` (`apps/server/src/modules/gate.ts`): a valid license key that lists the module grants it to the whole instance; otherwise, on the hosted offer (`multi` mode with Stripe), the organization's subscription decides (the core reads it through `EntitlementsService`; `ee/` has nothing to wire up); otherwise it is denied. A module that is not available answers 402 `{ error: "module_required", module }`. Details: `docs/ops.md`, "Modules". In `ee/`'s e2e tests, `grantModules(h)` (`@sheeptrack/server/e2e/harness.js`) simulates a subscriber.

## Licenses (keys)

A self-hosted instance enables its modules with `SHEEPTRACK_LICENSE_KEY`. Format, verification and grace period: `apps/server/src/modules/license.ts` and `docs/install.md`.

Issuing a key (the private signing key is kept by the publisher, outside the repository):

```bash
node ee/tools/issue-license.mjs --key ~/.config/sheeptrack/license-signing-key.pem \
  --licensee "Acme SAS" --instance analytics.acme.com --modules sso,ai_replay --days 365
```

`--test` signs with a throwaway pair and prints its public key (trials only). `--gen-key <file>` creates a new signing pair. Tests: `pnpm --filter @sheeptrack/ee-tools test`.

Replacing the signing key: `--gen-key`, then paste the public key into `LICENSE_PUBLIC_KEY` (`apps/server/src/modules/license.ts`). Keys already issued then stop being valid.

## Distribution

The official Docker image includes `ee/`. Without a license key or a hosted subscription its modules stay locked. `SHEEPTRACK_EE=off`, or an image built without `ee/`, gives a core-only instance. What users of the image may and may not do with this code: `LICENSING.md`, "The official Docker image".
