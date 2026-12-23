# API and MCP

Two ways to drive a SheepTrack project without going through the dashboard: the `/api/v1` REST API and the `/mcp` MCP server. Both authenticate with a project private key (`sk_…`) and share the same scopes, the same isolation between organizations and the same audit log.

This page is about reading and managing data. Sending events from an SDK or your own client uses the public ingestion API (`/i/v1`, write-only public key): see [ingestion-protocol.md](ingestion-protocol.md).

User guide: "Use the API" and "Connect an AI assistant (MCP)" in `/help`.

## Authentication

```bash
curl -H "Authorization: Bearer sk_…" https://your-instance/api/v1/projects
```

- A key is created in Settings > Keys (admin role); the secret is shown only once, and only its sha256 fingerprint is stored.
- It is bound to one project. An ID from another project or another organization returns 404, never 403.
- It never reaches the admin routes (`MinRole('admin')` or higher), nor those that require a session (`NoTenant`).
- Revocation and renewal take effect immediately.

## Scopes

| Scope | Grants |
|---|---|
| `read` | read access to all areas |
| `write` | write access to all areas (without read) |
| `<area>:read`, `<area>:write` | a single area |
| `sourcemaps` | `POST /api/v1/sourcemaps` |
| `sharing:read`, `sharing:write` | share links (list, create, revoke) |
| `project:read` | the project's settings and install snippet (read only: changing the project needs an admin, never a key) |
| `export` | `GET …/cohorts/{id}/members.csv` only, alone or next to other scopes. It does not open the JSON members route or `/mcp` |

Areas: `analytics` (events, analyses, heatmaps, real time), `flags`, `experiments`, `errors`, `sessions` (replays, comments), `cohorts`, `dashboards` (with annotations), `sharing` (share links), `project` (read only).

- `write` does not imply `read`, and `<area>:write` does not imply `<area>:read`.
- A route with no area (the source map releases list, `POST /sourcemaps`) accepts only `read`, `write` or its own scope.
- A key that can write anywhere acts as a `member`; a read-only key acts as a `viewer`. Production flags stay reserved for admins.
- A route's area comes from `@Resource('…')` on its controller (`apps/server/src/auth/decorators.ts`); the scope table is in `apps/server/src/auth/scopes.ts`. A route without `@Resource` is not open to per-area scopes.
- A missing scope returns 403: `API key lacks scope "flags:write" (or "write")`.
- A key acts for the member who created it. If that member has a custom role (module `custom_roles`, see `docs/ops.md`, "Custom roles"), the key is limited the same way, at every request: a refused capability returns 403 `capability_required`, and a role based on viewer makes the key read-only.

## Funnel period

`POST /analytics/funnel` (and `funnel/dropped`, `correlation`) read the first step inside the selected period only. The later steps of a conversion may happen after the end of the period, as long as they fall inside the conversion window (`windowSeconds`, 14 days by default), like retention. They are never read past now. So a user who starts on the last day of a closed period still converts if they finish within the window. With `compare`, both periods get the same time to convert: if the current period ended two days ago, conversions of the previous period are read up to two days after its own end (never more than the window), so a recent period does not look like a drop only because its users have had less time. Scheduled e-mail reports compare funnels the same way. In loose order, users need a first-step event inside the period, and a breakdown takes the property of that event.

### Optional steps in strict order

An optional step never changes who reaches the required steps: they are matched as if the optional steps were not there. An optional step counts as done (`count`) only when the user did it in order: after the previous step they went through and before the next required step, inside the conversion window. The next required step is the user's first event of it after the previous required step, the same event that counts for that step. A user who never reaches the next required step has done the optional step when it happened after the previous one, inside the window. An optional event done after the next required step is ignored, and the user still goes on (with `a`, `c`, `b` and with `a`, `c`, `b`, `c` the user reaches `c` and skips `b`). Several optional steps in a row are matched in their order, earliest event first. `reached` of an optional step is the number of users who reached the step before it. In loose order an optional step counts when the user did it at all, at any time, once they reached the step before it.

### Revenue

