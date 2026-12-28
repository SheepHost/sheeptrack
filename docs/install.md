# Installing on Dokploy

Goal: a working `https://analytics.example.com` instance in under 15 minutes.
Without Dokploy, on a plain server with Docker, follow [self-hosting.md](self-hosting.md) instead. It also gives the memory and disk to plan for.
Reference: the "Deployment and operations" section of [specification.md](specification.md) and SEC-12.

## 1. Object storage (O5)

In RustFS (S3):

1. Create a dedicated bucket, for example `sheeptrack`.
2. Create a credential limited to that bucket (read, write, delete, list).
3. Enable server-side encryption (SSE) on the bucket.
4. Note the endpoint, region, access key and secret key.

## 2. Secrets

Generate the secrets (alphanumeric for passwords, since they end up in a URL):

```bash
openssl rand -hex 32   # POSTGRES_PASSWORD
openssl rand -hex 32   # APP_DB_PASSWORD
openssl rand -hex 32   # BACKUP_DB_PASSWORD (optional, recommended)
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # ENCRYPTION_KEY (never change it afterwards: it encrypts the TOTP/SSO secrets)
```

## 3. Dokploy project

1. Create a "Compose" service from this repository with **Compose Path = `./deploy/docker-compose.yml`**. The `docker-compose.yml` at the repo root is the local stack: it publishes port 3000 on `127.0.0.1` with dev secrets and fails on Dokploy (`port is already allocated`). The production compose publishes no port: Traefik reaches the app through `dokploy-network`. Dokploy builds the image from the repository.
2. Set the Dokploy environment variables (full template: `deploy/.env.example`):

