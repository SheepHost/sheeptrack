// Environment, read once at startup (CDC "Variables d'environnement"). Tests set process.env before importing the app.
const e = process.env;

function required(name: string): string {
  const v = e[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export const config = {
  port: Number(e.PORT ?? 3000),
  logLevel: e.LOG_LEVEL ?? 'info',
  databaseUrl: required('DATABASE_URL'),
  /** Connections in the PostgreSQL pool, per replica. */
  databasePoolMax: Number(e.DATABASE_POOL_MAX ?? 20),
  /** Analytics queries running at once, per replica: their forks must leave pool connections for everything else. */
  analyticsConcurrency: Number(e.ANALYTICS_CONCURRENCY ?? 5),
  publicUrl: (e.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  /** express "trust proxy" value: false or a list of addresses/subnets. */
  trustProxy: e.TRUST_PROXY ? e.TRUST_PROXY.split(',').map((s) => s.trim()) : false,
  geoipDbPath: e.GEOIP_DB_PATH || undefined,
  jwtSecret: required('JWT_SECRET'),
  encryptionKey: required('ENCRYPTION_KEY'),
  tenancyMode: (e.TENANCY_MODE === 'multi' ? 'multi' : 'single') as 'single' | 'multi',
  signupEnabled: e.SIGNUP_ENABLED === 'true',
  smtpUrl: e.SMTP_URL || undefined,
  smtpFrom: e.SMTP_FROM ?? 'SheepTrack <no-reply@localhost>',
  oidc: e.OIDC_ISSUER ? { issuer: e.OIDC_ISSUER, clientId: required('OIDC_CLIENT_ID'), clientSecret: e.OIDC_CLIENT_SECRET ?? '' } : undefined,
  databaseMigrateUrl: e.DATABASE_MIGRATE_URL || undefined,
  /** Instance operators (superadmin): plans, organizations, support access. Needs a verified e-mail. */
  operatorEmails: (e.OPERATOR_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  /** Multi mode: e-mail verification before first login (FR-ORG-11). */
  requireEmailVerification: e.TENANCY_MODE === 'multi' && e.REQUIRE_EMAIL_VERIFICATION !== 'false',
  /** Bearer token for /metrics; unset = internal network only. */
  metricsToken: e.METRICS_TOKEN || undefined,
  orgDeletionGraceDays: Number(e.ORG_DELETION_GRACE_DAYS ?? 14),
  backupRetentionDays: 14,
  /** Open sign-ups per hour and per IP (FR-ORG-11). */
  signupRatePerHour: Number(e.SIGNUP_RATE_PER_HOUR ?? 5),
  consentLogRetentionDays: Number(e.CONSENT_LOG_RETENTION_DAYS ?? 395),
  s3: {
    endpoint: e.S3_ENDPOINT || undefined,
    region: e.S3_REGION ?? 'us-east-1',
    bucket: e.S3_BUCKET ?? 'sheeptrack',
    accessKeyId: e.S3_ACCESS_KEY ?? '',
    secretAccessKey: e.S3_SECRET_KEY ?? '',
  },
  /** Plan name given to new organizations and to those whose subscription ends (the free tier). Unset = no plan. */
  defaultPlan: e.DEFAULT_PLAN || undefined,
  /** FR-ORG-14: self-serve billing, enabled when both Stripe secrets are set (multi mode only). */
  stripe: e.STRIPE_SECRET_KEY ? { secretKey: e.STRIPE_SECRET_KEY, webhookSecret: required('STRIPE_WEBHOOK_SECRET'), apiBase: (e.STRIPE_API_BASE ?? 'https://api.stripe.com').replace(/\/$/, '') } : undefined,
  dashboardDir: e.DASHBOARD_DIR || undefined,
  playerDir: e.PLAYER_DIR || undefined,
  playerOrigin: undefined as string | undefined, // set below
  sdkDir: e.SDK_DIR || undefined,
};

/** Optional absolute URL of a second host serving /player (SEC-07): the dashboard then embeds the player with allow-same-origin, which is only safe on another origin. */
function playerOrigin(): string | undefined {
  if (!e.PLAYER_ORIGIN) return undefined;
  const o = new URL(e.PLAYER_ORIGIN).origin;
  if (o === new URL(config.publicUrl).origin) throw new Error('PLAYER_ORIGIN must differ from PUBLIC_URL (same origin + allow-same-origin would expose the dashboard cookies)');
  return o;
}
config.playerOrigin = playerOrigin();

export const secureCookies = config.publicUrl.startsWith('https://');
