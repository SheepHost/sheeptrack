# Operations

## Scheduled tasks (in the app, `pg_advisory_lock` lock)

| Time (server) | Task | Role |
|---|---|---|
| 02:30 | `retention` | partitions at +3 months, DROP of partitions beyond the maximum retention, per-project DELETE, purge of replay chunks (S3 then rows), purge of persons (with their identity links and cohort memberships), orphaned identity links, issues not seen within the event retention and replay AI summaries older than the replay retention (all per project, in batches), purge of `consent_logs`, purge of `audit_log` (`AUDIT_LOG_RETENTION_DAYS`, longer with the `audit_log_advanced` module; an organization whose module check fails is skipped until the next run), purge of `operator_audit_log` entries older than 365 days (through `purge_operator_audit_log`, which refuses a shorter duration), invitations 30 days after they expired, deletion of organizations whose grace period has elapsed, purge of contract acceptances 5 years after the deletion of their organization |

| every minute | `alerts` | module `alerts` (see Alerts): evaluates the alert rules whose turn has come, under the `alerts.tick` lock |
| 03:00 | `reconcile` | S3 blobs without a row / rows without a blob (objects younger than 24 h are ignored) |
| 03:45 | `metering` | compares `org_usage` with the stored data; a gap > 1 % = warning + metrics `sheeptrack_usage_drift_ratio_max`, `sheeptrack_usage_drift_organizations` |
| 04:15 | `backup` | `pg_dump` (custom format, compressed) to `s3://<backup bucket>/backups/` (`BACKUP_S3_BUCKET`, the live bucket if unset), 14 days of retention |

Every 5 minutes, multi mode only: `quota_alerts` (quota e-mails at 80 % and 100 %, see "Quota e-mails" under Billing).
Every minute, hosted offer only: `credits` (extra usage converted into credit points, balance e-mails; see "Credits" under Billing).

Several replicas: only one runs each task (PostgreSQL session lock).

## Database roles

- Owner (`DATABASE_MIGRATE_URL`): owns the tables and functions and runs the migrations. A superuser in the shipped compose files (needed to give `BYPASSRLS` to the backup role).
- `sheeptrack_app` (`DATABASE_URL`): reads and writes rows, subject to RLS. It cannot create, change or drop anything, truncate a table, read the event partitions or `_prisma_migrations` directly, create temporary objects, or edit `audit_log`, `feature_flag_history`, `consent_logs` and `operator_audit_log` (append-only; the first three can be purged). It runs only the functions it calls; the six functions that run as the owner (`ensure_event_partitions`, `drop_old_event_partitions`, `due_flag_schedules`, `due_report_schedules`, `operator_usage`, `custom_domain_index`) ignore the caller's temporary objects and refuse arguments the app never sends.
- `sheeptrack_backup` (`DATABASE_BACKUP_URL`, optional): bypasses RLS and reads every table of this database only (grants per table, no `pg_read_all_data`), writes nothing and runs no function.

`scripts/migrate.mjs` re-applies the role attributes, memberships and database privileges at every start; `src/e2e/db-grants.e2e.ts` checks all of the above. A new migration that adds a function must `GRANT EXECUTE ... TO sheeptrack_app` (functions start with no `EXECUTE` for anyone), and a `SECURITY DEFINER` one must set `search_path = public, pg_temp`.

## Added environment variables

`DATABASE_MIGRATE_URL` (startup migrations; also the backup connection when `DATABASE_BACKUP_URL` is not set), `DATABASE_BACKUP_URL` (read-only role `sheeptrack_backup` for the backup: the application role is subject to RLS and would see nothing; when set, `entrypoint.sh` starts the server without `DATABASE_MIGRATE_URL`), `METRICS_TOKEN`,
`OPERATOR_EMAILS` (comma-separated list, verified email required), `REQUIRE_EMAIL_VERIFICATION` (default `true` in multi mode;
do not set it to `false` in multi-tenant production), `SIGNUP_RATE_PER_HOUR` (default 5 per IP), `ORG_DELETION_GRACE_DAYS` (default 14),
`DEFAULT_PLAN`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (see Billing), `S3_EXPORT_ALLOW_PRIVATE_ENDPOINTS` (default `false`, see S3 export), `ALERTS_ALLOW_PRIVATE_TARGETS` (default `false`, see Alerts),
`EXPORT_CONCURRENCY` (default 2: data exports running at once; each holds a database connection for up to 10 minutes),
`CUSTOM_DOMAIN_CNAME_TARGET`, `DOKPLOY_URL`, `DOKPLOY_API_KEY`, `DOKPLOY_APPLICATION_ID`, `DOKPLOY_COMPOSE_ID`, `DOKPLOY_SERVICE_NAME`, `DOKPLOY_PORT` (see Custom tracking domains).

Backup health on `/metrics`: `sheeptrack_backup_last_success_timestamp_seconds` (0 until a backup succeeds since the process started) and `sheeptrack_backup_failures_total`. Alert when the first is older than about 26 hours or the second grows.
Object storage client: `S3_CONNECT_TIMEOUT_MS` (default 5000), `S3_REQUEST_TIMEOUT_MS` (default 30000, an idle-socket timeout: a transfer
that keeps moving is not cut) and `S3_MAX_SOCKETS` (default 64, per replica). Raise the pool if replay reads queue behind exports.
The image must contain the `pg_dump` client (same major version as PostgreSQL).

## Analytics concurrency and queue

`ANALYTICS_CONCURRENCY` (default 5) is the number of analytics queries a replica runs at once. The others wait in a bounded queue and the
slots are handed out in turn between organizations, so one organization with many dashboards cannot make the others wait behind all of its
queries. A query waits at most `ANALYTICS_QUEUE_WAIT_MS` (default 20000): after that the request gets a 503 with a message the dashboard
shows (with a Retry button). When `ANALYTICS_QUEUE_PER_ORG` queries of one organization are already waiting (default 64), the next gets a
429 with `Retry-After`; `ANALYTICS_QUEUE_MAX` (default 256) bounds the queue of the whole replica (503). When the client closes the
connection, its query leaves the queue or, if it already runs, is cancelled in PostgreSQL. Applies to the analysis endpoints and dashboard
widgets, not to the live feed (which has its own small limit).

## Heatmaps by device (migration `heatmap_device`)

The heatmap aggregates (`heatmap_aggregates`) have a `device` column (`desktop` or `mobile`): a phone and a computer do not render
a URL the same way, so their clicks do not share the same grid. An event is `mobile` if it comes from a native application
(`platform` = `android` or `ios`) or if its window width (`viewport_w`, or `doc_w` for an older SDK) is below 768 px.

- The migration adds the column (constant default value, no rewrite) then rebuilds the primary key: exclusive lock on
  `heatmap_aggregates` only, for the duration of the rebuild (aggregate table, at most 5,000 cells per page and per day). `events`, `sessions` and
  ingestion are not affected.