| Variable | Required | Purpose |
|---|---|---|
| `POSTGRES_PASSWORD` | yes | password of the `postgres` superuser (startup migrations only: the server process does not receive it) |
| `APP_DB_PASSWORD` | yes | password of the `sheeptrack_app` role (application, RLS) |
| `BACKUP_DB_PASSWORD` | no (recommended) | password of the `sheeptrack_backup` role (read-only, used by the daily `pg_dump`; it reads the SheepTrack database only). Created and synced at startup. When set, the server process runs without the owner credentials; when unset, the backup keeps using the owner connection as before, so an existing install still starts |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | yes | object storage |
| `PUBLIC_URL` | yes | public URL of the instance, e.g. `https://analytics.example.com` |
| `S3_BUCKET`, `S3_REGION` | no | default to `sheeptrack`, `us-east-1` |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY` | no | where the daily database dumps go, see section 5. Default: the live bucket under `backups/` |
| `JWT_SECRET`, `ENCRYPTION_KEY` | yes | sessions and secret encryption; with an https `PUBLIC_URL`, the server refuses to start if either is shorter than 32 characters or contains `change-me` |
| `TRUST_PROXY` | **yes** (production compose) | Unset or empty (the server's default): `X-Forwarded-For` is ignored and the proxy's own address is taken as the client. Set it to the IP of the Traefik container only (`docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik`). Never a whole subnet: any container on the network could then spoof the client IP via `X-Forwarded-For`. |
| `PLAYER_ORIGIN` | no | absolute URL of a **second domain** serving the same app (e.g. `https://player.analytics.example.com`). Without it, the replay stays blank (see below). |
| `TENANCY_MODE` | no | `single` (default) or `multi` |
| `SIGNUP_ENABLED` | no | open sign-up, `multi` only |
| `SMTP_URL`, `SMTP_FROM` | no (**yes** in `multi`) | invitation, verification and password-reset emails ("Forgot your password?"). In `multi`, email verification is on by default: without SMTP, new accounts never receive their link (the logs hold only the subject and a masked recipient; the message itself is printed there only while `PUBLIC_URL` is plain http). In `single`, you can do without: the link of an invitation is then shown once to the person who invites, to pass on by hand, but a forgotten password cannot be reset by e-mail |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | no | SSO of the whole instance (any OpenID Connect provider). Redirect URI to declare there: `<PUBLIC_URL>/api/v1/auth/oidc/callback`. For Google, follow [google-sign-in.md](google-sign-in.md) |
| `CONSENT_LOG_RETENTION_DAYS`, `LOG_LEVEL` | no | default to 395 and `info` |
| `EXPORT_CONCURRENCY` | no | data exports running at the same time (default 2); each holds a database connection for up to 10 minutes |
| `AUDIT_LOG_RETENTION_DAYS`, `AUDIT_LOG_ADVANCED_RETENTION_DAYS` | no | days the audit log is kept: 365 for everyone, 1825 for organizations with the `audit_log_advanced` module. `0` keeps entries forever |
| `OPERATOR_EMAILS` | no | instance operators (plans, organizations, support); verified email required |
| `LEGAL_DIR` | no | `multi` mode: folder of the contract texts (`dpa.fr.md`, `dpa.en.md`, `subprocessors.json`), default: the drafts shipped with the server. Mount your own files there. See docs/ops.md "Data processing agreement" |
| `METRICS_TOKEN` | no | Bearer token for `/metrics`; empty = internal network only |
| `REQUIRE_EMAIL_VERIFICATION`, `SIGNUP_RATE_PER_HOUR`, `ORG_DELETION_GRACE_DAYS`, `DEFAULT_PLAN` | no | `multi` mode: default to `true`, 5, 14, no plan |
| `ANTHROPIC_API_KEY` | no | AI session summaries (module `ai_replay`): one Anthropic key for the whole instance (Claude Console). Empty = the summary tab says "not configured". The monthly limit per organization is set in *Administration > AI summaries*. `ANTHROPIC_BASE_URL` only for a gateway or proxy. See docs/ops.md "AI session summaries" |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | no | self-service billing (both or neither), webhook `POST /api/v1/billing/webhook` |
| `GITHUB_API_URL` | no | GitHub API of the per-project integration (*Settings > Project > GitHub*), defaults to `https://api.github.com`; GitHub Enterprise Server: `https://<host>/api/v3`. Webhook to add in the repository: `POST /api/v1/github/webhook/<project id>` |
| `API_RATE_PER_SECOND`, `API_RATE_BURST` | no | REST API limit per private `sk_…` key (defaults: 10 requests per second, burst of 50); the MCP has its own limit. `API_UPLOAD_RATE_PER_SECOND`, `API_UPLOAD_RATE_BURST`: separate bucket for source map uploads (50 and 500); `SOURCEMAP_UPLOAD_CONCURRENCY`, `SOURCEMAP_UPLOAD_PER_KEY`, `SOURCEMAP_UPLOAD_TIMEOUT_MS`: source map uploads processed at the same time (8, at most 4 per key; each keeps its file in memory, up to 50 MB) and the delay (120 s) after which a too-slow upload is cut off |

3. Check that the `dokploy-network` network exists (created by Dokploy).
4. In the compose's Domains tab in Dokploy: add `analytics.example.com` (service `app`, port 3000, HTTPS disabled in Dokploy when TLS is terminated by a reverse proxy in front of Traefik). No Traefik labels in the compose.

### Replay (SEC-07): player domain

The player replays the recorded DOM inside an internal iframe; Chrome only gives it access if the player is NOT in an opaque origin. `allow-same-origin` + `allow-scripts` on the same origin as the dashboard is forbidden (the recorded content could read the cookies), so:

1. Create a second domain (e.g. `player.analytics.example.com`) pointing to the same container: same setup in Dokploy's Domains tab, plus the certificate on the side of whatever terminates TLS.
2. Set `PLAYER_ORIGIN=https://player.analytics.example.com`. The server refuses to start if it is the same origin as `PUBLIC_URL`.
3. Never set a `Domain=` cookie on the parent domain; do not log in to the dashboard through this second domain.

Without `PLAYER_ORIGIN`: the iframe uses `sandbox="allow-scripts"` alone, which is safe but leaves the replay empty. In dev, use `http://127.0.0.1:3000` when the dashboard is open on `http://localhost:3000` (separate cookies).

