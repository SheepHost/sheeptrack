import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'auto-hebergement',
  category: 'admin',
  title: 'Self-hosting',
  summary: 'Deploy SheepTrack on your own server, with or without Dokploy: set the important environment variables, schedule backups and monitor the instance.',
  sections: [
    {
      id: 'sans-dokploy',
      title: 'Without Dokploy, on a single server',
      body: `On a Linux server with Docker, the \`deploy/selfhost\` folder of the repository installs everything: the app, PostgreSQL, the storage for replays and the HTTPS certificates.

You need **two domain names** pointing to the server, for example \`analytics.example.com\` and \`player.analytics.example.com\`. The second one shows replays: with a single domain they stay blank.

- 1. Get the code: \`git clone https://github.com/SheepHost/sheeptrack.git\`, then open the \`sheeptrack/deploy/selfhost\` folder.
- 2. Run \`./setup.sh analytics.example.com\`: the script creates the \`.env\` file with the secrets. Keep a copy somewhere else.
- 3. Run \`docker compose up -d --build\`.
- 4. Create your account right away at \`https://analytics.example.com/signup\`.

Backups stay on the same server until you send them elsewhere. The memory and disk to plan for, backups and updates are described in \`docs/self-hosting.md\`. The rest of this page describes the installation with Dokploy.`,
    },
    {
      id: 'preparer',
      title: 'Architecture and preparation',
      body: `SheepTrack runs as two containers, described in \`deploy/docker-compose.yml\`:

- **app**: the server (NestJS), which also serves the dashboard, the replay player and the SDK;
- **db**: PostgreSQL 17, on an internal network with no outside access.

Replays go to an **S3-compatible object storage** outside the compose (for example RustFS). Dokploy and its Traefik provide the domain and TLS (Let's Encrypt).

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
- \`PUBLIC_URL\`: the public address of the instance, for example \`https://analytics.example.com\`;
- \`POSTGRES_PASSWORD\` (migrations) and \`APP_DB_PASSWORD\` (application);
- \`S3_ENDPOINT\`, \`S3_ACCESS_KEY\`, \`S3_SECRET_KEY\`;
- \`JWT_SECRET\`, \`ENCRYPTION_KEY\`;
- \`TRUST_PROXY\` (see the next section).

Optional:
- \`S3_BUCKET\` (\`sheeptrack\`) and \`S3_REGION\` (\`us-east-1\`);
- \`PLAYER_ORIGIN\`: second domain for replay (see the next section);
- \`TENANCY_MODE\`: \`single\` (default) or \`multi\`;
- \`SIGNUP_ENABLED\`: open sign-up, in \`multi\` mode only (\`false\` by default, so in \`multi\` mode nobody can create an account until you turn it on);
- \`SMTP_URL\` and \`SMTP_FROM\`: invitation, verification and password-reset emails. Without it nothing is sent: the link of an invitation is shown to the person who invites, and a forgotten password cannot be reset by email;
- \`OIDC_ISSUER\`, \`OIDC_CLIENT_ID\`, \`OIDC_CLIENT_SECRET\`: instance-wide SSO. With \`OIDC_ISSUER=https://accounts.google.com\`, the sign-in page shows **Continue with Google** (steps in \`docs/google-sign-in.md\`);
- \`CONSENT_LOG_RETENTION_DAYS\` (395) and \`LOG_LEVEL\` (\`info\`).

Added for operations (\`docs/ops.md\`):
- \`METRICS_TOKEN\`: Bearer token for \`/metrics\`;
- \`OPERATOR_EMAILS\`: addresses of the instance operators, comma-separated (verified email required);
- \`REQUIRE_EMAIL_VERIFICATION\`: \`true\` by default in \`multi\` mode, do not set it to \`false\` in multi production;
- \`SIGNUP_RATE_PER_HOUR\`: sign-ups per IP address per hour, 5 by default;
- \`ORG_DELETION_GRACE_DAYS\`: grace period before an organization is deleted, 14 by default;
- \`DATABASE_MIGRATE_URL\`: owner connection, already set by the compose. The backup uses it too.

The domain itself is set in the Domains tab of the compose service in Dokploy (service \`app\`, port 3000), not in the compose file.`,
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

- 1. Create a second domain, for example \`player.analytics.example.com\`, pointing to the same container: add it in the same Domains tab.
- 2. Set \`PLAYER_ORIGIN=https://player.analytics.example.com\`. The server refuses to start if it is the same origin as \`PUBLIC_URL\`.
- 3. Never set a \`Domain=\` cookie on the parent domain, and do not sign in to the dashboard through this second domain.

Without \`PLAYER_ORIGIN\`, the replay stays blank: safe but unusable. In development, open the dashboard on \`http://localhost:3000\` and set \`http://127.0.0.1:3000\` as the player origin.`,
    },
    {
      id: 'demarrage',
      title: 'First start and updates',
      body: `- 1. Deploy. The container runs the migrations (under a PostgreSQL lock, so replicas do not conflict) then the server. A failed migration stops the container.
- 2. Check \`https://your-domain/healthz\` (OK) and \`/readyz\` (checks the database and S3 storage).
- 3. Create the first account from the interface, right away (see "Who gets the first account" below).
- 4. Create the first project, fill in its allowed origins, copy the snippet from the installation screen.

**Who gets the first account.** Nothing checks who creates it: whoever completes the sign-up first owns the instance. Do it yourself as soon as the address answers, before you share it.
- In \`single\` mode (default), the sign-up form is open only while there is no user. The first sign-up creates the account, its organization and the owner role, with the email marked as verified (no email needed). \`SIGNUP_ENABLED\` has no effect here. Two sign-ups at the same instant: one wins, the other gets "Sign-up is closed". After that, others join by invitation.
- In \`multi\` mode, sign-up is closed by default: set \`SIGNUP_ENABLED=true\` and redeploy before creating your account. Each sign-up gets its own organization. With email verification on (the default), configure \`SMTP_URL\` first, otherwise the account cannot sign in. Add your address to \`OPERATOR_EMAILS\` to get the operator screens.
- If someone else claimed a \`single\` instance first, there is no way to take it back from the interface: delete the database volume and redeploy, or restore a backup.

**Update:** the compose builds the image from the repository, so there is no image variable to change.
- 1. Take a manual backup first (see the backups section): the daily one can be 24 h old.
- 2. Redeploy the compose service in Dokploy. It fetches the Git ref set on the service (a branch, or a \`vX.Y.Z\` tag to pin a version) and rebuilds the image.
- 3. At startup the container runs the migrations again, under a PostgreSQL lock. A failed migration stops the container: read its logs, fix the cause, redeploy.
- 4. Check \`/healthz\` and \`/readyz\`.
- Rolling back: migrations are not reversed, and some drop columns, so older code may not work on the newer schema. Redeploy the previous ref **and** restore the backup taken in step 1.
- The images CI publishes on GHCR (\`X.Y.Z\` and \`X.Y\` tags) are not used by the compose. To use one, replace the \`build:\` block of the \`app\` service with an \`image:\` line.`,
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
