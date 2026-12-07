---
title: 'Per-project GitHub integration'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: 'b97e0063e8cd4d7e981c86f49c55c1f065ebeff7'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** A project's errors live only in SheepTrack; teams track work in GitHub and copy errors by hand.

**Approach:** Link each project to one GitHub repo (owner/repo + fine-grained token). Errors become GitHub issues (button or automatic), states stay in sync both ways (outgoing by a background job, incoming by a per-project GitHub webhook), stack frames link to the code, GitHub releases become chart annotations, and the project chip shows the repo with shortcuts.

**Success signal:** On a linked project, an error reaching the threshold opens one GitHub issue; closing it on GitHub resolves the error; a regression reopens it; a published release shows on the charts.

## Boundaries & Constraints

**Always:**
- Free, in the AGPL core (no module gate). Works with GitHub Enterprise through `GITHUB_API_URL` (default `https://api.github.com`); every browser link is built from the repo's `html_url` returned by GitHub, never a hardcoded `github.com`.
- Incoming changes arrive by webhook only (decided): `POST /api/v1/github/webhook/:projectId`, HMAC-SHA256 `X-Hub-Signature-256` over the raw body with a per-project secret, timing-safe compare; JSON and form-encoded (`payload=`) bodies both accepted; `ping` → 204 and recorded. Unknown project, no link or bad signature → 401 with no detail. Only bad signatures count toward a per-IP limit, so valid deliveries are never dropped.
- Created issues carry the `sheeptrack` label (created on connect, ignored if it exists) and a hidden `<!-- sheeptrack:issue:<id> -->` marker.
- Token and webhook secret encrypted with `core/crypto.ts`; the token never leaves the server (hint = last 4 chars). Only admins read the webhook secret.
- Never two GitHub issues for one SheepTrack issue: an atomic claim on the issue row before any GitHub call.
- Text sent to GitHub (title, message, stack) goes through `redact()`; no distinct id, no person data. Body ≤ 60 000 chars. The settings page warns when the repo is public.
- GitHub calls never run inside the ingest transaction or on the ingest path.
- Every connect, disconnect and webhook-driven status change is audited.

**Never:** GitHub App / OAuth; creating the webhook through the API (manual setup with URL + secret shown); GitHub Action for sourcemaps or suspect commits (noted in `deferred-work.md`); changing the MCP `issueView` whitelist.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| R1 | Connect | admin saves repo + token | repo checked with GitHub, link saved, last 20 published releases imported as annotations | bad token/repo → 400 with a readable reason, nothing saved |
| R2 | Manual create | member clicks on an issue without GitHub issue | GitHub issue created, number/url stored and shown | already linked → return existing; GitHub error → 502 readable, claim released |
| R3 | Auto create | auto on, issue open/regressed, count ≥ threshold, last seen after auto was turned on | job creates one GitHub issue (≤ 10 per project per run) | old issues before activation never flood |
| R4 | Regression | issue regressed, GitHub state closed | job reopens with a comment naming the version | — |
| R5 | Resolved/ignored in SheepTrack | GitHub state open | job closes with a comment | — |
| R6 | Webhook closed / reopened | signed `issues` event | SheepTrack issue resolved (resolvedVersion = lastVersion) / reopened; own echoes are no-ops | unknown issue number → 204 |
| R7 | Webhook release | `release` published | annotation `Release <tag>`, deduplicated | drafts ignored |
| R8 | Bad token later | GitHub 401/403/404 | link `lastError` set, project skipped 10 min | 429/rate limit → pause until reset; 5xx → retry next run |
| R9 | GitHub issue deleted | update returns 404/410 and the repo still answers | issue marked `gone`: never auto-recreated, the manual button works again | repo gone → treated as R8 |
| R10 | Repo changed | admin saves another repo | GitHub fields cleared on every issue of the project and `githubAutoSince` reset to now | — |
| R11 | Stack link | resolved frame `at f (webpack://app/src/a.ts:12:3)`, release `1.4.0` | link `<html_url>/blob/<tagPrefix>1.4.0/<sourceRoot>src/a.ts#L12`; sha release used as is | node_modules, http(s) sources, no release → plain text |
| R12 | Crash after create | stale `pending` claim (> 5 min) | before creating again, recent `sheeptrack`-labelled issues are scanned for the marker and reused | — |