### Replay: canvas and iframes (project settings, off by default)

These options do not widen any sandbox: the player's internal iframe stays `allow-same-origin` without `allow-scripts` (details and analysis in [replay-canvas.md](replay-canvas.md)).

- **Record canvases** (`settings.replay.canvas`): WebP images, 2 per second, quality 0.4. Expect 40 to 120 KB/s for a full-screen animated canvas. The player only accepts validated WebP/PNG/JPEG images (no SVG). rrweb creates a worker from a `blob:` URL: if the site's CSP forbids it (`worker-src`), the replay continues without the canvas.
- **Record iframes from other origins** (`settings.replay.cross_origin_iframes` + `iframe_parent_origins`): a different domain, but also a different port or protocol on the same host. The SDK must also be loaded in the iframe's page, with the same key, and the iframe's origin must be listed in the project's Allowed origins (the parent pages list only governs event forwarding). rrweb sends the events there to the parent page with `postMessage(…, '*')`; the iframe's SDK does so only if the parent's origin, read from `location.ancestorOrigins`, is in `iframe_parent_origins`. Without `ancestorOrigins` (Firefox) or outside the list, the iframe records its own session. Limitation: after a long jump in the replay, the player restarts from the parent page's last full snapshot; the iframe stays empty until its own next snapshot (2 minutes at most). Also add a restrictive `frame-ancestors` on the iframe's page.
- Same-origin iframes are always recorded, with no option needed.

## 4. First start

1. Deploy. The `app` container runs the migrations (PostgreSQL lock) and then the server.
2. Check: `https://analytics.example.com/healthz` returns OK; `/readyz` checks the database and S3.
3. Claim the instance: create the first account right away (next section).
4. Create the first project, set its allowed origins, then copy the snippet from the install screen.

### Claiming the instance: the first account

Nothing authenticates the person who creates the first account, so whoever completes the sign-up first owns the instance. Create it yourself as soon as the app answers on its public URL, before you share the address.

**`single` mode (default)**

- The sign-up form is open only while the database has no user. The login page shows it, and `GET /api/v1/auth/config` returns `signupAllowed: true`.
- The first sign-up creates the user, an organization and an `owner` membership in one transaction. The address is marked as verified at once, so no e-mail is needed. `SIGNUP_ENABLED` has no effect in this mode.
- Sign-ups are serialized by a database lock: if two requests arrive together, one succeeds and the other gets `403 Sign-up is closed`.
- After that, sign-up is closed for good. Other people join through an invitation. With `OIDC_*` set, an SSO login that matches no account is refused with "ask for an invitation"; the very first SSO login on an empty instance (with a verified e-mail from the identity provider) creates the owner the same way.
- If someone else claimed the instance before you, there is no in-app way to take it back: delete the database volume and redeploy, or restore a backup.

**`multi` mode**

- Sign-up is closed unless `SIGNUP_ENABLED=true` (the default is `false`), so with the defaults nobody can create any account, the first one included. Set `SIGNUP_ENABLED=true`, redeploy, create your account, then decide whether to keep sign-up open.
- Every sign-up creates its own organization, with the new user as owner. Sign-ups are limited per IP address (`SIGNUP_RATE_PER_HOUR`) and throwaway e-mail domains are refused.
- With `REQUIRE_EMAIL_VERIFICATION=true` (the default) the account cannot sign in until the e-mail link is clicked, so configure `SMTP_URL` first. On an https instance the link is not written to the logs.
- To get the operator screens (plans, organizations, support), put your address in `OPERATOR_EMAILS`. It only counts once the e-mail is verified.

## 5. Backup and restore

The server runs its own daily backup at 04:15: `pg_dump` (custom format, compressed) uploaded to S3 under `backups/`, with 14 days of retention (older dumps are deleted). `DATABASE_BACKUP_URL` should be set (role `sheeptrack_backup`: read-only, bypasses RLS, cannot write; the production compose sets it when `BACKUP_DB_PASSWORD` is set), otherwise the backup falls back to `DATABASE_MIGRATE_URL` if present and is skipped if neither is set and a warning is written to the logs. The dump is held in memory before upload: on a very large database, plan for the matching amount of RAM.