- Existing rows, which mix both device types, are filed under `desktop`. The 02:30 task recomputes the previous two days
  with the split; for older days (within the project's event retention), recompute day by day:
  `POST /api/v1/projects/:id/heatmaps/aggregate` with `{"day": "YYYY-MM-DD"}` (admin role; idempotent: the day is deleted then rebuilt
  in a single transaction). Do not recompute a day whose events have been purged (beyond retention): the recomputation deletes the day's rows then reinserts none, and the old heatmap for that day is lost. Those days keep their mixed `desktop` rows.
- `GET .../heatmaps/clicks|scroll|snapshot` accept `device=desktop|mobile`. Without this parameter, devices are added together (previous
  behavior); the `clicks` response also gives `devices` (clicks per device).

## AI session summaries (module `ai_replay`)

On the session page, the *AI summary* tab writes a short account of the visit: what the visitor tried to do, whether it worked, the phases
(click one to jump there in the player), the friction points and the steps to reproduce. Included in Premium and Enterprise; self-hosted, it
comes with a licence that lists `ai_replay`. The code is in `ee/server/src/replay-ai`.

**Key.** One Anthropic API key for the whole instance, in the server environment: `ANTHROPIC_API_KEY` (from the Claude Console). There is no
per-organization key. Without it the module still loads; members see "AI summaries are not configured on this instance" and
*Administration > AI summaries* says the key is missing. Restart the server after setting or changing it. The key is never stored in the
database nor returned by the API. `ANTHROPIC_BASE_URL` is only for a gateway or proxy in front of the API; leave it unset otherwise.

**Model and cost.** `claude-haiku-5-5` through the Messages API (official `@anthropic-ai/sdk`, structured output, effort `low`). One summary is
one call with a few thousand tokens of text (the anonymized timeline is capped at 400 lines) and up to 8,000 output tokens: about a tenth of a
US cent for a typical session at $0.10 / $0.50 per million input / output tokens. Anthropic bills the instance key. The log line
`Summary of session ...: N in / M out tokens, $X` gives the real figures; each row of `replay_ai_summaries` also keeps the tokens and cost.

**Monthly cap.** The operator sets how many summaries each organization may generate per calendar month (UTC) in *Administration > AI
summaries* (`ai_replay_settings.summaries_per_month`, default 500, 0 turns summaries off; route `PATCH /api/v1/operator/ai-summaries`, written
to the operator journal). The count is the `ai_summaries` metric of `org_usage`. Every generation counts, a regeneration too; a failed call
does not (its slot is given back). At the cap, `POST .../ai-summary` answers **429** `ai_summary_limit` with `used`, `cap`, `resetsAt` and
`Retry-After`; reading a stored summary is never capped. Members see the month's use under the summary and in *Organization > Usage*.

**Failures.** The provider refusing the key gives **503** `ai_unavailable` with `reason: key_rejected` (the dashboard asks the member to tell
the operator); an overloaded or unreachable API (one retry, 45 s timeout) or an unreadable answer gives 503 with `unavailable` or
`invalid_output`. Nothing is stored and nothing is counted. Upstream 429s are reported as 503, never as the organization's cap.

**One run per session.** Concurrent requests for the same session and language share one call and one slot; a request in the other language
waits for it, then runs. This holds within one server process: with several replicas behind a load balancer, two replicas can each run
one for the same session (both are counted, the last one is kept).

**Personal data.** Only the anonymized timeline built by `apps/server/src/core/timeline.ts` is sent: page paths with ids replaced by `:param`,
no query string or fragment, element types instead of texts, "value masked" for inputs, error types without their message, custom events by
name without their properties, no distinct id, e-mail, IP or user agent. The text of the timeline is framed as data in the prompt (instructions
written in a visited page are not followed). A test (`ee/server/src/replay-ai/replay-ai.test.ts`) checks the raw request for e-mails, typed
values, ids in URLs and custom property values. Summaries are written in French or English, following the language of the member who asks;
the language is stored and a member reading in the other one is offered a regeneration. They are deleted with their session, purged with the
replay retention, and included in the organization and person exports.

**MCP.** The `summarize_session` tool is opt-in per project (*Settings > AI agents*), needs the `sessions` scope and the module. It returns the
stored summary, or generates one (counted like a click in the dashboard). Without the edition, the tool is not offered.

**Old data.** The `organizations.ai_api_key*` columns of the earlier version stay, unused. Summaries written by that version have no language
and are shown as they are.

## S3 export (module `s3_export`)

An organization admin can send the organization's events to a bucket of their own (*Organization > S3 export*). Code: `ee/server/src/s3-export/`; the
core only provides the table (`s3_export_configs`, RLS), the client for a tenant-supplied endpoint (`apps/server/src/core/external-s3.ts`) and the
erasure hook (`apps/server/src/modules/person-erasure.ts`). The GDPR export of the whole organization (`POST /organizations/:orgId/export`) is not part of
this module and stays free.

- **Files**: once a day (checked every 15 minutes), for each UTC day that ended at least 10 minutes ago and is not exported yet, one file
  `<prefix>events/dt=YYYY-MM-DD/events.ndjson.gz` (one JSON object per line: `project_id`, `id`, `ts`, `received_at`, `name`, `distinct_id`,
  `session_id`, `environment`, `props`). A day is made of the events *received* that day, so an event that arrives late lands in the file of its arrival
  day and is never lost. With *Also export session details*, `<prefix>sessions/dt=YYYY-MM-DD/sessions.ndjson.gz` holds the sessions that started that day
  as they were when the day was closed. An empty day still produces an (empty) file. Replay chunks are not exported.
- **Resuming**: the cursor (`cursor_date`) moves after each complete file, at most 31 days per run. After a failure, the next run restarts at the first
  missing day and rewrites that day's file under the same key. A paused export (switch off) resumes the same way. Changing the bucket, endpoint,
  region or folder starts a new history (cursor reset, optional backfill of up to 395 days, limited by the retention of the events).
- **Retention and erasure**: the files are built from the database at export time, so events already purged by retention, or of a person already
  erased, are not exported. Files already in the customer's bucket are theirs: when a person is erased, a note
  `<prefix>erasures/<time>-<id>.json` with the SHA-256 of the erased identifiers is written next to them (best effort, 15 s limit, never blocks the erasure) so
  that the customer can remove their copies.
- **Credentials**: access key and secret are stored encrypted (AES-256-GCM, `ENCRYPTION_KEY`), never returned by the API (only the last 4 characters of
  the key id). The stored keys only apply to the store they were saved for: changing the endpoint, region or bucket needs the key and secret to be sent
  again (400 `credentials_required`, also on the connection test). Reading and removing the settings stay possible when the module is lost; saving, testing and running need it (402 `module_required`).
- **Endpoint safety**: https only, host only (no path, query or credentials), every resolved address must be public (checked when saving and again at each
  run, and pinned at connection time), redirects are not followed. `S3_EXPORT_ALLOW_PRIVATE_ENDPOINTS=true` lifts the address rule and allows http, for a
  self-hosted instance whose administrators are trusted (an internal MinIO). Leave it `false` on a shared instance.
- **Rights the key needs**: `s3:PutObject` (and `s3:AbortMultipartUpload` for large days) on the prefix; `s3:DeleteObject` is optional (the connection test
  deletes its small `.sheeptrack-connection-test` object when it can).
- **Routes** (admin): `GET|PUT|DELETE /api/v1/organizations/:orgId/s3-export`, `POST .../test`, `POST .../run`. Audit actions `s3_export.configure` and
  `s3_export.remove`. The last failure is a short code (`unreachable`, `access_denied`, `invalid_credentials`, `no_such_bucket`, `endpoint_rejected`,
  `module_required`, `failed`), the raw error stays in the server log.

## Scheduled reports (module `scheduled_reports`)

A dashboard is e-mailed every week (day and hour) or every month (1st, hour) in a time zone chosen with the schedule. Code: `ee/server/src/scheduled-reports/`; the core only provides the tables (`report_schedules`, `report_recipients`, `report_deliveries`, `report_optouts`, `report_external_recipients`, `report_external_invites`, `report_external_deliveries`, all with RLS), the function `due_report_schedules`, the mailer (`send(to, subject, text, { html, headers })`) and the column `users.language` (shared with alerts). It needs `SMTP_URL`: without it the mailer only logs, and nothing reaches a recipient.

- **Who and what**: recipients are members of the organization, picked from a list, at most 50 per schedule, plus people outside the organization added by an administrator (below), 10 schedules per dashboard and 100 per organization. Each person gets the mail in the language saved on their account (`users.language`, set by `PUT /api/v1/me/language`, the same as for alerts; the dashboard sends its interface language when it differs from the saved one; English until a language is saved). The mail is plain HTML with no script: dashboard title, period, then for each widget a headline value, the change against the previous period and the top rows. A widget that fails shows as unavailable while the others go out. A schedule on an empty dashboard is not sent (`dashboard_empty`).
- **Rights of each recipient**: the widgets run with the recipient's own custom role (module `custom_roles`) on the dashboard's project, read when their mail goes out: the project assignment replaces the organization one, and a role the server cannot read gives the strict fallback. Without `view_personal_data`, a widget with a breakdown, a property filter or a cohort that names people is replaced by one line ("Not available for your role"), and a correlation leaves out its property values, exactly as in the dashboard. Recipients who share the same removed capabilities share one run of the widgets. A person removed from the organization during the run gets nothing (their delivery row is dropped; with nobody left the slot closes with `no_recipients`). The test mail uses the requester's role.
- **Sending**: a tick every 60 seconds, under an advisory lock (`withAdvisoryLock`), asks `due_report_schedules` (a `SECURITY DEFINER` function, because the job crosses organizations) for the schedules whose `next_run_at` has passed. For each one, the slot is claimed with a row in `report_deliveries` (unique per schedule, slot and recipient) before the mail is sent, so several replicas or a restart send each slot once. A failed send is retried up to 3 times, 5 minutes apart; then the recipient's delivery is closed as failed and the schedule shows `send_failed` until the next slot goes out. A slot more than 24 hours late is dropped (`missed`), because a Monday report that arrives on Wednesday is stale. Delivery is at least once: a crash between the SMTP acceptance and the record can send a mail twice.
- **Lost module**: an organization that loses `scheduled_reports` stops sending; the slot moves on and the schedule shows `module_required`. Schedules stay visible and can be paused or deleted; they resume when the module is back (no catch-up beyond the 24-hour limit). Creating, changing and testing answer 402.
- **Unsubscribe**: every mail has a link signed with an HMAC derived from `JWT_SECRET` (changing that secret invalidates links already sent), and the headers `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. `POST` unsubscribes at once (RFC 8058); `GET` shows a confirmation page and changes nothing, so a mail scanner that opens the link cannot unsubscribe anyone. The recipient stays on the schedule, shown as unsubscribed. The opt-out is kept per dashboard (`report_optouts`): saving the list again, removing and adding the person back, adding them to another schedule of the dashboard or recreating the schedule does not subscribe them. They subscribe again by ticking their own box when they create a schedule for that dashboard.
- **People outside the organization**: only an administrator can add, resend to or remove an outside address (a member gets 403 `admin_required`, even with an empty list); at most 10 per schedule and 50 per organization. An address must be one plain ASCII address (no display name, no comma, no line break; checked again on the server) and not an organization member. Each new address gets a confirmation mail in the inviter's language: plain text, who invites, the organization, the dashboard and the frequency, no data, and one link. The link holds a random 256-bit token; only its SHA-256 is stored, it expires after 7 days and is used once (a single conditional update, so two clicks at the same time confirm once). `GET /api/v1/report-confirm` shows a page and changes nothing (mail scanners); `POST` confirms. Limits: 30 confirmation mails per organization and day, 3 per address and week, a resend once an hour; the public pages allow 1 request per second and IP (burst 20). The report sent to an outside person runs with the narrowest view: a viewer role with every capability removed, so every widget that shows personal data is left out (with a line that says so); on top of that only trends, funnels, retention, lifecycle, stickiness and web analytics go out, web analytics without its lists of pages and sources (paths, correlations and attribution quote raw values that can hold an id or an e-mail); there is no link back to the dashboard, and a report with nothing left is not sent (`external_empty`). A schedule with only unconfirmed outside people sends nothing (`waiting_confirmation`). Their mails carry their own signed unsubscribe link and `List-Unsubscribe` headers; an unsubscribed person only comes back by being invited again and confirming. Adding and removing are in the audit log (`report_schedule.external_add`, `.external_resend`, `.external_remove`; `.external_confirm` and `.external_unsubscribe` as `system`). Deleting the schedule, the dashboard or the organization deletes these rows, and an administrator whose effective role in the project drops below admin, or who leaves, loses the outside recipients they added (`revokeAboveRole`, counted as `reportRecipients` in the audit entry). Schedules and their recipients are in the organization export.
- **Addresses**: only administrators see the e-mail addresses of other members (as in the organization's member list); a member sees them masked (`a***@example.com`) in the recipient list and the schedules, and their own in full. Masked addresses are display only: schedules are saved with member ids.
- **Editing**: a new time, or resuming a paused schedule, counts the next slot from now but never sooner than 6 days (weekly) or 27 days (monthly) after the last report that went out, so editing a schedule cannot be used to send the report again and again.
- **Test**: "Send me a test now" sends the report to the signed-in person only, with `[Test]` in the subject. Limit: 5 per 10 minutes and user, counted in memory on each replica.
- **Routes** (session only: an API key gets 403, because they list members' e-mail addresses; not in the public OpenAPI spec): `GET|POST /api/v1/projects/:projectId/dashboards/:id/report-schedules`, `GET .../candidates`, `POST .../test`, `PATCH|DELETE .../report-schedules/:scheduleId`, `POST .../report-schedules/:scheduleId/external-recipients/:recipientId/resend` and `DELETE .../external-recipients/:recipientId` (admin), and the public `GET|POST /api/v1/report-unsubscribe` and `GET|POST /api/v1/report-confirm`. All need at least the member role (viewers get 403).
- **Housekeeping**: deliveries older than 90 days are deleted as schedules run. Deleting a dashboard, a project or an organization removes its schedules; a member who leaves the organization stays on the list but is skipped at send time, and a deleted account is removed from it.
## Alerts (module `alerts`)

A member defines rules per project (*Alerts* in the sidebar, under "Steer") and is told by e-mail, Slack or a signed webhook when one goes too far. Code:
`ee/server/src/alerts/`; the core only provides the tables (`alert_rules`, RLS; `organizations.alerts_enabled`, `users.language`), `AnalyticsService` (the
analyses the dashboard uses) and `ssrf.ts`.

- **What is watched**: the count of an event, page views (all, or of URLs containing a text), JavaScript errors (`$error` events, the ones behind *Errors*),
  unique visitors, or the conversion rate of a funnel. Optionally one environment. Everything is read through the normal analyses (trends, web analytics,
  funnels), so the numbers are the dashboard's.
- **When it triggers**: above or below a value, or a drop or rise of at least X % compared with the window just before. Window: the last hour or the last 24
  hours (rolling, ending now). A previous value of 0 gives no percentage: the rule stays silent. A funnel is a copy of a funnel saved in a dashboard (deleting the
  widget does not change the alert); it is measured on the people who entered it one window ago, with the conversion window capped at the alert window, so
  that both windows compared had time to finish.
- **Schedule**: a timer in each replica (every minute) takes the `alerts.tick` advisory lock, so only one replica works; each rule is looked at every 5 minutes
  (hour window) or 15 minutes (day window); four rules at a time. An organization that has no enabled rule is not read (flag `organizations.alerts_enabled`); one
  that lost the module is skipped: its rules stay readable and deletable but nothing is evaluated or sent. A value that could not be read (analytics busy, timeout)
  changes nothing and shows as "the last check could not read the value".
- **Fire once**: `unknown | ok` to `firing` sends the alert, `firing` to `ok` sends "back to normal", nothing in between. The state moves with a conditional update
  (same revision, same state), so two evaluations at once send one notice. Editing the definition, or turning the rule off and on, starts it over.
- **Channels**: e-mail to chosen members (their address is read when sending, so someone who left receives nothing; the mail is in the recipient's language,
  `users.language`, set by the dashboard, English when unknown); Slack incoming webhook URL; generic webhook (JSON POST, `X-SheepTrack-Event`,
  `X-SheepTrack-Delivery` and `X-SheepTrack-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, per-rule secret `whsec_...` shown once, replaceable). Slack and
  webhook URLs and the secret are stored encrypted (`ENCRYPTION_KEY`) and never returned (only the host). A failing channel never blocks the others; each shows its
  last send and last error (short code: `http_500`, `timeout`, `blocked_address`, `smtp_error`, ...), never what the remote side answered. A notice that failed is
  tried again at the next evaluations, 3 attempts in all, to the channels (and people) that failed only.