</frozen-after-approval>

## Code Map

- `apps/server/prisma/schema.prisma` + new migration -- Project gets `githubRepo`, `githubHtmlUrl`, `githubSourceRoot` (default ''), `githubTagPrefix` (default ''), `githubAutoIssues` (false), `githubAutoThreshold` (10), `githubAutoSince`. New RLS table `github_links` (project_id PK, organization_id, token_enc, token_hint, webhook_secret_enc, repo_private, last_error, paused_until, last_webhook_at). Issue gets `githubIssueNumber`, `githubIssueUrl`, `githubState` (pending|open|closed|gone), `githubClaimedAt`. Annotation gets `source`, `externalId`, unique (project_id, external_id). RLS pattern: `migrations/20261118300000_replay_ai_summaries`.
- `apps/server/src/core/crypto.ts` -- `encrypt`/`decrypt`/`randomToken`, reuse.
- `apps/server/src/billing/stripe.ts:41` `verifyStripeSignature` and `src/app.ts:68` raw-body mount -- model for the webhook.
- `apps/server/src/core/rate-limiter.ts`, `src/mcp/mcp.controller.ts:39` -- self rate-limit on a public route.
- `apps/server/src/core/lock.ts` `runLocked`; `src/retention/retention.service.ts` -- cron over `project.findMany` then `withOrg`.
- `apps/server/src/issues/issues.service.ts:124` `setStatus` -- status/resolvedVersion rule to reuse for webhook updates.
- `apps/server/src/dashboards/dashboards.service.ts:65` -- annotations.
- `apps/server/src/core/timeline.ts:36` `redact`.
- `apps/server/src/config.ts` -- `publicUrl` for links back, add `githubApiUrl`.
- `apps/server/src/openapi/summaries.ts` -- summaries for new routes.
- `apps/dashboard/src/app/features/settings/settings-project.page.ts` -- add GitHub section (admin only).
- `apps/dashboard/src/app/shell/shell.ts:65` -- GitHub chipbtn + `.menu-pop` popover after the project select.
- `apps/dashboard/src/app/features/errors/error-detail.page.ts:40,59` -- button/link and linked stack.
- `apps/dashboard/src/app/core/models.ts:23`, `core/api-observe.ts`, `features/settings/settings.api.ts` -- types and calls.
- `apps/dashboard/src/i18n/{en,fr}.json` -- keys (parity spec).

## Tasks & Acceptance

**Execution:**
- [x] `apps/server/prisma/schema.prisma`, `prisma/migrations/20261208000000_github_integration/migration.sql` -- columns and table above, RLS on `github_links`, regenerate client.
- [x] `apps/server/src/github/github.client.ts` -- small fetch client (timeout 15 s, typed `GithubError` with status and reset time): getRepo, createIssue, updateIssue, comment, listReleases.
- [x] `apps/server/src/github/github.lib.ts` -- pure: signature check, issue title/body builder, wanted GitHub state from status, release → annotation text.
- [x] `apps/server/src/github/github.service.ts` -- connect/disconnect/read config, claim + create issue, webhook handling, `@Interval(30s)` reconciler under `runLocked`.
- [x] `apps/server/src/github/github.controller.ts`, `github.module.ts`, `app.module.ts`, `app.ts` -- routes `GET/PUT/DELETE /projects/:projectId/github` (admin), `POST /projects/:projectId/issues/:issueId/github` (errors write), public webhook with raw body.
- [x] `apps/server/src/github/*.test.ts`, `src/e2e/github.e2e.ts` -- unit tests for the lib; e2e against a fake GitHub server for R1–R10.
- [x] `apps/dashboard/...` -- settings section, chip popover, error detail button/link, `githubFrameLinks` in `errors.logic.ts` with spec (R11), i18n FR/EN.

**Acceptance Criteria:**
- WHEN a viewer loads the projects list, the system shall return the repo but never the token or secret.
- WHEN a webhook arrives without a valid signature, the system shall change nothing.
- WHEN the project has no GitHub repo, the system shall show no GitHub control anywhere.