Keep the dumps apart from the live data: create a second bucket, ideally with its own access keys, and set `BACKUP_S3_BUCKET` (plus `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY` together; `BACKUP_S3_ENDPOINT` and `BACKUP_S3_REGION` default to the live ones). Without `BACKUP_S3_BUCKET`, the dumps go to the live bucket and a warning is logged on the first backup after each start. The backup keys need to write, list and delete in their bucket only.

Manual backup (before an update, for example):

```bash
docker exec <db-container> pg_dump -U postgres -Fc sheeptrack > sheeptrack-$(date +%F).dump
```

Replay blobs live in the S3 bucket: back them up with the same policy (RPO 24 h, RTO 2 h).

Restore (to be tested every quarter). Stop the app first, then restore into an empty database: `pg_restore --clean` over the live one fails on the objects that depend on each other.

```bash
docker stop <app-container>
docker exec <db-container> dropdb -U postgres --force sheeptrack
docker exec <db-container> createdb -U postgres sheeptrack
docker exec -i <db-container> pg_restore -U postgres -d sheeptrack --exit-on-error < sheeptrack-YYYY-MM-DD.dump
docker start <app-container>
```

This replaces the current data: keep a dump of it first. At startup the app applies the missing migrations and sets the passwords of its roles again. On a new PostgreSQL server, create the roles first (docs/ops.md "Restoring a backup").

## 5 bis. Paid modules and license key

The whole core is free and open: analytics, replay, flags, experiments, cohorts, dashboards, API, MCP, SDKs. The modules below are paid.

| Module | What it enables |
|---|---|
| `ai_replay` | AI session summaries on the session page and through the MCP tool `summarize_session` (commercial edition). Needs `ANTHROPIC_API_KEY` on the instance; monthly limit per organization in *Administration > AI summaries* (default 500). See docs/ops.md "AI session summaries" |
| `sso` | Per-organization OIDC SSO: configuration, verified domains, enforcement and sign-in (code in `ee/`, commercial edition, absent from an AGPL instance). The instance-wide `OIDC_ISSUER` sign-in is core and free. If the module lapses, SSO sign-in and enforcement stay on and only setup changes are refused; if the code is absent (no `ee/`, `SHEEPTRACK_EE=off`), password login comes back (docs/ops.md "Modules") |
| `s3_export` | Daily export of the organization's events (and optionally sessions) to its own S3-compatible bucket (code in `ee/`, see docs/ops.md "S3 export") |
| `audit_log_advanced` | Audit log filters, CSV/NDJSON export and a longer retention (commercial edition) |
| `live_replay` | Follow a visit while it happens, a few seconds behind (code in `ee/`, see docs/ops.md "Modules"). Without it, sessions in progress keep their "Live" badge and open as plain replays |
| `extended_replay` | Per-project replay retention from 91 to 730 days (the base maximum is 90). Without the module the base duration applies |
| `alerts` | Alerts on a metric or on new errors, by e-mail, Slack or webhook (code in `ee/`, see docs/ops.md "Alerts") |
| `scheduled_reports` | A dashboard sent by e-mail every week or every month (code in `ee/`, needs `SMTP_URL`, see docs/ops.md "Scheduled reports") |
| `custom_roles` | Roles with chosen permissions, per organization or per project (code in `ee/`, see docs/ops.md "Custom roles") |
| `scim` | SCIM 2.0 provisioning of members and groups from Okta or Microsoft Entra ID (code in `ee/`, see docs/ops.md "SCIM provisioning"). Without the module, SCIM requests are refused and members already provisioned stay |
| `custom_domain` | The SDK sends to a subdomain of the customer's site (`stats.client.com`, CNAME to the instance), so ad blockers drop fewer events. Mainly for a shared (hosted) instance: a self-hosted one already runs on your own domain. Needs `CUSTOM_DOMAIN_CNAME_TARGET` (default: the host of `PUBLIC_URL`) and either the `DOKPLOY_*` variables, so the server registers each verified host in Dokploy with a Let's Encrypt certificate, or an operator who adds them by hand (*Administration > Domains*). See docs/ops.md "Custom tracking domains" |

