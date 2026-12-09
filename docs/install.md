# Installing on Dokploy

Goal: a working `https://analytics.example.com` instance in under 15 minutes.
Reference: the specification's "Deployment and operations" section (lines 1946-2023) and SEC-12.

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
| `BACKUP_DB_PASSWORD` | no (recommended) | password of the `sheeptrack_backup` role (read-only, used by the daily `pg_dump`). Created and synced at startup. When set, the server process runs without the owner credentials; when unset, the backup keeps using the owner connection as before, so an existing install still starts |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | yes | object storage |
| `PUBLIC_URL` | yes | public URL of the instance, e.g. `https://analytics.example.com` |
| `S3_BUCKET`, `S3_REGION` | no | default to `sheeptrack`, `us-east-1` |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY` | no | where the daily database dumps go, see section 5. Default: the live bucket under `backups/` |
| `JWT_SECRET`, `ENCRYPTION_KEY` | yes | sessions and secret encryption; with an https `PUBLIC_URL`, the server refuses to start if either is shorter than 32 characters or contains `change-me` |
| `TRUST_PROXY` | **yes** (production compose) | Unset or empty (the server's default): `X-Forwarded-For` is ignored and the proxy's own address is taken as the client. Set it to the IP of the Traefik container only (`docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik`). Never a whole subnet: any container on the network could then spoof the client IP via `X-Forwarded-For`. |
| `PLAYER_ORIGIN` | no | absolute URL of a **second domain** serving the same app (e.g. `https://player.analytics.example.com`). Without it, the replay stays blank (see below). |
| `TENANCY_MODE` | no | `single` (default) or `multi` |
| `SIGNUP_ENABLED` | no | open sign-up, `multi` only |
| `SMTP_URL`, `SMTP_FROM` | no (**yes** in `multi`) | invitation, verification and password-reset emails ("Forgot your password?"). In `multi`, email verification is on by default: without SMTP, new accounts never receive their link (without SMTP, the logs contain only the recipient and the subject; the link is written there only outside production, i.e. `NODE_ENV` ≠ `production`) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | no | SSO |
| `CONSENT_LOG_RETENTION_DAYS`, `LOG_LEVEL` | no | default to 395 and `info` |
| `AUDIT_LOG_RETENTION_DAYS`, `AUDIT_LOG_ADVANCED_RETENTION_DAYS` | no | days the audit log is kept: 365 for everyone, 1825 for organizations with the `audit_log_advanced` module. `0` keeps entries forever |
| `OPERATOR_EMAILS` | no | instance operators (plans, organizations, support); verified email required |
| `METRICS_TOKEN` | no | Bearer token for `/metrics`; empty = internal network only |
| `REQUIRE_EMAIL_VERIFICATION`, `SIGNUP_RATE_PER_HOUR`, `ORG_DELETION_GRACE_DAYS`, `DEFAULT_PLAN` | no | `multi` mode: default to `true`, 5, 14, no plan |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | no | self-service billing (both or neither), webhook `POST /api/v1/billing/webhook` |
| `GITHUB_API_URL` | no | GitHub API of the per-project integration (*Settings > Project > GitHub*), defaults to `https://api.github.com`; GitHub Enterprise Server: `https://<host>/api/v3`. Webhook to add in the repository: `POST /api/v1/github/webhook/<project id>` |
| `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` | no | AI session summaries (Claude Agent SDK). Either a Claude Console key, or a subscription token obtained with `claude setup-token`. Optional: each organization can also enter its own Anthropic API key in *Organization > AI* (encrypted with `ENCRYPTION_KEY`, takes priority over the instance key). With no key at all, the feature is disabled (the dashboard says so) |
| `REPLAY_AI_MODEL`, `REPLAY_AI_EFFORT`, `REPLAY_AI_RATE_PER_HOUR` | no | default to `claude-sonnet-5-5`, `low`, 20 summaries per project per hour |
| `API_RATE_PER_SECOND`, `API_RATE_BURST` | no | REST API limit per private `sk_…` key (defaults: 10 requests per second, burst of 50); the MCP has its own limit. `API_UPLOAD_RATE_PER_SECOND`, `API_UPLOAD_RATE_BURST`: separate bucket for source map uploads (50 and 500); `SOURCEMAP_UPLOAD_CONCURRENCY`, `SOURCEMAP_UPLOAD_PER_KEY`, `SOURCEMAP_UPLOAD_TIMEOUT_MS`: source map uploads processed at the same time (8, at most 4 per key; each keeps its file in memory, up to 50 MB) and the delay (120 s) after which a too-slow upload is cut off |