- **Outbound safety**: URLs go through the SSRF guard (`safeFetch`: https only, every resolved address public and pinned at connection time, no redirects, 10 s, no
  credentials in the URL), when saving, testing and each send. `ALERTS_ALLOW_PRIVATE_TARGETS=true` also accepts http and private addresses, for a self-hosted
  instance whose users are trusted (Mattermost, a receiver on the internal network); keep it `false` on a shared instance. Without `SMTP_URL`, the e-mail channel
  reports `smtp_not_configured`.
- **Limits**: 50 alerts per project, 20 recipients per alert, 20 tests per minute per organization.
- **Routes** (member): see `docs/api.md`, "Alerts". Audit actions `alert.create`, `alert.update`, `alert.delete`, `alert.webhook_secret_rotate`.

## Custom tracking domains (module `custom_domain`)

A project can send its data to a subdomain of the customer's site (`stats.client.com`) instead of the instance address, so ad blockers and tracking
protection lists drop fewer events (*Settings > Installation > Custom tracking domain*, admins). Code: `ee/server/src/custom-domain/`; the core holds the
`custom_domains` table (RLS), the owner function `custom_domain_index()` (the host index read by every replica, no token, at most 50,000 rows), the
`CUSTOM_HOSTS` token, the host middleware (`apps/server/src/modules/custom-hosts.ts`) and the checks in ingestion.