**Self-hosted instance**: without a key, the whole core works and the paid modules are off (402 `module_required` on their routes). To enable them, put the key you received from the vendor in the environment:

```
SHEEPTRACK_LICENSE_KEY=STL1.…
```

With the production compose (`deploy/docker-compose.yml`), set this variable (and optionally `SHEEPTRACK_EE=off`) in the Dokploy environment: the compose passes both to the app.

- The key is bound to the host of `PUBLIC_URL` (or valid anywhere if issued for `*`), lists the allowed modules and an end date. It is verified offline (Ed25519 signature): no network call, no data sent.
- At startup, one log line gives the status: license valid until a given date, key rejected (with the reason: signature, host, clock), or no key.
- After the end date, the modules keep working for 14 days (grace period) with a warning in the log, then switch off. Expiry is checked on every request: no restart needed. To renew, replace the key and restart.
- An invalid or expired key never stops the server from starting or the core from working.
- If the server clock goes back by more than a day before the key's issue date, the modules switch off: check NTP.
- `GET /api/v1/organizations/:orgId/modules` gives a member the available modules and the license status (for the dashboard).

**Commercial edition (`ee/`)**: the `ee/` folder is loaded if present (see `ee/README.md`); `SHEEPTRACK_EE=off` ignores it. At startup, the log says whether it is loaded, absent (normal for an image built without `ee/`) or broken.

**Hosted instance (`multi` mode with Stripe)**: a module is enabled per organization, according to its subscription (see docs/ops.md "Modules"). A license key set on the instance additionally grants its modules to all organizations. In `multi` mode without Stripe, only the license key counts. A module that was not purchased answers 402 `module_required`.

## 6. Updating

The production compose builds the image from the repository (`build:` in `deploy/docker-compose.yml`, tagged `sheeptrack:prod`). It has no `SHEEPTRACK_IMAGE` variable: changing the code is what changes the running version.

1. Back up first: run the manual `pg_dump` from section 5. The daily backup can be up to 24 h old.
2. Redeploy the compose service in Dokploy. Dokploy fetches the Git ref set on the service (a branch or a `vX.Y.Z` tag; use a tag to pin a version), rebuilds the image and recreates the `app` container. You can also trigger the deploy from a Dokploy webhook, as this project's CI does after a `v*` tag.
3. At startup the entrypoint (`deploy/entrypoint.sh`) runs `scripts/migrate.mjs`: `prisma migrate deploy` under a PostgreSQL lock (replicas that start together wait their turn), then the `sheeptrack_app` password is synced with `APP_DB_PASSWORD`. A failed migration stops the container: read its logs, fix the cause and redeploy.
4. Check `/healthz` and `/readyz`, then sign in to the dashboard.

CI also publishes multi-architecture images to `ghcr.io/<owner>/sheeptrack` on each `v*` tag, tagged `X.Y.Z` and `X.Y` (there is no `latest` tag), and the `deploy` job summary prints the digest. The compose does not use them. To run one instead, replace the `build:` block of the `app` service with `image: ghcr.io/<owner>/sheeptrack:X.Y.Z` (or `@sha256:<digest>`) in your own copy of the compose.

**Rolling back.** Migrations are not guaranteed to be additive: some drop columns (for example `20261207000000_two_plans`), and they are never reversed. Redeploying older code against a newer schema can fail. To go back safely, stop the app, restore the dump taken in step 1 (section 5, without the last command), then redeploy the previous ref. Without a dump, only roll back across releases whose notes say the schema did not change.

## 7. Monitoring

- Uptime Kuma: HTTP monitor on `https://analytics.example.com/readyz`.
- Prometheus metrics on `/metrics` (protect it or restrict it to the monitoring network).
- Disk space alerts on the `db-data` volume and on the bucket.
- JSON logs from the `app` container.