`PATCH /projects/{id}` takes `revenue: { event, amountProperty, currency }`, or `currencyProperty` in place of `currency` when each purchase carries its own code; `null` turns it off. The setting is replaced as a whole and needs the `manage_project` capability. Two routes with the same capability help to fill it in: `GET /analytics/revenue/suggestions` lists the events of the last 30 days whose name looks like a purchase and, with `?event=`, the numeric properties and the currencies seen in it; `POST /analytics/revenue/preview` answers with what a setting would give over the last 30 days.

Once it is set:

- each group of `POST /analytics/funnel` has `revenue: { buyers, purchases, amounts }`: the purchases of the people who reach the last step, from their first step to the end of the conversion window;
- each row of `POST /analytics/attribution` has `revenue.first` and `revenue.last`;
- `POST /analytics/revenue` gives buyers and revenue in total, per source and per campaign. A purchase counts for the last visit that came from somewhere, up to 30 days before it;
- an experiment accepts `goal: { kind: 'revenue' }` (with `currency` when it comes from a property). `GET .../results` then has `analysis: null` and `revenue`: revenue per exposed person, compared with Welch's t-test. People who bought nothing count as zero. There is no verdict under 30 buyers in a variant. The experiment keeps the setting it was created with.

`amounts` has one entry per currency; amounts in different currencies are never added together, and `currency: null` holds those whose currency could not be read. An amount is a JSON number or a string that is only a number (`"19.90"`); anything else is left out. Negative amounts are refunds: they are deducted, and do not make a buyer. Dashboard widgets, share links and scheduled reports do not carry revenue. Over MCP, amounts of fewer than 5 buyers or in several currencies are null.

### Problems met before a funnel drop

`POST /analytics/funnel/dropped/errors` takes the body of `funnel/dropped` without `limit` and `offset`: the funnel, `step`, and `breakdownValue` when there is a breakdown. It answers with counts of people, never with who they are, so it needs no `view_personal_data`: `total` (people who dropped at the step), `examined` (the 2,000 latest at most), `withoutSession`, `affected` (at least one problem), then `errors`, `failedRequests` and `rageClicks`. A person counts when the problem is in the session of their last funnel event, at most a day before or after it. `topErrors` and `topRequests` hold the three most frequent. A failed request has a status of 0 (no answer) or 400 and above; `host` is null for the site's own hosts. Errors marked as ignored are left out. `topRequests` is empty for a role without `view_personal_data`, since an address may contain a name, and such a role is refused breakdowns and property filters as in `POST /analytics/funnel`.

### Size limits of an analysis

`filters.lastDays: n` covers today and the `n - 1` days before, from midnight in the project's time zone up to now; `lastDays: 1` is the last 24 hours. `compare: true` answers with the same days shifted back, up to the same time of day while the period is still running. A period is at most 400 days.

Options that set the size of a query or of its answer are bounded, and a value out of range is a 400 with the reason: `offset` of `funnel/dropped` is 0 to 100 000, `minUsers` of `correlation` is 1 to 1 000 000, and one period of a trend returns at most 500 000 values (buckets × series × breakdown values, a formula counting as one more series; hourly over 400 days with 5 series and 10 breakdown values fits, 50 breakdown values do not).

### Filtering by cohort

Analyses take `filters.cohortIds` and `filters.excludeCohortIds` in their body. `GET /projects/{id}/sessions` and `GET /projects/{id}/events` take the same two names in the query string, as ids separated by commas (`?cohortIds=<id>,<id>&excludeCohortIds=<id>`). Each takes 20 ids at most. With several ids in `cohortIds`, being in one of them is enough. A person is recognised under every id they were seen with, before and after they signed in. The members are those of the last computation of the cohort. An id that is not a cohort of the project matches nobody: `cohortIds` then returns an empty list and `excludeCohortIds` leaves nothing out.

A role without `view_personal_data` is refused (403 `capability_required`) a cohort made from a list of people or from what is known about them, because filtering by it would tell who is in it. Cohorts built only on events are allowed. Public share links ignore both parameters. Heatmaps and errors cannot be filtered by cohort.

## Rate limit

Token bucket per key (in memory, single process): `API_RATE_PER_SECOND` (10) and `API_RATE_BURST` (50). Dashboard sessions (cookie) are not limited here.

Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds until the bucket is full again). Beyond the limit: 429, `Retry-After` in seconds, same error body as the others. A call rejected for a missing scope still consumes a token.

