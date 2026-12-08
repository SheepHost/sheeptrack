# Next steps

## Status (2026-11-01)
Phases A to C are done and merged into main (server, SDK, dashboard, infra). Build, 49 server tests, 57 server e2e tests and 139 dashboard tests are green.

## Recently done
- API and MCP (branch `feat/api-mcp-system`): per-area scopes on private keys (`flags:write`, `analytics:read`… in addition to `read`/`write`, `apps/server/src/auth/scopes.ts`), per-key rate limit (`API_RATE_PER_SECOND`, `API_RATE_BURST`, `RateLimit-*` headers, 429 with `Retry-After`, `/mcp` separate), a public OpenAPI document limited to the 80 operations a key can reach (`/api/v1/openapi.json`, stable `operationId`s, snapshot `apps/server/openapi/operations.txt` checked by the e2e), MCP: tools `list_cohorts`, `list_dashboards`, `list_annotations`, `set_issue_status`, `create_annotation`, resources `sheeptrack://guide` and `sheeptrack://events`, prompts `weekly_digest`, `investigate_errors`, `review_funnel`. "Use the API" guide (fr/en), docs/api.md. `mcp_more_tools` migration: new tools are in the default for projects created afterwards, existing lists unchanged.
- AI session summaries (branch `feat/replay-ai-summaries`): `replay-ai` module that builds a compact, anonymized timeline of the session (pages, clicks with selector, fields touched without their value, errors, failed requests, rage clicks, dead or errored clicks, `console.warn`/`error`, idle periods, duration) and sends it to the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) with no tools at all (`tools: []`, `allowedTools: []`, every tool request refused except the structured output), a single turn, no settings or MCP read from disk, subprocess environment reduced to the key. Validated JSON output: summary, intent, outcome, friction points, reproduction steps, segments `{startMs, endMs, tone, label}`. Stored in `replay_ai_summaries` (RLS, deleted with the session), regenerable, limited per project (`REPLAY_AI_RATE_PER_HOUR`), `GET`/`POST /api/v1/projects/:id/sessions/:sid/ai-summary`, `not_configured` state when neither the organization (its own key) nor the instance (`ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, fallback) has a credential. Dashboard: "AI summary" block on the session page, green/red segments in the player bar (`segments` message). MCP: `summarize_session` tool, off by default. Errors: "View replay" link at the time of the error and affected sessions in the detail view.
  - **Personal data rule (AI)**: nothing sent to the model or returned through MCP may identify a person. No `distinct_id`, no email, no typed value, no properties of custom events (their name only), no query parameter or URL fragment, URL segments that look like an identifier replaced by `:id`, emails, numbers, tokens, UUIDs and IPs in messages replaced by placeholders (`apps/server/src/core/timeline.ts`, tested). Any new source sent to the model goes through these cleaning functions.
- Consent banner: picks up the site's font, colors and first button with no configuration, `--pt-*` CSS variables for the exact brand; floating "Manage my cookies" button after a choice (withdrawal at any time), replaced by any `data-pt-consent-open` element on the site. Documented in llms.txt, the Consent guide and a new agent prompt "Adapt the banner and allow withdrawal".
- Dashboard UX: sidebar in titled groups (Analyze, Behavior, Product) with Trends (`/trends`) as its own entry; Settings reduced to Project (+ Data retention), Installation, Keys, Consent, AI agents; per-project role in Organization > Members, My account in the user menu (old URLs redirected); period/env/version filters only on analysis views. Empty states that distinguish "never received" from "nothing for these filters", first event shown at installation, funnel and trend drafts restored, "Page view" + URL funnels and one-click links, a "Getting started" dashboard created with each project.
- Supply chain: `pnpm audit --prod` at zero (body-parser, multer, js-yaml, fast-uri overrides in `pnpm-workspace.yaml`), node and rustfs images pinned by digest, local and dev stack ports bound to `127.0.0.1`, the server refuses over https a `JWT_SECRET`/`ENCRYPTION_KEY` shorter than 32 characters or containing `change-me`, `SMTP_URL` documented as mandatory in `multi`.
- Hosted MCP server (`POST /mcp`, stateless Streamable HTTP, `@modelcontextprotocol/sdk`): authenticated by a project private key (`Authorization: Bearer sk_…`, same guard and same RLS isolation as the API), off by default, tools allowed per project (Settings > AI agents (MCP), `mcp_settings` migration). Read: overview, events, trends, funnel, retention, paths, errors, flags, experiments, install diagnostic. Write (`toggle_flag`, `set_flag_rollout`) behind the "Allow writes" switch and the `write` scope, recorded in the audit log under the key's name; production flags stay reserved for admins. Aggregated figures only (no identifiers, emails, targeting rules or replays), with one exception: free text entered by the team (cohort, dashboard and flag names, annotations) is returned as written, filtered only for identifier-like patterns (emails, UUIDs, long hex strings, tokens, long numbers, IPs); people's names and business identifiers are not recognized. And `summarize_session` (opt-in) returns content specific to one session. Rate limited per key. Creation of a dedicated key and ready-to-copy configurations for Claude Code, Cursor and Claude Desktop; "Connect an AI assistant (MCP)" guide.
- Guided first use: **Welcome** screen when the organization has no project (name + site address, normalized to an origin), Installation page in three numbered steps (allow the site with inline add, install by snippet or AI agent, verify) with "Nothing arriving?" and "What's next?". The redirect after project creation was cancelled by the automatic project selection (fixed, Playwright test).
- Empty states linked to their view's guide (slugs checked at compile time). Guides: getting started rewritten, new "Install with an AI agent" guide, subscription (Usage and plan), roles and hidden buttons; a false claim corrected ("empty origin list = everything accepted").
- Permissions: `GET /projects` returns the effective role per project (project override included); the dashboard hides the actions the role does not allow (creation, edit, deletion, sharing, consent reserved for admins). E2E sweep of all write routes (67) against a foreign organization and a viewer.
- Visual pass (22 views × light/dark × 1280/375 px, Playwright screenshots): `.page` grid, constrained cards and stacks (no more clipped content on mobile, Playwright test added), empty row of the support banner on short pages, tables (scroll shadows, label column that wraps, tighter cells on phones), `<details>` chevron, switches and action bars on mobile, Paths table titles, Sankey labels, themed selection/cursor/scrollbars/checkboxes, NG0203 error (Paths, Heatmaps), leftover English labels in French.
- `apps/server/scripts/seed-demo.mjs`: a realistic demo dataset through the public ingestion (sessions, funnel, errors, frustration, returning visitors).
- Web SDK: without the `environment` option (or `data-env`), the environment is the project's default (the server already applies it).
- Self-service billing (FR-ORG-14, branch `saas-iteration`): Stripe Checkout, customer portal, signed webhook that re-reads the subscription, free plan `DEFAULT_PLAN` at sign-up and when a subscription ends, "Subscription" card in Organization > Plan. Procedure in docs/ops.md.
- AI agent installation: `/llms.txt` (guide for agents, host filled in), `GET /i/v1/doctor?key=&origin=` (checks key, origin, consent, first event, with the fix), "Copy the prompt for your agent" button in Settings > Installation.
- "Allowed origins" help fixed: an empty list rejects all browsers (the text said to leave it empty in development).
- Replay timeline: `$errorclick` displayed (type "Error click", counted in the "frustration" filter).
- Login refused because SSO is enforced (403 `ssoRequired`): dedicated message instead of "Sign-ups are closed".
- `docs/install.md` §5 describes the automatic backup to S3 (04:15, 14 days).
- Dashboard ↔ server gaps closed: TOTP disabling, invitation resend, invitation link `/invitation/:token`, `/usage` with the `daily` series, OIDC linking, redirect after sign-up ("check your mailbox" step).
- FR-RPW-14: `$errorclick` event, marker in the player, `errorClick` filter on sessions, column in the frustration heatmaps (query folded into `analytics/sql/events.ts`).
- S3 reconciliation and streamed organization export (bounded memory).
- Analytics perf (NFR-05): covering indexes, `pageview_facts` table, rewritten queries; see docs/perf.md.
- Dashboard initial bundle under budget (i18n dictionaries loaded on demand).
- Built-in help: 25 guides fr/en, search, command palette, `?` shortcut, "?" link per view.
- Design pass: cards and tables without double borders, KPIs, chart, empty states, icon buttons, forms. Negative KPI bug fixed.

## In progress
- Logo: redrawn as a trail of two prints with tapered hooves (brand guide and script in `docs/brand/`) so it no longer looks like lungs; still to be tested with people (first-glance reading, 16 px favicon).

## To do

### GitHub integration, next steps
- GitHub Action that uploads source maps to SheepTrack on each build (wraps the CLI upload, with the release set to the tag or commit).
- Suspect commit behind an error: blame of the top in-app frame at the release ref, through the project's linked repo.

### Paid modules and license (plan 2)
- Done: key registry (`apps/server/src/modules/keys.ts`), offline Ed25519 license (`license.ts`, 14-day grace), `ModuleGate` + `@RequireModule(key)` (402 `module_required`), `ee/` loader (`ee-loader.ts`), `ai_replay` moved to `ee/server`, `sso` guard on the configuration, `GET /organizations/:orgId/modules`, `ee/tools/issue-license.mjs` tool.
- Wired to billing: the gate reads the Stripe subscription on the hosted offer and the license key elsewhere (docs/ops.md "Modules"). Single response: 402 `module_required`. `plan.features.sso = false` remains an operator switch (403).
- `extended_replay`: no feature. A hook to add in replay retention (`apps/server/src/retention`): beyond the base duration, `gate.assert(orgId, 'extended_replay')` or `@RequireModule` on the route that extends the duration.
- `s3_export`: no feature (sending data to the customer's S3 bucket). The existing organization export (`POST /organizations/:orgId/export`, GDPR, FR-ORG-12) is deliberately not behind this module: decision to confirm.
- `audit_log_advanced`: no feature. The base log (`GET /organizations/:orgId/audit`) stays free; to keep behind the module: export, advanced filters, long retention.
- Dashboard: without `ee/`, `GET|POST …/sessions/:id/ai-summary` answer 404; with `ee/` but without the module, 402 `{ error: 'module_required', module }`. The "AI summary" block must rely on `GET /organizations/:orgId/modules`.
- License public key: `LICENSE_PUBLIC_KEY` matches a signing key created on 2026-12-06, kept outside the repository by the vendor; to be backed up, and replaced (`--gen-key`) if it may have leaked.

### Review and verification
- Phase D: code review (`/code-review`), then apple-design on the dashboard, fixes.
- Visual pass, remaining: filled states of Flags, Experiments, Cohorts, Dashboards and Heatmaps (the demo dataset only creates events), replay player, command palette, modal sheets; the native role `select` in Organization to be replaced by `st-select`.
- Confirm in a real Chrome the page display delay (2 to 5 s observed in the built-in panel, probably caused by `requestAnimationFrame` throttling; to rule out).
- Narrow width (~390 px): fixed; the shell is constrained, horizontal overflow is removed and the navigation drawer stays inside the window. Covered by a Playwright test.
- Toolbar at ~800 px width: fixed; the period and environment selectors no longer overlap. Covered by a Playwright test.
- Perf measurements to confirm on the target hardware.

### Product
- AI agent, next: `npx @sheeptrack/setup` command (detection, diff, `--dry-run`, machine output), SDK error messages with the fix (missing key, rejected origin).
- Hosted billing with two plans, Premium and Enterprise (server and Organization > Plan page done, see docs/ops.md "Hosted offer: two plans"): remaining are the site's pricing page (`GET /billing/catalog`), the seat check on first SSO sign-in (`auth.controller.ts`, not covered by e2e), Stripe Tax (`automatic_tax`) to add when creating the Checkout, and locking the remaining module routes: only `sso` (configuration) and `ai_replay` are gated, not S3 export, extended replay or advanced audit log. The Stripe portal must not allow changing the quantity (otherwise a decrease would be refunded pro rata): configure it for cancellation and payment method only. Annual prices are not handled. Legacy per-project and per-module lines are read as Premium or Enterprise (`two_plans` migration).
- Billing, next: test with a real Stripe account (test mode) and the `stripe listen` CLI; public pricing page; usage-based billing of overages (today quotas block); VAT (Stripe Tax); payment failure emails (Stripe sends them if enabled). Existing organizations without a plan keep the default limits.
- SDK documentation: what exists covers installation (README of `packages/sdk-web` and `sdks/android`, help guides `installer-sdk-web`, `installer-android`, `identifier-utilisateurs`, `evenements-personnalises`, `consentement`) but not a full reference. To do: an exhaustive API reference for web and Android (every `init` option with defaults, each method with signature and example, `data-pt-*` attributes, consent categories and their effect), the list of reserved events and properties (`$pageview`, `$autocapture`, `$rageclick`, `$deadclick`, `$errorclick`, `$error`, `$identify`, `$scroll_depth`…), caps and limits (queue size, lengths, quotas), offline and page-close behavior, the `/i/v1` ingestion protocol format (batches, compression, ids, errors) for writing a third-party SDK or a server-side sender, per-framework recipes (Angular, React, Astro, Next, Vue, SSR), a migration guide from another tool, troubleshooting (nothing arrives: key, allowed origin, unpublished consent, ad blockers), and a check that the examples compile and the docs stay in sync with `index.ts`. The iOS SDK does not exist yet: to be decided.
- Public API, next: type the response bodies (`@ApiOkResponse`, or the Nest CLI's Swagger plugin); `Deprecation`/`Sunset` to be set the day a v2 ships (the policy is in docs/api.md, nothing enforces it yet); cursor pagination for lists that could grow (flags, cohorts) if clients hit it; a published TypeScript runtime client (today `openapi-typescript` only gives the types); the `export` scope has no route; scopes for share links and the project itself (today `read`/`write` only).
- Source map uploads: the 120 s timeout only cuts the body read; the S3 write and the database are not cancellable (a propagated cancellation would free the slot sooner).
- MCP, next: stdio bridge in `@sheeptrack/cli` (ruled out: Claude Code and Cursor speak HTTP, Claude Desktop goes through `mcp-remote`); dashboard and heatmap results through MCP (require an allow-list of property values, see the personal data rule); existing projects did not get `list_cohorts`, `list_dashboards`, `list_annotations` in their list.
- Perf: web analytics still at 2 to 2.5 s (p95 up to 3.6 s under load). Options: a per-session facts table, or ClickHouse (gate G2).
- Color accents per view (Cohorts, Dashboards, Paths, Heatmaps, Retention): decide to keep only one.
- Missing screens: per-person GDPR export and erasure, public key rotation, organization SSO configuration (DNS domains), list and revocation of share links (the `sessions.shareHint` text promises "project settings").
- Long `aria-label` for the toolbar's "Version" field (touches `shell.ts`).
- TOTP: disabling it does not invalidate other sessions (stateless JWT); no backup codes.
- `daily.flag_evaluations` is always 0 (monthly counter only); `daily` is recomputed on every request.
- Option: asset proxy for the player (external img-src/font-src).

### Test and dev tooling (in order of usefulness)
- Playwright browser tests in the repo: sign-up (with and without email verification), login with TOTP, logout then login again, invitation (new account and existing account), Overview rendering (KPIs), help. Reference screenshots in light and dark to catch visual regressions. The sign-up and negative KPI bugs were only found by hand.
- Measurements in a real Chrome (Claude in Chrome extension connected): the built-in panel slows down `requestAnimationFrame`, animations look frozen there and the 2 to 5 s display delay cannot be verified.
- Mailpit (email catcher) in `deploy/docker-compose.dev.yml` with a dev `SMTP_URL`: today no email is sent and the verification link has to be read from the server logs. It would allow testing sign-up, invitation and resend like a user.
- A test OIDC provider (Keycloak or equivalent) in the dev compose, to verify OIDC linking, TOTP after OIDC and organization SSO other than through mocks.
- Seed script: `seed-demo.mjs` covers events; flags, experiments, cohorts, dashboards, replays and known test accounts remain.
- Automated accessibility (axe) in the Playwright tests: the dashboard aims for WCAG without continuous checking.
- CI and review: authorize the GitHub connector, set up the remote and CI (build, tests, e2e, SDK size, licenses); set the SonarQube project key (`.sonarlint/connectedMode.json` or `sonar-project.properties`) for quality and security analysis.
- Agents: a permission rule for `git worktree remove` / `git branch -d` (refused by the classifier during cleanup); worktree branch merges to automate; agent worktrees can disappear on a usage cutoff (agents had to recreate their branches) and `pnpm --filter` refuses to run in a worktree whose `node_modules` is a symlink.

### Server and operations
- Android SDK: `release = 1.0(1)` is rejected by the sourcemap upload (`safeRelease`); Android deobfuscation cannot work as is (the curl in the Android README would fail too).
- `retention.service` and `purge.service` load all projects.
- Exports (organization and per person) read page by page, each page in its own transaction: they are not one snapshot (a row written during the export may or may not be in it). An archive already stored in S3 (`exports/`) keeps what it held until the organization is deleted: it is not rewritten by later retention or erasure (decision: expiry of stored exports).
- `analytics_perf` and `replay_chunks_s3_key_idx` migrations: write lock while the indexes are created; on a large database, create the indexes with `CONCURRENTLY` beforehand (procedure in docs/ops.md, untested).
- The `pageview_facts` triggers are on the ingestion path (measured overhead ≈ 1.2 ms per batch of 100): to monitor. Paths and web analytics open up to 4 connections per call: watch the pool.
- Analyses are POSTs: the leak test (GET only) does not cover them; isolation is verified in analytics.e2e.
- OIDC flows (linking, TOTP success after OIDC) not verified with a real provider.

### Documentation
- Help guides written from the code, not tested in real conditions: needs a review by someone installing the tool for the first time. `npm install @sheeptrack/web`: check that the package is published. Quoted caps (20 `$error`, 100 `$console`, …) re-read in the code, never measured.

### Local cleanup
- Remaining `worktree-agent-*` worktrees and branches (including `agent-a0cbf…`), docker containers `sheeptrack-dev-*` and `sheeptrack-perf-pg-*`, test server on port 3000.
- Test accounts in the dev database: `bug2@example.com`, `design@dev.test`, `demo@sheeptrack.local` (credentials in `.dev-login.txt`, not versioned); "Boutique démo" project and its 739 events.