- **Setup on the instance**: `CUSTOM_DOMAIN_CNAME_TARGET` is the host customers point their CNAME at (default: the host of `PUBLIC_URL`). It must
  resolve to the proxy that serves the app. With `DOKPLOY_URL`, `DOKPLOY_API_KEY` and `DOKPLOY_APPLICATION_ID` (or `DOKPLOY_COMPOSE_ID` with
  `DOKPLOY_SERVICE_NAME`, default `app`), the server adds each verified host to that service in Dokploy (`domain.create`, port `DOKPLOY_PORT`,
  default 3000, HTTPS with a Let's Encrypt certificate) and removes it later (`domain.delete`). Set all of them or none: a partial set stops startup.
  The API key needs the right to manage the domains of that service. Calls time out after 10 s and never follow redirects.
- **Compose service**: Dokploy applies a compose's domains at the next deployment only. The server does not redeploy on its own: *Administration >
  Domains* shows a "Redeploy now" button (`compose.redeploy`), or the hosts go live with the next release.
- **Without Dokploy (manual mode)**: verified domains wait in *Administration > Domains > To do by hand*. Add the host name (the ASCII form shown under
  the name, for internationalized names) in the proxy, then click "Mark active". A domain also turns active by itself as soon as
  `https://<host>/.well-known/sheeptrack-domain` answers with its id.
- **Customer side**: a CNAME `stats.client.com → <target>` and a TXT `_sheeptrack-domain.stats.client.com` = `sheeptrack-domain=<token>`. The TXT
  proves ownership: a name verified by one organization cannot be claimed by another (unique index on verified names), and an unverified claim blocks
  nobody. A CNAME-less setup is accepted when the A/AAAA addresses match the target's. Up to 5 domains per project.
- **States**: `pending_dns` (records missing or wrong, reason shown), `cert_pending` (registered in Dokploy, waiting for HTTPS),
  `waiting_operator` (manual mode), `active`, `error` (a verified domain whose records moved away, or a Dokploy failure: `dokploy_unreachable`,
  `dokploy_rejected`), `removed`. The reason is a short code (`cname_missing`, `cname_elsewhere`, `a_elsewhere`, `txt_missing`, `txt_mismatch`,
  `dns_timeout`, `module_required`, `hostname_taken`, `https_failed`, ...) plus a short detail.
- **Checks**: every minute, at most 50 due domains (advisory lock, one replica): waiting for DNS every 5 minutes for 48 hours then every 6 hours, waiting
  for HTTPS every 2 minutes for the first hour then every 15 minutes, active ones every 6 hours (a failing HTTPS probe on an active domain is
  only reported, as `https_failed`, since the operator may route it where the probe cannot see). "Check now" is limited to once per 10 seconds per
  domain (429). DNS lookups: 3 s per try, 2 tries; a lookup timeout never changes a verified domain.
- **What a custom host serves**: only `/i/v1/*` (ingestion), `/sdk/*` (the SDK and its chunks) and `/.well-known/sheeptrack-domain`. Everything else
  answers 404: dashboard, `/api`, `/mcp`, auth, share links, player, `llms.txt`. Cookies are dropped in both directions. A host is bound to its
  project: another project's key gets 403 there. The project's allowed origins still apply. A Host header that is no host name gets 404. Until a
  replica has loaded the host index once (database down at startup), names with a dot that are not its own answer 503; loopback, IP addresses and
  single-label service names stay open for health checks. A newly verified host can still reach the full app on another replica for up to 30 s
  (index refresh), before its proxy route and certificate exist in practice.
- **Losing the module**: adding and checking need the module (402); reading and removal stay open. Domains already verified keep working for 30 days
  (`module_lost_at`, banner in the settings with the end date), then ingestion on them answers **402 `module_required`**. The SDK treats 402 as
  final, so it does not retry. Getting the module back before or after that clears the date. Data sent to the instance address is not affected.
- **Removal**: an unverified domain is deleted at once. A verified one becomes `removed` and keeps answering 404 on everything; with Dokploy it is
  removed from Dokploy (retried every minute until it works; skipped when a live domain of the same name uses that entry) and the row is purged
  30 days later, once the host no longer reaches the instance (a compose keeps its old domains until a redeploy; until then the row stays and the
  log warns). In manual mode, take it out of the proxy, then click "Removed from the proxy" in *Administration > Domains* (refused while the host
  still reaches the instance). Deleting a project does the same for its domains.
- **A stale verified claim**: a verified domain whose DNS moved away goes to `error` and keeps its name. The operator can release it ("Release the
  name"): it becomes `removed`, leaves Dokploy, and another organization can then verify the name.
- **Limit**: deleting an organization deletes its rows at once (cascade), so its hosts are not removed from Dokploy: remove them by hand.
- **Routes**: `GET|POST /api/v1/projects/:projectId/custom-domains`, `POST .../:id/check`, `DELETE .../:id` (admin; viewers can read). Operator:
  `GET /api/v1/operator/custom-domains`, `POST .../:id/activate`, `POST .../:id/forget`, `POST .../redeploy`. Audit actions `custom_domain.add`,
  `custom_domain.remove`, and on the operator's side `custom_domain.activate`, `custom_domain.release`, `custom_domain.forget` (also in the operator journal).
- **Self-hosted instance (`TENANCY_MODE=single`)**: the SDK already sends to your own domain, so the module is rarely useful there; the settings say so.

## Billing (Stripe, multi mode)

Disabled as long as `STRIPE_SECRET_KEY` is not set; a self-hosted instance does not need it.

The hosted offer sells three plans, **Starter**, **Premium** and **Enterprise**; an organization without a subscription is on the free tier (see
"Hosted offer" below for what each includes). Setup, in this order:

1. **Stripe prices**: in Stripe, create one product per plan with a monthly recurring price (Starter and Premium: one unit per organization;
   Enterprise: one unit per seat). Use test mode first. For Starter, see "Create the Starter price" below.
2. **Register the prices** with the operator API (details and example below): `POST /api/v1/operator/billing/prices` once for `starter`, `premium` and `enterprise`.
   Only plans with a registered price are offered for self-service (`GET /api/v1/billing/catalog`, public). Starter is left out of the catalog
   until it has a price on sale, so neither the pricing page nor the Plan page shows it before that.
3. **Allowances**: the free, Starter, Premium and Enterprise quotas are set with `PATCH /api/v1/operator/billing/settings`. Leave `DEFAULT_PLAN` empty
   unless you need a special plan (see point 4 below).
4. **Webhook**: endpoint `https://<domain>/api/v1/billing/webhook`, events `checkout.session.completed` and
   `customer.subscription.created|updated|deleted|pending_update_applied|pending_update_expired` (the last two settle an upgrade that
   waited for a card confirmation). For the credit packs, also `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded` and `charge.dispute.created`,
   `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`, `charge.dispute.closed`. Copy the signing secret into
   `STRIPE_WEBHOOK_SECRET`.
5. **Customer portal**: enable the Customer Portal in Stripe for the payment method, invoices and cancellation only. Leave
   "Customers can switch plans" and "Customers can change quantity" off: plan and seats are changed from the Plan page of the
   dashboard (`PATCH …/billing/subscription`), where the server checks them. A subscribed organization does not go through Checkout again.
   If a portal change gets through anyway (a setting left on), the server does not trust it: on the next webhook it brings the
   subscription back to a valid order (one plan line, Starter and Premium with quantity 1, Enterprise with at least 3 seats and at least the
   current members, at most 10 000), without proration, and unknown prices grant nothing.

Behavior: only the organization owner subscribes or opens the portal (no API key or support session). On each event
the server re-reads the subscription from Stripe, which makes replayed or out-of-order events harmless. Statuses `active`, `trialing`
and `past_due`: the price's plan applies. The other statuses (`canceled`, `unpaid`, …) return the organization to the free tier. Each change
is recorded in the audit log (`billing.*`). Pinned Stripe API version: `2025-06-30.basil`.

### Tax (Stripe Tax)

Off by default: the seller is a French micro business under the VAT franchise ("TVA non applicable, art. 293 B du CGI") and collects
no tax. The switch is in Administration > Billing (`PATCH /api/v1/operator/billing/settings` `{ "taxEnabled": true }`, column
`billing_settings.tax_enabled`, read within 30 s by every instance). When it is on, every new Checkout session of this server
(subscription, legacy operator plan, and later the credit packs) is created with:

- `automatic_tax[enabled]=true`: Stripe Tax computes the tax from the customer's location;
- `billing_address_collection=required` and `customer_update[address]=auto`: the address typed on the payment page is saved on the
  Stripe customer (the sessions always reuse the organization's customer, and Stripe refuses automatic tax for a customer without a
  valid address otherwise); subscription renewals are then taxed from that address;
- `tax_id_collection[enabled]=true` with `customer_update[name]=auto`: a business can enter its VAT number, saved on the customer
  (Stripe applies the reverse charge when it applies); Stripe requires the name update for an existing customer.

Before switching it on, in the Stripe dashboard: set the head office address, add the tax registrations (Tax > Registrations), and set
a default product tax code and a default tax behavior (inclusive or exclusive) in the Tax settings, or a tax behavior on each plan price.
If Stripe refuses to create a session (Tax not set up, for example), the owner gets a 502 "the payment page could not be created" and
the Stripe message is in the server log (`Stripe refused the Checkout session: …`). The public catalog returns `taxEnabled`, and the
Plan page then says taxes are added on the payment page.

Not covered by the switch: subscriptions created before it was switched on keep the tax settings they have in Stripe, and plan or seat
changes (`PATCH …/billing/subscription`) do not change them. To tax an existing subscription, set `automatic_tax[enabled]` on it in
Stripe once the customer has an address. Let customers update their billing address and tax IDs in the Customer Portal settings.

### Quota e-mails (80 % and 100 %)

In multi mode, a task (`quota_alerts`, every 5 minutes, one instance at a time) reads the counters of the month (`org_usage`, through
`operator_usage`) and compares them with each organization's quotas (`events_per_month`, `replay_sessions_per_month`,
`replay_bytes_per_month`: the hosted plan's allowance, or the limits of the operator plan). At 80 % and at 100 % of a quota, the owners
and admins of the organization get one e-mail each, with the numbers, the date the quota resets and a link to Organization > Plan.
Members and viewers get none. Quotas keep blocking as before: the e-mails only warn.

- **Once**: one e-mail per organization, month, quota, threshold and quota value (table `quota_alerts`, row-level security). The row is
  written before the e-mails go out, so two instances never send the same alert. A new quota value (plan change) arms the alerts again
  for that value. A jump past both thresholds between two runs sends only the 100 % e-mail.
- **Failures**: when every e-mail of an alert fails (SMTP down), the alert is not marked sent and is tried again 10 minutes later. When
  at least one recipient got it, it counts as sent.
- **Not sent**: no quota (unlimited), a quota of 0, an organization scheduled for deletion, self-hosted (no quotas).
- **Language**: `users.language` (`fr` or `en`), set by the dashboard from the language the user chose (`PUT /api/v1/me/language`, also
  returned by `GET /me`). A user who never opened the dashboard since this version gets English.
- **Banner**: `GET /organizations/:id/billing` returns `alerts: [{ metric, level: 80 | 100 }]` (same rule), which the dashboard shows
  to every member at the top of each page.
- Without `SMTP_URL`, the server only logs the subject (see Added environment variables).

### Credits: extra usage paid with points

When a monthly quota is reached, ingestion is refused (429) as before. A Premium or Enterprise organization can instead switch on
"use credits beyond the quotas" (owner only, Organization > Plan, `PUT /organizations/:id/billing/credits` `{ "enabled": true }`; the
free tier and Starter answer 402 `paid_plan_required`; points already bought stay on the balance). While the switch is on and the balance is above 0, ingestion goes on past the quotas and
that usage is paid in points from a prepaid balance. Nothing is billed in money at the end of the month.

- **Packs**: bought by card with Stripe Checkout in payment mode (`POST /organizations/:id/billing/credits/checkout` `{ "pack": "<id>" }`,
  owner, paid plan). The line is built from the operator's settings (`price_data`), in the currency of the organization's subscription (a
  Stripe customer has one currency); a pack without a price in that currency is not offered. Points and amount are written in
  `credit_purchases` before the session is created: the webhook credits that snapshot, never the client's or the session metadata's
  values, and refuses a session whose `amount_subtotal` or currency differ (status `mismatch`, error logged). The points are added only
  when Stripe says the session is `paid` (read back from Stripe, under the organization's billing lock, once per purchase: duplicated,
  concurrent and replayed webhooks credit once). A bank debit or a 3-D Secure step that is not finished credits nothing until
  `async_payment_succeeded`. Stripe Tax applies to packs too when it is on (the pack price then uses the operator's tax behavior). Packs
  get the Stripe payment receipt (if receipts are on in Stripe), not an invoice: Stripe's post-payment invoices (`invoice_creation`) are
  priced separately and are not switched on.
- **Refunds**: `charge.refunded` takes back the points pro rata of the amount refunded so far (a full refund takes them all). The balance
  may go below 0, which stops extra usage. A refund that arrives before the payment webhook credits the purchase first. Charges of
  subscription invoices are ignored.
- **Consumption**: nothing is written per event. Ingestion counts the usage it accepts past a quota in memory (`credit_events`,
  `credit_replay_sessions`, `credit_replay_bytes` in `org_usage`, flushed every 10 s like the other counters). Every minute the `credits`
  task converts whole units into points at the current rates (per 1,000 events, per replay session, per 100 MB of replay storage; the part
  of a unit not complete yet waits) and debits them in one transaction per organization (ledger row, balance, units already charged). It
  also settles the previous month, for the minutes around a month change. A small overshoot past 0 is accepted: the counters are flushed every 10 s, the task debits every minute, and the ingestion keeps a
  project's context 30 s, so extra usage stops up to about 100 s after the balance reaches 0 (30 s after the switch goes off; usage
  accepted meanwhile is still debited). Extra usage is also refused while the stored rates are not valid. The per-project replay quota stays a hard cap.
- **Lapsed subscription, or a move to Starter**: the points stay but cannot be used (nor packs bought) until Premium or Enterprise is back.
- **No expiry**: points never expire. Decision: simpler to explain and to run (no expiry job, no partial-expiry accounting), and fair to a
  customer who prepaid; the balance is small for each organization.
- **History**: `credit_ledger` (purchase, usage, refund, grant), append-only for the app role, row-level security;
  `GET /organizations/:id/billing/credits/ledger?cursor=` (any member, 50 rows a page). The balance on `organizations.credit_balance` is
  always the sum of the ledger.
- **Operator**: Administration > Billing sets the packs (`creditPacks`: at most 6, `{ id, points, prices: { <currency>: <cents> } }`,
  prices from 0.50), the rates (`creditRates`: `{ events_per_1000, replay_session, replay_100mb }`, whole points from 0) and
  `creditTaxBehavior` (`exclusive` or `inclusive`) through `PATCH /api/v1/operator/billing/settings`. Defaults at migration: 1,000 points
  for 10 EUR / 11 USD, 5,500 for 50 / 55, 12,000 for 100 / 110; 5 points per 1,000 events, 2 per replay session, 10 per 100 MB.
  Administration > Organizations > an organization shows the balance and adds or removes points by hand with a reason
  (`POST /operator/organizations/:id/credits` `{ points, reason }`, a `grant` row, in both journals).
- **E-mails** (owners and admins, in their language): once when the balance falls under 20 % of the last pack bought (no pack bought:
  no such mail) and once when it reaches 0. Only while credits are on, on a paid plan, and once the organization has had points (a
  switch turned on with an empty balance sends nothing). A purchase or a grant that brings the balance back above the threshold arms them again.
- **Quota e-mails and banner**: at 100 %, they say that collection goes on when credits are usable, or that credits can be switched on.
- **Disputes** (chargebacks): `charge.dispute.created|funds_withdrawn|funds_reinstated|closed` settle the charge again. Points follow
  the money the seller still holds: points x (refunded + open or lost disputes) / charged. A dispute won, or a refund that fails later,
  gives the points back. Inquiries (`warning_*`) withdraw nothing. Add these events to the webhook.
- A session paid with a discount (a customer coupon applied by Stripe) credits nothing (`mismatch`, logged): promotion codes are not
  offered on packs.
- A refund of part of the tax only is counted like any partial refund (the pro rata uses the charged amount, tax included).

### Hosted offer: Starter, Premium and Enterprise

Model: self-hosted is 100 % free with no limit (`TENANCY_MODE` ≠ `multi`: never any quota, project cap or seat limit; the
`ee/` modules depend on the license). Hosted (`multi` + Stripe): four tiers.

| | Free | Starter | Premium | Enterprise |
|---|---|---|---|---|
| Projects | 1 | 5 | unlimited | unlimited |
| Modules | none | none | `live_replay`, `extended_replay` and `s3_export` | Premium + `sso`, `audit_log_advanced` and `scim` |
| Monthly quotas | 50,000 events, 100 replays, 500 MB | 250,000 events, 500 replays, 5 GB | 1,000,000 events, 2,000 replays, 20 GB | 5,000,000 events, 10,000 replays, 100 GB |
| Credits past the quotas | no | no | yes | yes |
| Billing | – | one subscription, quantity 1 | one subscription, quantity 1 | per seat, quantity = seats, **minimum 3** |

The quotas (a column per plan) are in the `billing_settings` table and can be changed without redeploying (see 3). The number of projects is part
of the plan itself (`PLAN_PROJECTS` in `apps/server/src/billing/catalog.ts`) and is checked by the server when a project is created, under a lock,
so two requests at once cannot go past it. An organization has **a single
Stripe subscription** with a single line (the plan's price). Without Stripe (multi without `STRIPE_SECRET_KEY`), only the plans assigned by the
operator apply, as before. The plan is derived from the subscription's price, never from user input. `ai_replay` (AI summaries) comes with Premium and Enterprise; a module of a plan that has not shipped yet is shown as coming soon and granted nothing. The module lists are read at request time, so a subscription gets a module as soon as it ships.

**Seat = organization member.** The 3-seat minimum is enforced by the server (400 when creating the payment and on each
change), not by the Stripe price. The server also refuses to go below the current number of members (409). When an Enterprise
organization already has as many members **and pending invitations** as paid seats, the invitation, its acceptance and the first
SSO sign-in of a new member answer **402** `{ error: "seats_exhausted", seats }` with a clear message, until the seats
are increased (Plan page, or `PATCH …/billing/subscription`). The SSO callback is a browser page, so it does not show that JSON:
it sends the person to `/login?sso=seats_exhausted`, where the login page tells them to ask an owner for more seats (no session,
no membership, nothing in the audit log; their account is kept and reused on the next try). An existing member is never removed. Free, Starter, Premium and a
subscription from before the two plans (no seat cap) have no member limit.

**Projects above the limit after a decrease** (Premium or Enterprise to Starter or Free, Starter to Free): nothing is deleted, stopped or made
read-only. Every project keeps collecting, within the quotas of the new plan, and stays editable. Creating a project answers 429 until the
organization is under the limit again or takes a larger plan. The Plan page says so before the change (on the card of the smaller plan) and
after it.

1. **Stripe prices**: one **monthly fixed-rate** recurring price per plan and per currency. One currency = one distinct price; the currency and
   amount are read from Stripe, never entered here. Annual, tiered or archived prices are not sold (logged). Enterprise
   is a **per-unit** price (the seat); the quantity is set by the server.
2. **Register the prices**: `POST /api/v1/operator/billing/prices` `{ "productKey": "starter" | "premium" | "enterprise", "stripePriceId": "price_…" }`
   (re-read from Stripe immediately, then every hour). `DELETE /operator/billing/prices/:id` takes a price off sale: the catalog and new
   orders no longer use it, but the row stays (`removedAt`), so organizations already billed at that price keep their plan, Stripe keeps
   charging it, and they keep that price when they resume a cancellation or change seats; only a move to another plan puts them on a
   price on sale (in place, one line). Registering the same price again (same product) puts it back on sale. `GET /operator/billing` lists
   everything, removed prices included. `PATCH /operator/billing/products/:key` changes a product's name, description or `active` flag. The `project` products and the module
   keys of the old subscriptions stay in the database (inactive, not sold): they only serve to recognize those subscriptions.

   In Stripe, create one product per plan with a recurring monthly price (Starter and Premium: one unit per organization; Enterprise: one unit per seat,
   minimum 3 seats enforced by the server), then link the prices with an operator's token. Use your Stripe test mode first:

   ```bash
   curl -X POST "$URL/api/v1/operator/billing/prices" -H "Content-Type: application/json" \
     -d '{ "productKey": "premium", "stripePriceId": "price_..." }'
   curl -X POST "$URL/api/v1/operator/billing/prices" -H "Content-Type: application/json" \
     -d '{ "productKey": "enterprise", "stripePriceId": "price_..." }'
   ```

   (add your operator authentication headers, and replace `price_...` with your own price ids). The response
   gives `currency` and `unitAmount` read from Stripe: if `currency` is `null`, the price cannot be found in Stripe (wrong key or mode).
   To sell in another currency, create another price for the same product and register it the same way.

   **Create the Starter price** (EUR 8.99 excl. VAT per month). Do it in test mode first, check the result, then again in live mode: the two
   modes have separate price ids.

   1. Stripe dashboard > Product catalog > **Create product**. Name: `Starter`.
   2. Pricing: **Recurring**, **Flat rate**, amount `8.99`, currency **EUR**, billing period **Monthly**. No tiers, no "per package", no usage
      meter, no trial: the server only sells a plain monthly price (anything else is registered but logged and not sold).
   3. Under the price options, set "Include tax in price" to **No** (tax behavior `exclusive`): the price is before VAT. This matters once Stripe
      Tax is on, and Stripe does not let you change it afterwards.
   4. Save, open the product, and copy the **price** id (`price_...`, not the product id `prod_...`).
   5. Register it: Administration > Billing > **Starter** > paste the id > Add. Or with the API:

      ```bash
      curl -X POST "$URL/api/v1/operator/billing/prices" -H "Content-Type: application/json" \
        -d '{ "productKey": "starter", "stripePriceId": "price_..." }'
      ```

   6. Check the answer: `"currency": "eur"`, `"unitAmount": 899`, `"active": true`. Then `GET /api/v1/billing/catalog` lists `starter` between
      `free` and `premium`, and the Plan page shows the card.

   The same with the Stripe API (your secret key, "prod_..." from the first answer in the second call):

   ```bash
   curl https://api.stripe.com/v1/products -u "$STRIPE_SECRET_KEY:" -d name=Starter
   curl https://api.stripe.com/v1/prices -u "$STRIPE_SECRET_KEY:" -d product=prod_... -d unit_amount=899 -d currency=eur \
     -d "recurring[interval]=month" -d tax_behavior=exclusive
   ```

   No webhook change is needed. To stop selling Starter, remove its price in Administration > Billing: it leaves the catalog, and the
   organizations already on it keep their plan and their price.
3. **Allowances**: `PATCH /api/v1/operator/billing/settings` `{ freeLimits, starterLimits, premiumLimits, enterpriseLimits, defaultCurrency }`,
   stored in the database (`billing_settings`, immediate effect on the pricing page, within 30 s on ingestion). Defaults at migration:
   see the table above (replay storage: 500 MB, 5 GB, 20 GB, 100 GB). The quotas apply to the whole organization. A missing
   key = unlimited. The `projectLimits` field no longer exists.
4. **Do not define `DEFAULT_PLAN` with limits**: a plan that sets `events_per_month`, `projects`… overrides the computation (useful for
   a special agreement, to be assigned with `PATCH /operator/organizations/:id`). A plan without limits stays neutral.
5. **Webhook**: same events as above. The subscription is re-read from Stripe under a per-organization lock, then its line is
   classified: `starter` price → Starter, `premium` price → Premium, `enterprise` price → Enterprise (quantity = seats), price of an old (operator) plan → that plan,
   old "project" or "module" line → see the migration, unknown price → nothing granted and an error logged.

**Administration (operator)**: the dashboard has an "Administration" section (`/admin`) for the addresses in `OPERATOR_EMAILS`
whose email is verified (the server reports it through `isOperator` in `GET /me`; not during a support session). It relies on
`GET /api/v1/operator/overview` (organizations, plans, subscriptions, estimated monthly revenue, usage for the month),
`GET /operator/organizations` (paginated list: `q`, `sort`, `dir`, `page`, `pageSize` ≤ 100, `status`, `planId`, `billingStatus`),
`GET /operator/organizations/:id` (detail), `POST` and `DELETE /operator/organizations/:id/deletion` (schedule or cancel the deletion),
`GET /operator/billing/status` (Stripe keys present, test or live mode, prices read) and `GET /operator/audit` (operator's log).
Every change (plans, billing, organizations, support access) is written to `operator_audit_log` (append-only, outside organization
isolation, kept 365 days); those that affect an organization are also in its own log. The revenue shown is an **estimate**:
`active` subscriptions × catalog or plan price, excluding taxes, discounts and seats. Limits specific to a single organization do not
exist: for a special agreement, create a dedicated plan. A suspended organization refuses event ingestion (its members can still
sign in).

API (used by the dashboard and the pricing page):
- `GET /api/v1/billing/catalog` (public): `{ enabled, defaultCurrency, currencies, plans: [{ key: "free" | "starter" | "premium" | "enterprise", name,
  prices: { <currency>: { unitAmount, interval: "month", perSeat?, minSeats? } }, limits, modules: string[], projects: number | null }] }`.
  `prices` is empty without Stripe or without a price in that currency. `starter` is only listed when it has a price on sale. The old `free`, `project` and `modules` fields of the catalog **no longer
  exist** (no transition: they described paid projects, which no longer exist); the pricing page must read `plans`.
- `GET /organizations/:id/billing`: `billingPlan`, `seats` (null = no cap), `members`, `invitations`, `minSeats`, `modules`,
  `currency`, `usage`, `limits`, `projectLimit` (null = unlimited; `usage.projects` may be above it after a decrease),
  `pendingChange: { plan, seats, effectiveAt } | null`, `unlistedPlans` (the organization's current or next plan, in the catalog format, when
  the catalog no longer lists it). The `paidProjects` fields no longer exist.
- `POST …/billing/checkout` and `PATCH …/billing/subscription` with `{ plan: "starter" | "premium" | "enterprise", currency?, seats? }` → `{ url }`.
  `seats` only applies to Enterprise (default: the current members, at least 3). The `{ planId }` body of the old checkout (operator
  plans) is still accepted, only for the plan assigned to that organization. The Stripe portal is used for the card, invoices and cancellation only.
- Operator plans with a Stripe price are special agreements: they are never listed publicly. `GET /api/v1/billing/plans` (public, legacy)
  always answers an empty list; `plans` in `GET /organizations/:id/billing` holds only the plan assigned to that organization, and the
  `{ planId }` checkout refuses any other plan (404, the same answer as an unknown id). To let an organization pay for a special plan,
  assign it first (`PATCH /operator/organizations/:id`), then the owner subscribes. The Stripe price of a plan cannot be changed or
  removed while organizations pay for it (409): create another plan for a new price. The assignment lasts as long as the subscription:
  when it ends (cancelled, unpaid, or a first payment that never went through), the organization goes back to the default plan, since
  a plan's limits apply for as long as it is assigned. To let it subscribe to the special plan again, assign it again.

Mid-month changes are decided against what the current period is already paid for, the rights kept after a decrease included.
An increase above it (Starter to Premium, Premium to Enterprise, more seats than paid) is invoiced immediately on a pro-rata basis (`always_invoice`) and
granted only once that invoice is paid. When the card needs a confirmation (3-D Secure) or is refused, Stripe keeps the change pending
(`pending_if_incomplete`): nothing is granted, the `PATCH` answers the URL of the Stripe invoice page where the owner confirms or pays
(audit `billing.subscription.payment_pending`), and the webhook grants the plan when Stripe applies the change. If nobody pays, Stripe
drops the change after about 23 hours and the subscription stays as it was. A decrease (Enterprise to Premium, Premium to Starter, fewer seats) is neither refunded nor credited
(`proration_behavior: none`): Stripe invoices the new rate at the due date, and the organization keeps its paid rights (plan, seats,
modules, quotas) until the end of the period it paid for (`pendingChange` announces them). That deadline is fixed when the decrease is
made: a later event (another decrease, a renewal processed early, a moved billing anchor) never extends it. Going back up within
the same period, up to what was paid (Premium then Enterprise again, 8 seats then 4 then 6), is free: Stripe only changes the next
invoice. Going above what was paid while a decrease is pending first puts the plan line back to the paid rights (no charge), so that the
prorated invoice credits what was really paid; that payment must succeed at once (a card that needs a confirmation answers 402, and the
line goes back to the scheduled decrease: choose the paid seats first, which is free, then add seats). The same goes for Premium with a move to
Starter scheduled, then Enterprise: the line goes back to the Premium price first, and a refused payment answers 402 `payment_failed_kept`
with the plan to take back ("Keep Premium", free) before trying again. An old subscription (paid
projects, modules) moving to the plan its lines already gave (Premium, or Enterprise for `sso`) changes at the due date with no charge;
moving higher is invoiced like any increase, and the old lines are set to 0 in that change and removed once it is paid. No project or member is deleted: beyond the cap
you simply can no longer create more. A cancellation at the end of the period (Stripe portal) keeps all rights until the end; the Plan page
offers to resume it (`PATCH` with the current plan). A Stripe customer is tied to a single currency: it is kept after cancellation
(409 if another one is requested). One paid Checkout per organization: starting a Checkout is serialized per organization,
expires the unpaid sessions started earlier, and is refused (409) while a subscription is active or pending, or while the
deletion of the organization is scheduled. If a second subscription of the same customer is paid anyway, the webhook cancels
it at Stripe (prorated) and does not mirror it (audit `billing.subscription.duplicate_cancel`). Organization deletion: every live
subscription of the customer is canceled in Stripe and open Checkout sessions are expired before the purge, whatever they contain;
a Stripe failure keeps the organization for the next run.

**Migration of existing organizations** (migration `20261207000000_two_plans`, no intervention needed): an organization whose
subscription is paid (`active`, `trialing`, `past_due`) and which has paid projects or modules becomes **Premium**, or
**Enterprise** if it has `sso` or `audit_log_advanced`, **with no seat cap**. Nothing changes in Stripe: it keeps its
lines and its invoice, and the old prices remain recognized by the webhook. It moves to the new rates by choosing a plan on the
Plan page, which then replaces its old lines with the plan's line (any decrease: applied at the due date, rights kept until then).
An ended subscription (`canceled`…) goes back to free. The columns `paid_projects`, `billing_modules`, `retained_*` and
`billing_settings.project_limits` are dropped; the state can be rebuilt at any time from Stripe (one replayed webhook is enough).

Modules: a single gate, `ModuleGate` (`apps/server/src/modules/gate.ts`), used by `@RequireModule(key)`, services and
MCP tools. A module that has not been purchased answers 402 everywhere `{ statusCode: 402, error: "module_required", module, message }` (the dashboard
reads `error` and `module`). The decision:
- valid instance license key (active or in grace period) that lists the module: granted, for all organizations;
- otherwise, hosted offer (`multi` mode with Stripe): the organization's subscription (`EntitlementsService.hasModule`, read from the database on
  each request, no cache: a webhook takes effect on the next request). The module counts as long as the subscription is `active`,
  `trialing` or `past_due`, according to its plan (Premium: 3 module keys, Enterprise: 5; `s3_export` has no feature yet and are labelled "planned" wherever they are shown); after a plan decrease, the modules stay until
  the due date (`retainedUntil`); ended subscription: denied;
- otherwise (self-hosted, or `multi` without Stripe): denied. An organization with no plan or subscription has no modules.
Without an organization (instance task), only the license can grant. If reading the subscription fails, the error propagates (500):
the module never opens by default. The `features.sso = false` field of a plan remains an operator switch: it refuses (403) the entire SSO configuration (sign-in, domains, verification, application) even if the module is available. Reading and deleting the configuration stay open.

SSO of an organization is a module of the commercial edition (`ee/`). When the organization loses the module (licence over, subscription ended) while `ee/` is still loaded, nothing is switched off behind the owners' back: `/auth/sso/login` and `/auth/sso/callback` keep working, and enforcement ("require SSO" on a verified domain) stays on, so password login stays refused for those addresses. Setup changes answer 402 `module_required`: saving the connection, adding or verifying a domain, switching enforcement on. Reading the configuration, removing it and switching enforcement off stay open, so an owner can always unlock the organization. `GET /organizations/:orgId/sso` returns `moduleActive` (false when the module is not available), and the dashboard shows a banner saying SSO still works but cannot be changed.

Without the commercial code, the SSO code is absent: no `ee/` folder, or `SHEEPTRACK_EE=off`. Then nothing is enforced and members of a formerly enforced domain sign in with their password again, and the SSO routes answer 404. The stored configuration stays in the database and applies again when `ee/` is loaded. Sessions of the domain that were revoked when enforcement was switched on are not restored. Do not use `SHEEPTRACK_EE=off` on an instance that has organizations with enforced SSO unless you accept that.

Extended replay (`extended_replay`): the replay duration of a project is `retention_replay_days` (at most 90 for new settings), or `retention_replay_extended_days` (91 to 730) while the organization has the module. The daily `retention` task asks the gate for each project that has an extended value. When the module is lost (subscription ended, license expired), replays older than the base duration are not deleted at once: the retention job stores the date it first saw the loss (`projects.retention_replay_extended_lost_at`), keeps them for a 30-day grace period (`EXTENDED_REPLAY_GRACE_DAYS`), then applies the base duration and purges them. If the module comes back during the grace period, the date is cleared and nothing is lost. The date is also cleared when the extended value is set or removed through the route. If the gate cannot answer (for example the subscription cannot be read), the replay purge skips that project and retries at the next run; the purge of session rows keeps them.

Live view (`live_replay`): nothing to configure, no new table and no change in the SDKs. A session is live while `replay_chunks` keeps getting rows for it (2 minutes, `apps/server/src/replay/live.ts`), so any replica can answer and no connection is held open. Each person watching sends one request every 2 seconds (three short indexed reads), plus one read of the replay storage per new chunk, about one every 5 seconds while the visitor is active; nothing is sent while their tab is hidden. The screen is 5 to 8 seconds behind the visitor, mostly because the SDK sends a chunk every 5 seconds. Without the module, or with `settings.replay.live = false` on the project, the session opens as a plain replay.

## /metrics

- `METRICS_TOKEN` set: `Authorization: Bearer <token>` required (401 otherwise).
- Not set: accessible only for a direct connection from a private network (127/8, 10/8, 172.16/12, 192.168/16, ::1, fc00::/7)
  **and** without an `X-Forwarded-For`/`Forwarded`/`X-Real-IP` header; traffic that went through Traefik gets 404. Prometheus therefore scrapes the app
  directly on the internal network (`app:3000/metrics`), never through the public domain.

## Ingestion: clock correction, ids, consent receipts

- The `sent_at` of an event batch is the client clock when it built the batch. When it is ahead of the server clock by more than 2 minutes (and by less than 400 days), the batch's event timestamps are shifted back by that gap, so a device with a fast clock lands at the right time instead of being clamped to "now". A `sent_at` behind the server is ignored (SDKs resend a batch with its original `sent_at`, so it may only mean "retried later"). A missing, empty or malformed `sent_at` changes nothing. Event `ts` and `sent_at` are ISO 8601 only; a time without a zone is read as UTC, whatever the server's time zone. A shifted event is deduplicated on its id (like a clamped one), over a 24-hour window. Replay chunks carry no `sent_at`: their timestamps are only clamped (not in the future, not before 2000).
- Distinct, session, anonymous and consent ids: 1 to 200 characters (consent id: 100), with no control character (line breaks, NUL, DEL, C1, U+2028/9). An event with a bad id is refused alone; the rest of the batch is stored.
- Consent receipts are stored rows kept for `CONSENT_LOG_RETENTION_DAYS`; they are not part of the plan usage. Their write rate is bounded instead: 20 per second per IP (burst 100) and, per project, 50 per second (burst 200) for consent ids the project has not stored before. A change for a consent id already stored skips that project limit; it meets a project-wide backstop (150 per second, burst 600) and then a budget of its own consent id (burst 5, then one more every 10 seconds); a change refused by the backstop does not use a token of its consent id. A withdrawal that takes back a stored grant (a `withdraw` receipt that turns off a category, other than `necessary`, granted by the newest stored row of its consent id) is always stored: it meets none of these limits, and over the per-IP limit it gets through on a separate per-IP budget for its database read (5 per second, burst 25). It needs no other bound: each one turns off at least one category of a stored grant, so their number is at most the number of categories granted, and grants are limited. Receipts of one consent id are handled one at a time (a database lock), so concurrent withdrawals of the same grant store one row. A withdrawal that takes nothing back (an unknown consent id, a grant already withdrawn) is limited like any other receipt; when it meets the budget of its consent id and the newest stored row is already a withdrawal, it is answered like a repeat (202 with that row). A withdrawal refused by the per-IP read budget, or whose write failed, is not stored and nothing is held in memory: the old grant stays valid until the SDK retries it and it is stored. Only a client that floods from the same IP (or /64) can cause that refusal. Over a limit the answer is 429 with `Retry-After` (the SDKs retry it). A receipt identical to the newest stored row of the same consent id (same policy version, source and choices), less than 60 seconds old, is answered 202 with the id of that row and is not stored again; this is decided from the database, so every instance agrees. Any other content (a withdrawal, another choice, going back to an earlier choice) is stored. The rate limits are per instance (in memory).
- Deleting a project (or an organization) makes its public keys, the current one and the rotation overlap one, stop working at once on that instance; other replicas honour them until their own 30-second cache expires.

## Restoring a backup

1. Fetch the dump: `aws s3 cp s3://<bucket>/backups/sheeptrack-<timestamp>.dump .` (the deployment's S3 endpoint).
2. Stop the app (or scale it to 0) to avoid writes during the restore.
3. Restore into an empty database with the owner role. The dump grants rights to the `sheeptrack_app` and `sheeptrack_backup` roles,
   so on a new PostgreSQL server create them first (without a password; the app sets it at startup), otherwise `pg_restore` stops at the first `GRANT`:
   ```
   psql -h <host> -U postgres -c 'CREATE ROLE sheeptrack_app LOGIN' -c 'CREATE ROLE sheeptrack_backup LOGIN BYPASSRLS'
   createdb -h <host> -U postgres sheeptrack_restore
   pg_restore -h <host> -U postgres -d sheeptrack_restore --no-owner --role=postgres --exit-on-error sheeptrack.dump
   ```
   Create only `sheeptrack_app` if the dump comes from an install without `DATABASE_BACKUP_URL` (or from a version before 2026-12-15, which used
   `pg_read_all_data` for the backup role). To replace the database in place: `DROP DATABASE sheeptrack; CREATE DATABASE sheeptrack;` then `pg_restore -d sheeptrack ...`.
4. The dump carries the grants of the tables and functions, the default privileges and the RLS policies, but not the role passwords, the role
   attributes or the database-level privileges: restart the app. `scripts/migrate.mjs` runs at every start and sets them again: it creates
   `sheeptrack_app` if it is missing, syncs the passwords with `DATABASE_URL` and `DATABASE_BACKUP_URL`, takes away any extra attribute or role
   membership, and removes `TEMPORARY` on the database from every role. It refuses to start if `sheeptrack_app` owns an object (an owner is not
   subject to RLS): give the object to the owner role with `ALTER ... OWNER TO`.
5. Check: `SELECT count(*) FROM events;`, `/readyz`, a dashboard sign-in.
6. Replay blobs are not in the dump: they stay in the bucket. The daily reconciliation will delete rows whose blob has disappeared
   and blobs without a row after 24 h; restoring a database older than the bucket will therefore produce orphan blobs deleted on the first pass.
   Only run the reconciliation after checking if the backup is very old.
7. Restore test every quarter (see the specification): restore into `sheeptrack_restore`, count the rows of the main tables.

Restoring a single organization is not tooled in v1 (backups are global).

## Organization deletion / support access

- Owners export and delete their organization in Organization, Data (deletion only on a multi-organization instance); the operator can also schedule a deletion in Administration, Organizations. These routes only accept the session of a signed-in owner (an API key gets a 403).
- Request: `POST /api/v1/organizations/:orgId/deletion` (owner); can be canceled (`DELETE`) until the grace period has elapsed. Do the export beforehand
  (`POST .../export`, list `GET .../exports`, download `GET .../exports/:id`): exports are deleted with the organization.
  `POST .../export` answers once the archive is written. A proxy that cuts long requests does not stop the export: the archive then shows up in the list.
  An export leaves out rows already past their project's retention (events, sessions, replay chunks, heatmaps, consent receipts), as the daily job would delete them. It reads page by page and holds no long transaction, so a big organization takes as long as it needs; it is not one snapshot.
  An archive is a copy: erasing a person or letting retention run later does not change an archive already made.
- Support access: an owner grants it in Organization, Contracts and privacy (`POST .../support-access`, 1 to 168 h), sees when it ends and can withdraw it there. The operator uses `POST /api/v1/operator/support/impersonate`.
  `GET /api/v1/me` returns `support: { expiresAt }` during a support session (the dashboard shows a banner). Withdrawing the access ends the session.

## Data processing agreement (hosted offer)

For an operator who hosts customers (`TENANCY_MODE=multi`). A self-hosted single-tenant instance has no publisher contract: nothing is shown.

**Files.** `dpa.fr.md`, `dpa.en.md` and `subprocessors.json`, read from `apps/server/legal/` (shipped in the image) or from `LEGAL_DIR`. They are read
on every request, so replacing a file is enough, no restart. Each Markdown file starts with a front matter:

```
---
version: "2027-01"
date: 2027-01-15
---
```

A version whose name contains `draft` or `brouillon` can be read, never accepted, and asks nothing of anyone. The two languages must hold the same
version. The files in the repository are drafts and name the publisher of the official hosted service: another operator must replace them with their
own contract.

**Publish.** Put the final files in place, check them in *Administration > Contracts* (versions, state), then turn on "Offer the agreement to
organizations" (off by default). From then on:

- an organization without any project must accept the agreement before its first one: `POST /api/v1/projects` answers 409 `dpa_required`;
- an organization that already has a project is never blocked: its owners see a banner. The optional deadline of *Administration > Contracts* is only shown there;
- the texts are public, without login: `/legal/dpa?lang=fr` and `/legal/subprocessors?lang=fr` (pages), `GET /api/v1/legal/dpa?lang=fr` and `GET /api/v1/legal/subprocessors` (JSON).

**New version.** Change the text, `version` and `date` in both languages. An organization stays bound by the version it accepted until an owner accepts the
new one. Changing the text without changing the version also asks for a new acceptance, since the SHA-256 differs: always change the version.
Changing `subprocessors.json` asks for nothing: tell the customers yourself, as the agreement says.

**What is recorded** (`dpa_acceptances`, one row per acceptance, never edited): the exact text and its SHA-256, version, language, time, account, organization
name, legal name, address, registration number, country, signatory. The audit log gets a `dpa.accept` entry without the text. Only an owner signed in to the
dashboard can accept: API keys and support sessions are refused. The accepting account receives the text by e-mail; a mail failure is logged and does not
cancel the acceptance. Owners and admins print the signed copy or download the exact text from the same tab, for every version. The rows are part of the organization export.

**After the organization is deleted**, its rows stay 5 years, then the 02:30 task purges them. No screen shows them. To find one, with the owner role of the database:

```sql
SELECT id, organization_name, legal_name, signatory_name, user_email, version, language, text_sha256, accepted_at, organization_deleted_at
FROM dpa_acceptances WHERE organization_name ILIKE '%acme%' ORDER BY accepted_at;
```

## PostgreSQL settings for analytics (NFR-05, details in docs/perf.md)

Measured values (12-core / 15 GB machine); adapt to the RAM: the gain mostly comes from parallel workers and the cache.

```
shared_buffers = 25% of RAM (2GB)           # cache for covering indexes and pageview_facts
effective_cache_size = 50-75% of RAM (8GB)
max_worker_processes = 24                   # default 8: too few, one analysis launches up to 4 queries of 4 workers
max_parallel_workers = 16                   # default 8
random_page_cost = 1.1                      # SSD
```

The application already sets `jit=off`, `work_mem=64MB`, `max_parallel_workers_per_gather=4` per analysis transaction (non-owner roles cannot
change server settings). With 2 to 4 cores, keep `max_parallel_workers` equal to the number of cores: more workers does not go faster.

- **Connection pool**: web analytics runs 4 queries in parallel, trends one per series (×2 with comparison). The Prisma pool (10 by default)
  is shared with normal queries; if dashboards display many widgets at once, increase it (`max` of the `pg` adapter).
- **VACUUM / visibility map**: *index-only scans* only avoid the heap on pages marked visible. Month partitions are insert-only;
  for autovacuum to mark them quickly: `ALTER TABLE events_YYYYMM SET (autovacuum_vacuum_insert_scale_factor = 0.02)` (or globally in `postgresql.conf`).
  After a bulk load: `VACUUM (ANALYZE) events; VACUUM (ANALYZE) pageview_facts;`.
- **Covering indexes on a large database**: `CREATE INDEX` on the partitioned table blocks writes while it builds. Before deploying the migration
  `20261101000000_analytics_perf`, build the indexes partition by partition without locking, with the same definitions and names as the migration:
  `CREATE INDEX CONCURRENTLY events_202610_cover ON events_202610 (project_id, name, ts) INCLUDE (organization_id, distinct_id, session_id, environment);`
  then `CREATE INDEX ... ON ONLY events (...)` and `ALTER INDEX ... ATTACH PARTITION`; the migration then finds equivalent indexes. The migration also fills
  `pageview_facts` from the existing events (one pass, write lock on `events` for the duration of the transaction).
- **Migration `20261210130000_issues_explorer_indexes`** (session filter, issue occurrences, issues by first seen): same procedure as the covering indexes above.
  Build per partition without locking, then attach to the parent indexes created with `ON ONLY`; the migration then finds them. Definitions:
  `CREATE INDEX CONCURRENTLY events_202612_session ON events_202612 (project_id, session_id, ts) WHERE session_id IS NOT NULL;` and
  `CREATE INDEX CONCURRENTLY events_202612_fingerprint ON events_202612 (project_id, (props ->> 'fingerprint'), ts) WHERE name = '$error';`
  (parent names: `events_project_id_session_id_ts_idx`, `events_error_fingerprint_idx`). The `issues` index is small: no special step.
- **Migration `20261209000000_utm_dimensions` (utm medium, term, content)**: `prisma migrate deploy` runs the file in a single transaction.
  Its `ALTER TABLE pageview_facts` takes an exclusive lock and holds it while `rebuild_pageview_facts()` rewrites every page view fact:
  ingestion batches that hold a `$pageview` / `$screen` wait during that time (the insert trigger writes into `pageview_facts`), and so do
  web analytics queries. On a small database, it is a matter of seconds; on a large one, deploy in a quiet window.
- **Migration `20261118200000_replay_workflow` (frustration score)**: `prisma migrate deploy` runs the file in a single transaction.
  Its `ALTER TABLE sessions` takes an exclusive lock (even when `IF NOT EXISTS` skips the columns) and holds it until the counters
  are backfilled: reads and writes on `sessions` (replay ingestion included) wait during that time. On a small database, it is a matter of seconds.
  On a large database, prepare the index in advance to take its build out of the transaction, then deploy in a maintenance window,
  with ingestion stopped, because the backfill stays under the lock:
  ```sql
  ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rage_clicks integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS dead_clicks integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS error_clicks integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS frustration_score integer NOT NULL DEFAULT 0;
  CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_project_id_frustration_score_id_idx ON sessions (project_id, frustration_score DESC, id DESC);
  ```
  An instance of the old version that is still ingesting during the deployment may record `$rageclick`/`$deadclick`/`$errorclick`
  events that the new ingestion does not count. The recomputation below works by assignment from the events: running it again does not count anything
  twice, but it would overwrite the increments made by ingestion while it runs. Run it with the owner role
  (`DATABASE_MIGRATE_URL`), **with ingestion stopped** (all instances, old and new). It starts over from all sessions, including
  those that have errors with no click at all:
  ```sql
  UPDATE sessions s SET rage_clicks = COALESCE(f.rage, 0), dead_clicks = COALESCE(f.dead, 0), error_clicks = COALESCE(f.ec, 0),
         frustration_score = LEAST(3::bigint * COALESCE(f.rage, 0) + COALESCE(f.dead, 0) + 4::bigint * COALESCE(f.ec, 0) + 2::bigint * s.error_count, 2147483647)::int
  FROM sessions s2
  LEFT JOIN (SELECT project_id, session_id, count(*) FILTER (WHERE name = '$rageclick')::int rage, count(*) FILTER (WHERE name = '$deadclick')::int dead,
                    count(*) FILTER (WHERE name = '$errorclick')::int ec
             FROM events WHERE session_id IS NOT NULL AND name IN ('$rageclick', '$deadclick', '$errorclick')
             GROUP BY project_id, session_id) f ON f.project_id = s2.project_id AND f.session_id = s2.id
  WHERE s.project_id = s2.project_id AND s.id = s2.id;
  ```
- **`pageview_facts`**: derived table, ~200 bytes per page view, deleted with the events (GDPR erasure, retention, organization purge). Repair:
  `SELECT rebuild_pageview_facts('<project_id>');` with the owner role (`DATABASE_MIGRATE_URL`). Without an argument: all projects.

## SCIM provisioning (module `scim`)

An organization on Okta or Microsoft Entra ID can have its members added, updated and removed by its identity provider
(SCIM 2.0, RFC 7643/7644). The code is in `ee/server/src/scim` (Enterprise).

**What the owner prepares in SheepTrack** (Organization > SSO / Provisioning):

1. Add and verify the company's e-mail domain (same section, "Domains"). SCIM only creates members whose address is on a
   verified domain of the organization, or people who are already members. Otherwise the provider gets a 400 that says so.
2. Under "Provisioning (SCIM)", copy the base URL (`<PUBLIC_URL>/scim/v2/<organization id>`) and create a token. The token
   (`stscim_…`) is shown once; only its hash is stored. Up to 10 active tokens per organization; revoking one takes effect at
   the next request. Admins see the section, only owners change it.
3. Optional: once the provider has pushed groups, pick a role for each one (viewer, member or admin) and a default role.

**Okta** (app integration with SCIM provisioning, or "SCIM 2.0 Test App (OAuth Bearer Token)" from the catalog):
- Provisioning > Integration: SCIM connector base URL = the base URL; unique identifier field for users = `userName`;
  actions = Push New Users, Push Profile Updates, Push Groups; authentication mode = HTTP Header, Authorization = the token.
- Provisioning > To App: turn on Create Users, Update User Attributes, Deactivate Users.
- Assignments: assign the people (or groups). Push Groups: push the groups you want to map to roles.

**Microsoft Entra ID** (Enterprise applications > New application > Create your own application, non-gallery):
- Provisioning > Provisioning mode Automatic; Tenant URL = the base URL; Secret token = the token; Test connection, then Save.
- Users and groups: assign the people and groups, then Start provisioning. Entra runs a cycle about every 40 minutes;
  "Provision on demand" pushes one person right away.

**What happens:**
- Creating a user creates the SheepTrack account if needed (no password: the person signs in through the organization's SSO,
  so set SSO up too) and adds the membership with the default role. An existing account is linked only if its e-mail address
  was verified; otherwise SCIM answers 409 until the person verifies it or accepts an invitation. The account's own e-mail is never changed by SCIM.
- `active: false` (Okta) or a DELETE (Entra, or "deprovision") ends the membership: access to the
  organization stops at the next request. Their sessions stay open, since the account may belong to other organizations. Their data (events, dashboards, audit entries) stays. Reactivating gives the membership back. A SCIM user that
  is inactive never keeps a membership, even one added by hand in the meantime.
- Roles: until a group has a role, SCIM leaves roles alone (people keep what was set by hand). Once one group has a role,
  each provisioned member gets the highest role among their groups, or the default role. Owners are never changed by SCIM,
  and a demotion revokes what the new role may no longer hold, as a change by hand does.
- The last owner is never removed: the request gets a 403 with a message saying to make someone else owner first.
- Seats (hosted Enterprise): a new member takes a seat, under the same lock as invitations. When all seats are taken the
  provider gets a 402 `All N paid seats … are taken` until seats are added in Organization > Plan.
- Every change is in the audit log (`scim.user.*`, `scim.group.*`, `scim.token.*`, `scim.settings`), and the last 25 show in
  the dashboard section.
- Limits: 20 requests per second per organization (burst 200), then 429 with `Retry-After`. Wrong tokens are limited per IP.

**Without the module** (licence over, subscription ended): every SCIM request answers 402 in the SCIM error format, members
already provisioned keep their access, and owners can still revoke tokens. Without `ee/` the SCIM routes answer 404.

## Removing or demoting a member

Access must not outlive the right to grant it, so what a person created is revoked when they leave or their role drops
(`apps/server/src/orgs/revocation.ts`, same transaction as the change, counts in the audit log entry):

| Created | Needs | Revoked when the role (in that project for keys and links) is below |
|---|---|---|
| API key | admin | admin |
| Project-wide share link | admin | admin |
| Replay share link | member | member |
| Pending invitation | admin (owner for an owner invitation) | admin; an owner invitation when below owner |

A per-project role override counts for keys and links of that project; invitations only follow the organization role.
Setting or removing an override re-checks the person. A removed member loses all of it. A raise never revokes anything,
and revoked keys and links are not restored by a later promotion.

## Custom roles (module `custom_roles`, Enterprise)

Code: `ee/server/src/custom-roles`; core side: `apps/server/src/auth/capabilities.ts`, `restrictions.service.ts` and the global guard.
Table `custom_roles` (RLS like the other tenant tables) and a nullable `custom_role_id` on `memberships` and `project_members`
(migration `20261217140000_custom_roles`).

- **What a role is**: a built-in base role (viewer, member or admin) minus capabilities: `view_replays`, `view_personal_data`,
  `export_data`, `manage_flags`, `manage_experiments`, `manage_cohorts`, `edit_dashboards`, `manage_issues`, `manage_project`,
  `manage_organization`. It never grants more than its base. At most 50 roles per organization; names are unique and cannot be a
  built-in role name. Owners never get one.
- **`manage_members` is always removed.** Someone who manages members could invite a second account of their own with a built-in
  role and get back everything their custom role took away. Member and role management stays with owners and admins without a
  custom role.
- **Where it applies**: on the organization (Organization > Members) or on one project (the "Role on this project" column, which
  replaces the organization role there, like a per-project role). Assigning sets the membership role to the custom role's base.
- **Every route declares what it needs** (`@Capability()` next to `@MinRole()`, or `@NoCapability()` when every member its role
  lets in may use it); the guard answers 403 `{ "error": "capability_required", "capability": "…", "message": "…" }` with a readable
  message. The lists are `apps/server/openapi/capabilities.txt` (core) and `ee/server/openapi/capabilities.txt` (commercial edition);
  `capabilities.e2e.ts` and the ee `custom-roles.e2e.ts` fail when a route changes without updating them (`UPDATE_OPENAPI=1` rewrites
  them). A tenant route with neither decorator fails `tenancy.e2e.ts`, which runs with the edition when it is built (as in CI), and
  the ee e2e: a new route never lets a restricted member through by default.
- **API keys and MCP**: a key acts with the role of the member who created it, read at each request: a custom role on that member
  (organization or project) restricts the key the same way, and MCP only offers the tools that role allows. Assigning a role revokes the
  keys, share links and invitations the member could no longer create (same rules as "Removing or demoting a member").
- **Personal data**: without `view_personal_data`, persons, raw events, live events, property values and cohort members are refused.
  Inside the routes that stay open, what names or singles out a person goes too:
  - analyses (REST, dashboard widgets, MCP): a breakdown or a property filter (global, on a series, a step or a retention start)
    answers 403 `capability_required` with `reason` `breakdown` or `property_filter`; correlation returns event items only, with
    `propertiesWithheld: true`. A dashboard widget refused this way comes back with `code: "capability_required"` and its `reason`,
    the others still run;
  - sessions: list and detail drop the user id, the entry address and event URLs lose their query string, events keep only the
    properties the player needs (an error keeps its message, console output goes); the `distinctId` filter is refused and the `url`
    filter matches the address without its query string;
  - error detail: the person id of each occurrence and session goes and only the path of the URL stays;
  - cohorts: a rule on person traits or on event properties is refused (the size would answer whether a value exists), and so is a
    fixed member list (create or replace); an analysis filtered by a cohort that singles people out (fixed list or rule on values)
    is refused with reason `cohort`, a cohort built on events only stays usable;
  - share links show sessions with their users and raw events to anyone holding them: creating one needs `view_personal_data`
    too, and a member who loses it loses their links.
  Without `view_replays`, sessions, replays, playlists and replay share links are refused.
- **When the module lapses** (subscription ends, licence expires): roles keep restricting the members who have one. Turning them off
  would quietly widen access without the organization owner seeing it. Creating, editing and assigning a custom role answer 402;
  reading, taking a role away and deleting a role (with a built-in replacement if it is in use) stay open, so an admin can always move
  people back to built-in roles.
- **Without the commercial edition** (`ee/` absent or `SHEEPTRACK_EE=off`): nothing can read a custom role, so a member who has one
  acts as a viewer without any capability (never as its base role), and the 403 message says so. Organization > Members shows
  "Custom role (unavailable)" next to them until an admin picks a built-in role.
- **Deleting a role in use** needs a replacement (`?replaceWith=viewer|member|admin|<role id>`); otherwise 409 `role_in_use` with the
  number of members and project assignments.
- Audit log actions: `custom_role.create`, `custom_role.update`, `custom_role.delete`, `member.custom_role`,
  `project.member.custom_role`.
- Other modules (SCIM) use `CustomRolesService.assign(orgId, actor, userId, roleId, projectId?)`.
 generated `/sitemap.xml` and `/robots.txt` (`FRONT_OFFICE=true`)

With `FRONT_OFFICE=true` the server serves the site build found in `SITE_DIR`. Two files are **not** served from the build but generated on each request, so they always match the instance:

- **`/sitemap.xml`**: one entry per `fr/**/index.html` and `en/**/index.html` of the build (error pages named `404` excluded). The URL is `PUBLIC_URL` (a path or trailing slashes are fine), not the one frozen when the site was built. `lastmod` is the `<lastmod>` of the page in the `sitemap.xml` shipped in the build; a page without a valid date there gets the modification time of its file, which every deploy changes. The `xhtml:link` alternates (`fr`, `en`, `x-default`) come from the `sitemap.xml` shipped in the build, which pairs the versions of a page. That file is optional: without it, or if it cannot be read, pages are dated by their file and listed without alternates (only the two home pages stay paired).
- **`/robots.txt`**: the build's file, with its `Sitemap:` lines replaced by `Sitemap: <PUBLIC_URL>/sitemap.xml`. If the build has no `robots.txt`, a permissive default is used.
- Both answer with `Cache-Control: public, max-age=3600`. Only `GET` and `HEAD` are served, and never on the replay player host (`PLAYER_ORIGIN`).
- The page list is computed at startup and kept for 60 seconds: a page added to or removed from `SITE_DIR` appears within a minute, no restart. `/llms.txt` lists the same pages, with the same 60 seconds.
- Each page has one address: `/FR/...`, `.../index.html` and repeated slashes answer a 301 to it, query string kept.

Because the instance URL is read at request time, moving to another domain only needs a new `PUBLIC_URL`; the site does not have to be rebuilt for the sitemap. The build still needs `fr/index.html`, `en/index.html`, `404.html` and `robots.txt` (see `SITE_FILES` in `apps/server/src/front-office.ts`).

## Logs and response headers

- Pages, scripts, styles, `/sitemap.xml`, `/robots.txt` and `/llms.txt` are sent in brotli or gzip when the client accepts it (from 1 KB). API, MCP, ingestion and live answers are never compressed by the server: compressing an answer that holds a secret next to request data can reveal the secret (BREACH). A handler opts in with `compressible(res)` (`apps/server/src/core/compress.ts`), only for bytes that are the same for every visitor.
- The dashboard page (`/login`, `/signup`, any route), `/player` and everything on `PLAYER_ORIGIN` carry `X-Robots-Tag: noindex`. Do not block them in `robots.txt`: a crawler that cannot fetch a page never sees the header. An address that is not a dashboard route gets the same page with status 404; the list of routes is `DASHBOARD_ROUTES` in `apps/server/src/dashboard-shell.ts`, and a test compares it with `app.routes.ts`.
- Every log line is filtered before it is written (`apps/server/src/core/redact.ts`): e-mail addresses, JWTs, `Bearer` credentials, `sk_`/`pk_` keys, secrets in query strings (`token`, `code`, `state`, `key`...), IPv4/IPv6 addresses and long random tokens are replaced by `[email]`, `[jwt]`, `[key]`, `[ip]`, `[token]` or `[redacted]`. Request logs hold the method, the path (no query string, share-link token masked) and the status, never headers or client IPs.
- Without `SMTP_URL` the mailer logs the subject and a masked recipient (`a***@example.com`). The body, which holds the reset and invite links, is printed only when `PUBLIC_URL` is plain http (local development), never on an https instance. The link of an invitation is then returned to the person who invites and shown once in the dashboard; the login pages say that no e-mail can be sent (`mailConfigured` in `GET /api/v1/auth/config`).
- Every response carries `Content-Security-Policy: frame-ancestors 'self'; base-uri 'self'; object-src 'none'` (the replay player has its own stricter policy), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb off) and, when `PUBLIC_URL` is https, `Strict-Transport-Security: max-age=15552000`.