## Review Triage Log

Pass 1 (quick lens + extra security review): 15 findings → high 0, medium 9, low 5, false 0, maybe-false 0; 1 low rejected. All routed to patch (fixes are local; the repo-id column lands in the not-yet-shipped migration, so no loopback).

| # | Verdict | Route | Evidence / action |
|---|---------|-------|-------------------|
| Q1+S2 | medium | patch | `createLinked` catch resets the claim on any non-0 error, also on 5xx, unparseable 2xx and a failed marker scan → next run creates again. Keep the claim unless the create itself got a definite 4xx. |
| S2b | low | reject | Marker scan reads 100 labelled issues; >100 created in the 5-min window on one repo is unlikely and the fix (paging) adds complexity. |
| Q2 | medium | patch | `fenced()` grows with backtick runs after `room` is computed; 70k backticks → ~179k body → 422. Collapse backtick runs before fencing. |
| Q3 | medium | patch | One issue GitHub refuses (non-project error) aborts the per-project loop each run; continue past per-issue errors. |
| Q4+S8 | medium | patch | `LONG_RUN` cuts before EMAIL/TOKEN so a cut e-mail/JWT leaks partly; replace the whole long run by a placeholder instead. |
| Q5 | low | patch | `github.autoHelp` says "first seen", code uses last seen; fix the text (FR/EN). |
| Q6 | low | patch | Drafts count in `per_page=20`; fetch more and keep 20 published. |
| Q7 | medium | patch | Webhook compares `full_name`; a rename/transfer silently drops every delivery. Store the repo id at connect, match on it, refresh name/URL. |
| Q8 | low | patch | All-digit release (CalVer, build number) taken for a sha → tag prefix skipped. Require a hex letter unless 40 chars. |
| S1 | medium | patch | Sync run keeps the old repo/token after a repo change or disconnect; re-check repo + link inside the claim transaction. |
| S3 | medium | patch | Client-supplied release `../../..` makes the stack link leave the repo; refuse refs with `.`/`..` segments. |
| S4 | medium | patch | `githubFrameLinks` throws on a non-string release/stack (public ingest) → detail page breaks; typeof guards. |
| S5 | low | patch | Support (read-only) sessions can read the webhook secret and forge deliveries later; return no secret to a support principal. |
| S6 | medium | patch | Repo change without a new token reuses the stored token on any repo it reaches; require the token when the repo changes (server + form). |
| S7 | low | patch | Bad-signature limit applies after the DB/HMAC work and the raw body is 5 MB; refuse throttled IPs before any work and lower the limit to 1 MB. |

## Design Notes

Project also stores `githubHtmlUrl` (from `getRepo`). Webhook-driven status changes run in `withOrg(project.organizationId)` (no request tenant on a public route). GitHub 403 with `x-ratelimit-remaining: 0` or `retry-after` is a rate limit (pause), otherwise a permission error (`lastError`). `PATCH /projects/:id` must not accept the `github*` columns (only the GitHub routes write them). `github_links` cascades on project delete, gets app-role grants like other tables, and is not in the GDPR export (secrets).

Outgoing sync is a state reconciliation, so it retries itself and ignores webhook echoes: wanted = status in (open, regressed) ? open : closed; act only when `githubState` (what we last pushed or received) differs. Claim: `UPDATE issues SET github_state='pending', github_claimed_at=now() WHERE id=$1 AND (github_state IS NULL OR (github_state='pending' AND github_claimed_at < now()-interval '5 minutes')) RETURNING id`; on failure reset to NULL. Non-secret settings live on `projects` (no RLS, already returned to the dashboard, read by the cron); secrets and sync state live in the RLS table.

## Verification

**Commands:**
- `pnpm --filter @sheeptrack/server test` -- expected: pass
- `pnpm --filter @sheeptrack/server test:e2e` -- expected: pass (Postgres up)
- `pnpm --filter @sheeptrack/dashboard test` -- expected: pass
- `pnpm lint` (if present) and dashboard build -- expected: pass

**Manual checks:** in the browser, connect a repo (fake GitHub), create an issue from an error, see the chip popover and stack links.