`/mcp` is outside this bucket: it has its own limit (5 JSON-RPC messages per second, burst of 20, per key): each message costs one token, so a batch of 10 tool calls costs 10, and a batch of more than 20 messages is refused with 400. `POST /api/v1/sourcemaps` has a separate, wider bucket (`API_UPLOAD_RATE_PER_SECOND` 50, `API_UPLOAD_RATE_BURST` 500, `@RateTier('uploads')`), because a CI job sends hundreds of files at once with the CLI, which does not retry on 429. The maximum size (50 MB per file) and the audit remain. Since each file is held in memory before processing, a cap on simultaneous uploads per instance (`SOURCEMAP_UPLOAD_CONCURRENCY`, 8 by default, so at most 400 MB of buffers), of which at most 4 per key (`SOURCEMAP_UPLOAD_PER_KEY`, so one tenant cannot take the whole pool), makes them wait their turn. Reading an upload's body is cut off after `SOURCEMAP_UPLOAD_TIMEOUT_MS` (120 s), which frees its slot (a client sending the body byte by byte does not hold it). Once the file is received, the S3 write and the database calls run to completion and the slot stays taken until then, with no timeout of their own. Beyond 256 waiting on the instance, or 32 waiting for a single key, the answer is 429 with `Retry-After`. An upload whose client left while waiting is dropped without being read. A tenant can still occupy 4 of the 8 slots during the timeout: the per-key limit reduces the risk, it does not eliminate it. There is no per-release byte quota yet.

## Pagination

Lists that can grow are read with a cursor: `limit` and `cursor`; the response contains `nextCursor` (`null` on the last page).

| Route | List | `limit` (default, max) |
|---|---|---|
| `GET /projects/{id}/events` | `events` | 50, 200 |
| `GET /projects/{id}/sessions` | `items` | 50, 100 |
| `GET /projects/{id}/issues` | `items` | 50, 200 (`sort=people` counts the people affected over `from`/`to`) |

An invalid cursor or an out-of-range `limit` returns 400. Session cursors are tied to the requested sort order. The flag list keeps its array body (for compatibility): it returns at most 500 flags per page (`limit` from 1 to 500), and when more remain, the next page's cursor is in the `X-Next-Cursor` header (absent on the last page; pass it back as `cursor`). The annotation list (1000 notes per page, oldest first) and the organization audit log (newest first, `limit` up to 1000) work the same way: array body, `X-Next-Cursor` header, `cursor` parameter; entries that share a timestamp stay in a fixed order across pages. `from`, `to`, `dateFrom`, `dateTo` and the other date filters answer 400 for a day that does not exist (2026-02-31). An id in the path that is not a UUID answers 404. A query that runs past the database time limit answers 503 (narrow the period or the filters). Cohort, experiment and dashboard lists are returned in full; a cohort's members are read with `limit` and `offset`. The dashboard consumes the same shapes, which do not change.

## Experiment sample size

`POST /projects/{id}/experiments/estimate` with `{ flagId, goal, mde?, alpha?, baseline? }` answers, before anything is created: the rate of the goal among the people seen in the flag's environment over the last 30 days (`measured`, `people`, `days`), the sample needed in each variant (`perVariant`) and how many days that takes at this traffic (`daysNeeded`). `baseline` (0 to 1) replaces the measured rate, for a goal with no history. When a number cannot be given, `problem` says why: `no_history`, `no_traffic`, `too_high`, `no_split` or `zero_rollout`. `targeted: true` means the flag's rules keep some people out, so the days are a lower bound. It writes nothing, but like every `POST` an API key needs `experiments:write` (or `write`).

## Concurrent flag changes

`PATCH /projects/{id}/flags/{flagId}` takes an optional `expectedVersion`: the `version` of the flag your change is based on. When the flag has changed since, the answer is 409 and nothing is written; read the flag again and redo the change. Without it, the last write wins.

## Member lists and dashboards

