import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'auto-hebergement',
  category: 'admin',
  title: 'Self-hosting',
  summary: 'Deploy SheepTrack with Dokploy and Docker, set the important environment variables, schedule backups and monitor the instance.',
  sections: [
    {
      id: 'preparer',
      title: 'Architecture and preparation',
      body: `SheepTrack runs as two containers, described in \`deploy/docker-compose.yml\`:

- **app**: the server (NestJS), which also serves the dashboard, the replay player and the SDK;
- **db**: PostgreSQL 17, on an internal network with no outside access.

Replays go to an **S3-compatible object storage** outside the compose (RustFS at Sheephost). Dokploy and its Traefik provide the domain and TLS (Let's Encrypt).

Before deploying:

- 1. **Storage**: create a dedicated bucket (for example \`sheeptrack\`) and a credential limited to that bucket (read, write, delete, list). Turn on server-side encryption. Note the endpoint, region, access key and secret key.
- 2. **Secrets**: generate them with \`openssl rand -hex 32\` for \`POSTGRES_PASSWORD\`, \`APP_DB_PASSWORD\`, \`JWT_SECRET\` and \`ENCRYPTION_KEY\`. Database passwords must be alphanumeric, because they go in a URL.
- 3. **Dokploy project**: a "Compose" project on the repository, file \`deploy/docker-compose.yml\`. The \`dokploy-network\` network must exist (Dokploy creates it).

\`ENCRYPTION_KEY\` encrypts TOTP and SSO secrets: **never change it** after the first start.

The application connects to the database with the \`sheeptrack_app\` role, which does not own the tables, so that per-organization isolation (RLS) applies. Do not replace it with a superuser.`,
    },
    {
      id: 'variables',
      title: 'Environment variables',
      body: `Set them in Dokploy.

Required:
- \`SHEEPTRACK_IMAGE\`: \`ghcr.io/<owner>/sheeptrack@sha256:...\`, the digest published by CI;
- \`POSTGRES_PASSWORD\` (migrations) and \`APP_DB_PASSWORD\` (application);
- \`S3_ENDPOINT\`, \`S3_ACCESS_KEY\`, \`S3_SECRET_KEY\`;
- \`JWT_SECRET\`, \`ENCRYPTION_KEY\`;
- \`TRUST_PROXY\` (see the next section).

Optional:
- \`S3_BUCKET\` (\`sheeptrack\`) and \`S3_REGION\` (\`us-east-1\`);
- \`PLAYER_ORIGIN\`: second domain for replay (see the next section);
- \`TENANCY_MODE\`: \`single\` (default) or \`multi\`;
- \`SIGNUP_ENABLED\`: open sign-up, in \`multi\` mode only;
- \`SMTP_URL\` and \`SMTP_FROM\`: invitation and verification emails. When empty, links are written in the logs;
- \`OIDC_ISSUER\`, \`OIDC_CLIENT_ID\`, \`OIDC_CLIENT_SECRET\`: instance-wide SSO;
- \`CONSENT_LOG_RETENTION_DAYS\` (395) and \`LOG_LEVEL\` (\`info\`).

Added for operations (\`docs/ops.md\`):
- \`METRICS_TOKEN\`: Bearer token for \`/metrics\`;
- \`OPERATOR_EMAILS\`: addresses of the instance operators, comma-separated (verified email required);
- \`REQUIRE_EMAIL_VERIFICATION\`: \`true\` by default in \`multi\` mode, do not set it to \`false\` in multi production;
- \`SIGNUP_RATE_PER_HOUR\`: sign-ups per IP address per hour, 5 by default;
- \`ORG_DELETION_GRACE_DAYS\`: grace period before an organization is deleted, 14 by default;
- \`DATABASE_MIGRATE_URL\`: owner connection, already set by the compose. The backup uses it too.

In the compose, \`PUBLIC_URL\` and the Traefik \`Host(...)\` rule are written for \`tracking.sheephost.fr\`: replace them with your domain.`,
    },
    {
      id: 'proxy',
      title: 'TRUST_PROXY and PLAYER_ORIGIN',
      body: `**\`TRUST_PROXY\` is required**: the deployment fails without it. Put in it the IP address of the **Traefik container only**:

\`\`\`
docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik
\`\`\`

Never a whole subnet: any container on the network could then forge the client IP address with the \`X-Forwarded-For\` header. That address is used by rate limits and public access (share links, ingestion).

**\`PLAYER_ORIGIN\`** makes replays viewable. The player replays the recorded page in an iframe, and it can only do so from an origin different from the dashboard's, otherwise the recorded content could read the dashboard cookies. So:

- 1. Create a second domain, for example \`player.tracking.sheephost.fr\`, pointing to the same container: add \`|| Host(...)\` to the Traefik rule \`sheeptrack.rule\`.
- 2. Set \`PLAYER_ORIGIN=https://player.tracking.sheephost.fr\`. The server refuses to start if it is the same origin as \`PUBLIC_URL\`.
- 3. Never set a \`Domain=\` cookie on the parent domain, and do not sign in to the dashboard through this second domain.

Without \`PLAYER_ORIGIN\`, the replay stays blank: safe but unusable. In development, open the dashboard on \`http://localhost:3000\` and set \`http://127.0.0.1:3000\` as the player origin.`,
    },
    {
      id: 'demarrage',
      title: 'First start and updates',
      body: `- 1. Deploy. The container runs the migrations (under a PostgreSQL lock, so replicas do not conflict) then the server. A failed migration stops the container.
- 2. Check \`https://your-domain/healthz\` (OK) and \`/readyz\` (checks the database and S3 storage).
- 3. Create the first account from the interface. In \`single\` mode, sign-up closes after that first account.
- 4. Create the first project, fill in its allowed origins, copy the snippet from the installation screen.

**Update:**
- 1. Publish a release (tag \`vX.Y.Z\`): CI builds the multi-architecture image and pushes it to GHCR.
- 2. Copy the digest shown in the \`deploy\` job summary into \`SHEEPTRACK_IMAGE\`, then redeploy.
- 3. Migrations are additive: to roll back, put the previous digest back.`,
    },
    {
      id: 'sauvegardes',
      title: 'Backups and restore',
      body: `The application backs up the database itself every day at 04:15: a compressed \`pg_dump\` sent to the bucket under \`backups/\`, kept for 14 days. The image must contain \`pg_dump\`, of the same major version as PostgreSQL.

Replay files are in the S3 bucket and are **not** in the dump: back up the bucket with the same policy (target: at most 24 h of loss, back in service within 2 h).

To restore (test it every quarter):
- 1. Fetch the dump: \`aws s3 cp s3://<bucket>/backups/sheeptrack-<timestamp>.dump .\`
- 2. Stop the application to avoid writes.
- 3. Restore into an empty database with the owner role:

\`\`\`
createdb -h <host> -U postgres sheeptrack_restore
pg_restore -h <host> -U postgres -d sheeptrack_restore --no-owner --role=postgres --exit-on-error sheeptrack.dump
\`\`\`

- 4. Restart the application: \`scripts/migrate.mjs\` recreates the \`sheeptrack_app\` role if it is missing and realigns its password.
- 5. Check: \`SELECT count(*) FROM events;\`, \`/readyz\`, a sign-in to the dashboard.

If you restore a database older than the bucket, the daily reconciliation will delete replay files that no longer have a row, after 24 h. Check before letting it run. Restoring a single organization is not supported.`,
    },
    {
      id: 'exploitation',
      title: 'Scheduled tasks and monitoring',
      body: `Four tasks run inside the application, every day, at server time. With several replicas, only one runs each task.

- **02:30**, \`retention\`: event partitions, deletion of data past retention, replay files, consent journal, organizations whose grace period has ended.
- **03:00**, \`reconcile\`: S3 files with no row and rows with no file.
- **03:45**, \`metering\`: compares the usage counters to the stored data; a gap above 1% raises a warning.
- **04:15**, \`backup\`: the backup above.

Monitoring:
- An HTTP monitor (Uptime Kuma for example) on \`/readyz\`.
- Disk space alerts on the \`db-data\` volume and on the bucket.
- The \`app\` container logs are JSON.
- **\`/metrics\`** (Prometheus): with \`METRICS_TOKEN\`, you need the header \`Authorization: Bearer <token>\`. Without a token, access is limited to a direct connection from a private network, with no \`X-Forwarded-For\` header: traffic that went through Traefik gets 404. Have Prometheus scrape \`app:3000/metrics\` on the internal network, never through the public domain.`,
    },
  ],
  related: ['projets-et-cles', 'rgpd-et-retention', 'securite-compte', 'sso-organisation'],
};

export default guide;