3. Check that the `dokploy-network` network exists (created by Dokploy).
4. In the compose's Domains tab in Dokploy: add `analytics.example.com` (service `app`, port 3000, HTTPS disabled because TLS is terminated upstream by Caddy). No Traefik labels in the compose.

### Replay (SEC-07): player domain

The player replays the recorded DOM inside an internal iframe; Chrome only gives it access if the player is NOT in an opaque origin. `allow-same-origin` + `allow-scripts` on the same origin as the dashboard is forbidden (the recorded content could read the cookies), so:

1. Create a second domain (e.g. `player.analytics.example.com`) pointing to the same container: same setup in Dokploy's Domains tab, plus the certificate on the Caddy side.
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
3. Create the first account from the UI (in `single` mode, sign-up closes after the first account).
4. Create the first project, set its allowed origins, then copy the snippet from the install screen.

## 5. Backup and restore

The server runs its own daily backup at 04:15: `pg_dump` (custom format, compressed) uploaded to S3 under `backups/`, with 14 days of retention (older dumps are deleted). `DATABASE_BACKUP_URL` should be set (role `sheeptrack_backup`: read-only, bypasses RLS, cannot write; the production compose sets it when `BACKUP_DB_PASSWORD` is set), otherwise the backup falls back to `DATABASE_MIGRATE_URL` if present and is skipped if neither is set and a warning is written to the logs. The dump is held in memory before upload: on a very large database, plan for the matching amount of RAM.

Keep the dumps apart from the live data: create a second bucket, ideally with its own access keys, and set `BACKUP_S3_BUCKET` (plus `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY` together; `BACKUP_S3_ENDPOINT` and `BACKUP_S3_REGION` default to the live ones). Without `BACKUP_S3_BUCKET`, the dumps go to the live bucket and a warning is logged on the first backup after each start. The backup keys need to write, list and delete in their bucket only.

Manual backup (before an update, for example):

```bash
docker exec <db-container> pg_dump -U postgres -Fc sheeptrack > sheeptrack-$(date +%F).dump
```

Replay blobs live in the S3 bucket: back them up with the same policy (RPO 24 h, RTO 2 h).

Restore (to be tested every quarter):

```bash
docker exec -i <db-container> pg_restore -U postgres -d sheeptrack --clean --if-exists < sheeptrack-YYYY-MM-DD.dump
```

## 5 bis. Paid modules and license key

The whole core is free and open: analytics, replay, flags, experiments, cohorts, dashboards, API, MCP, SDKs. The modules below are paid.

| Module | What it enables |
|---|---|
| `ai_replay` | AI session summaries (code in `ee/`, absent from an AGPL instance) |
| `sso` | Per-organization OIDC SSO configuration (SSO login that is already configured never stops working) |
| `s3_export` | Daily export of the organization's events (and optionally sessions) to its own S3-compatible bucket (code in `ee/`, see docs/ops.md "S3 export") |
| `audit_log_advanced` | Audit log filters, CSV/NDJSON export and a longer retention (commercial edition) |
| `extended_replay` | Planned (coming soon): the key exists and licences may list it, but there is no feature yet (see docs/TODO.md) |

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

**Commercial edition (`ee/`)**: the `ee/` folder is loaded if present (see `ee/README.md`); `SHEEPTRACK_EE=off` ignores it. At startup, the log says whether it is loaded, absent (normal for an AGPL instance) or broken.

**Hosted instance (`multi` mode with Stripe)**: a module is enabled per organization, according to its subscription (see docs/ops.md "Modules"). A license key set on the instance additionally grants its modules to all organizations. In `multi` mode without Stripe, only the license key counts. A module that was not purchased answers 402 `module_required`.

## 6. Updating

1. Publish a release (tag `vX.Y.Z`): CI builds the multi-architecture image and pushes it to GHCR.
2. Copy the digest shown in the `deploy` job summary into `SHEEPTRACK_IMAGE`, then redeploy.
3. Migrations are additive: to roll back, put the previous digest back.

## 7. Monitoring

- Uptime Kuma: HTTP monitor on `https://analytics.example.com/readyz`.
- Prometheus metrics on `/metrics` (protect it or restrict it to the monitoring network).
- Disk space alerts on the `db-data` volume and on the bucket.
- JSON logs from the `app` container.