- `POST …/cohorts` and `PUT …/cohorts/{id}/members` accept a body of up to 12 MB (at most 100,000 ids, or 10 million characters of CSV). Every other JSON route accepts 1 MB. Beyond the limit: 413.
- `PATCH …/dashboards/{id}` with `widgets` replaces the whole list. Send the `updatedAt` you read with it, and a list made from an older version is refused with 409 `dashboard_changed` instead of removing what was added since. Without `updatedAt` the change always applies.
- `chart` (`line`, `area` or `bar`) in the parameters of a trends widget is how the dashboard draws it (a line by default); it does not change the result.

## Session replay status

`GET /projects/{id}/sessions/{sessionId}` (and the public share link routes) return `replay: { status, reason, possible }`, which says whether the session has a replay and, when it has none or an incomplete one, why:

| `status` | Meaning |
|---|---|
| `available` | Chunks cover the session. |
| `partial` | Chunks exist, with a hole in the sequence, a start or an end missing compared with the visitor's page views and clicks (30 s tolerance), or a chunk refused by the server. |
| `not_recorded` | No chunk, and a known reason. |
| `expired` | Removed by the replay retention. |
| `unknown` | No chunk and no recorded reason: a session from before this was recorded, or an older SDK. |

`reason` is the known cause or `null`: `disabled`, `no_consent`, `no_banner`, `out_of_region` (a banner is published, for another region), `not_sampled`, `trigger_not_met`, `paused`, `script_blocked`, `wifi_only` (reported by the SDK), `quota`, `too_large`, `storage_missing` (recorded by the server) or `expired`. When `status` is `unknown`, `possible` lists the causes the project's current settings make likely, most likely first (replay off, no consent banner, quota full in the session's month, triggers, sample rate below 100%, refused consent, blocked script); it is empty otherwise. These come from the current settings and plan, not those of the day of the session.

## Live sessions

`live` on a session (list and detail) is `true` while its recording keeps arriving: a chunk in the last 2 minutes, or in the last 20 seconds once a chunk was refused for good (quota, consent withdrawn, replay switched off). It is always `false` when `settings.replay.live` is `false` in the project. `GET /projects/{id}/sessions?live=true` lists only those.

`GET /projects/{id}/sessions/{sessionId}/live` (module `live_replay`, commercial edition; 402 `module_required` without it) returns what the session received since the last call: `{ enabled, live, asOf, silentMs, session, chunks, events, overflow }`. Pass the `asOf` you got as `since` in the next call; the dashboard calls it every 2 seconds. Answers overlap by 15 seconds, so drop what you already have (events by `id`, chunks by `seq`). `overflow: true` means more than 1,000 events: load the session again. `enabled: false` means the project switched the live view off: stop calling. Same access rules as the session itself (area `sessions`, `view_replays`). There is no live view through a share link.

## Errors

```json
{ "statusCode": 403, "message": "API key lacks scope \"flags:write\" (or \"write\")", "error": "Forbidden" }
```

400 invalid body or parameter (`message` can be a list), 401 missing or revoked key, 403 insufficient scope or role, 404 unknown or belonging to another project, 429 rate limit.

A refusal by a custom role has a stable body, so a client can tell it from a missing scope:

```json
{ "statusCode": 403, "error": "capability_required", "capability": "view_replays", "message": "This API key acts for a member whose role \"Support\" does not allow you to view session replays" }
```

Which capability each route needs is listed in `apps/server/openapi/capabilities.txt` (`ee/server/openapi/capabilities.txt` for the commercial edition; `[none]` means any member the role lets in). Some refusals come from the request rather than the route: without `view_personal_data`, a breakdown or a property filter in an analysis answers the same 403 with a `reason` (`breakdown`, `property_filter`, `person_rule`, `distinct_id`), and a correlation leaves out its property items (`propertiesWithheld: true`).

## Alerts (paid module)

Not part of the OpenAPI document (a paid module, driven from the dashboard). Same authentication as the rest of the project API; a key needs the `write`
scope to change anything and holds the role `member`. 402 `module_required` without the `alerts` module, except for reading and deleting.

| Route | |
|---|---|
| `GET /projects/:projectId/alerts` | the alerts of the project (addresses are never returned, only their host) |
| `POST /projects/:projectId/alerts` | create. Body: `name`, `metric` (`event_count`, `pageviews`, `js_errors`, `unique_visitors`, `funnel_conversion`), `eventName` (event_count), `urlContains` (pageviews), `environment` (`prod`, `dev`, empty = both), `funnel` (`{ steps, windowSeconds?, order? }`), `condition` (`above`, `below`, `drop_pct`, `rise_pct`), `threshold`, `window` (`hour`, `day`), `emailUserIds`, `slackUrl`, `webhookUrl`, `enabled`. With a webhook, the answer carries `webhookSecret`, shown this once |
| `PATCH /projects/:projectId/alerts/:id` | change; what is left out is kept; `slackUrl` / `webhookUrl` empty remove the channel |
| `DELETE /projects/:projectId/alerts/:id` | 204 |
| `POST .../alerts/preview` | the value a definition has now: `{ value, previous, changePct, wouldFire }` |
| `POST .../alerts/test` | `{ channel, alertId?, emailUserIds?, slackUrl?, webhookUrl?, name? }` sends one test notice: `{ ok: true }` or `{ ok: false, code }` |
| `POST .../alerts/:id/webhook-secret` | a new signing secret (shown once) |
| `GET .../alerts/recipients` | the members an e-mail can go to |

Webhook request: `POST` with a JSON body `{ type: "alert.fired" | "alert.resolved" | "alert.test", createdAt, project: { id, name }, alert: { id, name, metric, ... }, value, previous, changePct, url }`
and the headers `X-SheepTrack-Event`, `X-SheepTrack-Delivery` (unique id) and `X-SheepTrack-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256, with the
rule's secret, of `<t>.<raw body>`. Recompute it on the raw bytes, compare in constant time and refuse a `t` older than a few minutes. Answer with any 2xx; the
body of your answer is ignored. `PUT /me/language` (`{ language: "fr" | "en" }`) sets the language of the e-mails a person receives.

## OpenAPI specification

- `GET /api/v1/openapi.json` (and `/api/docs-json`): public, no key needed.
- `/api/docs`: Swagger UI.

It is built at startup (`apps/server/src/openapi/public-spec.ts`) from the Nest routes and keeps only those a key can reach: no `@Public`, no `@NoTenant`, no `MinRole('admin')`, only under `/api/v1/projects` and `/api/v1/sourcemaps`. Each operation has:

- a stable `operationId` (`flagsList` for `FlagsController.list`);
- a summary (`@ApiOperation`, otherwise `apps/server/src/openapi/summaries.ts`);
- `x-required-scopes`: the list of accepted scopes, any one is enough;
- the common 400, 401, 403, 404 and 429 responses (`ApiError` schema) and the `RateLimit-*` headers.

Request bodies come from the DTOs (`@ApiProperty`). Response bodies are described in `apps/server/src/openapi/responses.ts`, by `operationId`: named schemas (`Flag`, `Session`, `TrendsResult`…) under `components.schemas`, attached to the success code of each operation. The build is a plain `tsc` (no Nest CLI Swagger plugin), and most handlers return database rows or plain objects, so the shapes are written there by hand; the e2e test below keeps them true. An operation whose controller declares its own body (the AI summary, from `ee/`) keeps it. Free-form JSON that the server stores as sent (flag conditions, widget parameters, event properties) is an open object. Dates are ISO 8601 strings and large counters are numbers. The schemas never forbid extra fields: new response fields are not a breaking change, so clients ignore the ones they do not know.

### Safeguards

`apps/server/src/e2e/openapi.e2e.ts` fails if an operation has no summary, if an ID is not unique or not camelCase, if an admin route appears, if an advertised scope does not exist, if a listed GET is rejected by the guard for a `read` key, or if the list differs from `apps/server/openapi/operations.txt`. `apps/server/src/e2e/openapi-responses.e2e.ts` fails if a success answer has no body schema (the AI summary ones included). It seeds a project, calls the operations with a key and checks each real answer against its documented schema (types, required fields and undeclared fields), and that the documented status code is the real one.

That file is a snapshot of the contract: renaming a controller method changes its `operationId`, which breaks generated clients. After an intentional change, review the diff and rewrite it:

```bash
UPDATE_OPENAPI=1 pnpm --filter @sheeptrack/server test:e2e
```

### TypeScript types

```bash
npx openapi-typescript https://your-instance/api/v1/openapi.json -o sheeptrack.d.ts
```

The types of each operation's answer are under `operations["flagsList"]["responses"][200]["content"]["application/json"]`. This command only produces type declarations, not a client: make calls with `fetch` or a runtime client of your choice (for example `openapi-fetch`, which reads these types). No SheepTrack client is published.

## Compatibility

`/api/v1` only changes in compatible ways:

- allowed: new routes, new optional input fields, new output fields, new enum values documented as open, new scopes;
- forbidden in `/api/v1`: removing or renaming a route, a field or a scope, making a field required, changing a field's type or meaning, tightening validation.

A breaking change ships as `/api/v2`. The old route announces its end with `Deprecation: @<Unix timestamp>` (RFC 9745, the date from which it is deprecated) and `Sunset: <HTTP date>` at least six months ahead, and the operation is marked `deprecated: true` in the specification. Routes outside the specification (the dashboard's) are not guaranteed.

Clients must ignore unknown fields.

## MCP server

`POST /mcp`, stateless Streamable HTTP (one `McpServer` per request), private key in `Authorization: Bearer`. Off by default; an admin turns it on in Settings > AI agents (MCP).

What a key sees depends on three things: the project's ticked tool list, the "Allow writes" switch, and its scopes.

| Tool | Area | Write | Default |
|---|---|---|---|
| `get_project_overview`, `list_events`, `query_trends`, `query_funnel`, `query_retention`, `query_paths`, `install_check` | analytics | no | yes |
| `list_errors` | errors | no | yes |
| `list_flags` | flags | no | yes |
| `get_experiment_results` | experiments | no | yes |
| `list_cohorts` | cohorts | no | yes (new projects) |
| `list_dashboards`, `list_annotations` | dashboards | no | yes (new projects) |
| `get_dashboard_results` | dashboards | no | yes |
| `list_heatmap_pages`, `get_heatmap` | analytics | no | yes |
| `toggle_flag`, `set_flag_rollout` | flags | yes | no |
| `set_issue_status` | errors | yes | no |
| `create_annotation`, `create_dashboard`, `add_dashboard_widget` | dashboards | yes | no |
| `create_cohort` | cohorts | yes | no |
| `create_flag` | flags | yes | no |
| `summarize_session` | sessions | no (but counted) | no, opt-in |

`summarize_session` (module `ai_replay`, commercial edition) returns the AI summary of a session: the stored one, or a new one written from the anonymized timeline when there is none or `regenerate` is true. A new one counts against the organization's monthly allowance, so the tool is never in the default list even though it writes nothing the key could not read: an admin ticks it. It needs the `read` or `sessions:read` scope; without the instance's `ANTHROPIC_API_KEY` it answers `not_configured`. Without the edition it is not offered.

`toggle_flag` takes `active` (`true` or `false`): the call sets the desired state instead of flipping it, so an agent that retries after a timeout does not undo its own action. (The REST route `POST /flags/{id}/toggle` keeps its behavior: without `active`, it flips.)

The creation tools are narrower than the REST API. `create_dashboard` and `add_dashboard_widget` save trends (total and unique only), funnel and retention widgets, without property filters, cohort filters or breakdowns: `get_dashboard_results` runs saved widgets, and a widget written by an agent must not count what the query tools refuse. A funnel is saved as a `funnel` widget. `create_cohort` takes event rules only (no person traits, property filters or member lists). `create_flag` always creates a `dev` flag, without targeting rules or payloads. Dashboards, widgets and cohorts created this way are recorded in the audit log under the key (`dashboard.create`, `dashboard.widget.add`, `cohort.create`, `flag.create`). Dashboard and cohort creation is not idempotent: an agent that retries after a timeout should list first.

Lists that can be cut off return `{ items, truncated }` instead of a bare array, so the agent knows something is missing: `list_errors` (25 by default, 100 at most) and `list_flags` (500 per page) add `nextCursor`, to pass back as `cursor`; `list_annotations` (1000 notes at most) sets `truncated` to `true` as soon as the response is full, and you read it again with `dateFrom` set to the `ts` of the last note.

`get_dashboard_results` runs the widgets of one dashboard and returns their results, shaped like the analysis tools: page paths keep only route words, a widget that splits by a property is answered only for `country`, `browser`, `os` and `platform` (only known values: browser and OS names, ISO country codes and the platform list; any other value shows as `(other)` and is counted in `replacedGroups`), and the `correlation` and `attribution` widgets come back as `{ withheld: true, reason }`. `get_heatmap` takes a page pattern made of route words, `:param` or `*` (same rule as `query_paths`) and returns click and scroll counts only; `list_heatmap_pages` masks the paths. These three are in the default list; untick them in Settings > AI agents (MCP) to keep an agent from running these analyses.

A read tool is offered if the key has `read` or `<area>:read`, and a write tool if the project's switch is on and the key has `write` or `<area>:write`. When the key's creator has a custom role, write tools also need that role to keep the area's capability (`manage_flags`, `manage_experiments`, `manage_cohorts`, `edit_dashboards`, `manage_issues`) and a base of member or admin; read tools return aggregates only and stay offered. The `/mcp` entry point accepts a key that has a read or write scope on any area (`flags:write` alone is enough: it gets that area's write tools if the project allows them); `export` or `sourcemaps` alone are rejected.

The cohort, dashboard and note tools joined the default for projects created after the `20261123000000_mcp_more_tools` migration, and the three result tools after `20261209110800_mcp_results_tools_default`. That second migration also adds the missing tools to every project whose list is still exactly one of the earlier defaults (10 or 13 tools, in any order). **A list an admin customised is kept as it is**: tick the new tools there. The MCP server itself stays off until an admin turns it on.

**Resources**: `sheeptrack://guide` (what the data contains, what is never returned, the key's tools) and `sheeptrack://events` (event names from the last 7 days: same data as `list_events`, so offered only if that tool is ticked and the key has `analytics:read` or `read`).

**Prompts**: `weekly_digest`, `investigate_errors`, `review_funnel`, offered only if the tools they use are allowed.

### Personal data rule

Nothing SheepTrack measures leaves through MCP at the level of an individual person: only aggregates and configuration. Free text that the team entered itself (cohort, dashboard and flag names, widget titles, annotations) is returned as written, after removing identifier-like patterns (emails, UUIDs, tokens, IPs, long numbers). Other identifiers (`CUST-48217`, `user_123456`) and people's names are not detected: do not put them in these texts.

Page paths (`get_project_overview`: `pages` and `entryPages`; `query_paths`: entries, exits, transitions, nodes and links) are masked before they leave: only common route words are kept (`/pricing`, `/products/:param`); every other segment, the first one included, becomes `:param` (`/u/jane-doe` gives `/:param/:param`), with no query parameters. Same rule as the anonymized session timeline (`cleanUrl` in `core/timeline.ts`, applied by `mcp/mask.ts`). Rows that become identical are summed (the visitors of a merged row may count someone who saw several of their pages twice, without exceeding the project total). Mobile screen names are kept, minus identifier-like patterns. The REST API always returns paths as measured.

Event names (`list_events`, `sheeptrack://events`) are returned as the application sent them, with no filter: they serve as keys in the other tools, and a filtered name would no longer match anything. An event name must therefore not contain a person's name or an identifier (this is also the SDK's rule: `event.name` describes an action, values go in the properties).


- cohorts: name, type, size (neither rules, which contain property values, nor members);
- dashboards: title and type of each widget, never the parameters (filters on property values);
- annotations: free text, passed through the identifier-pattern filter of `core/timeline.ts`;
- no list of sessions or people, no replays, no flag targeting rules, no error occurrences.

Every new MCP output goes through a formatting function in `apps/server/src/mcp/tools.ts` (`*View`) and gets a test in `mcp.test.ts`. Writes go through the API services, are recorded in the audit log under the key's name (`api_key:<id>`) and follow the same role rules.

### No stdio bridge

Claude Code and Cursor speak HTTP. Claude Desktop goes through `mcp-remote`. A `sheeptrack mcp` subcommand in the CLI would add nothing and would force a republish of `@sheeptrack/cli`: not done.
