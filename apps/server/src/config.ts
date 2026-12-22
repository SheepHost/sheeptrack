// Environment, read once at startup (CDC "Variables d'environnement"). Tests set process.env before importing the app.
import { fileURLToPath } from 'node:url';
import { trimEndChar } from './core/trim.js';

const e = process.env;

/** Drops trailing slashes without a regular expression (a `/+$/` pattern backtracks on long runs of slashes). */
function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

function required(name: string): string {
  const v = e[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/** Production (https PUBLIC_URL) refuses short or placeholder secrets; dev/test keep the .env.example values. */
export function checkSecret(name: string, value: string, production: boolean): string {
  if (production && (value.length < 32 || value.includes('change-me'))) throw new Error(`${name} must be a random string of at least 32 characters (openssl rand -hex 32), not a default value`);
  return value;
}
/** Production refuses an empty value for a setting without which a feature fails later (a 500 after the request was accepted); dev/test stay permissive. */
export function requireInProduction(name: string, value: string | undefined, production: boolean, why: string): string {
  if (production && !value?.trim()) throw new Error(`${name} is required in production: ${why}`);
  return value ?? '';
}
/** Positive integer setting: blank or unset gives the default, anything else that is not an integer >= min stops startup. */
export function positiveInt(name: string, raw: string | undefined, def: number, min = 1): number {
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer >= ${min} (got "${raw}")`);
  return n;
}
/**
 * Production = an https PUBLIC_URL, and nothing else. NODE_ENV is deliberately not a trigger: deploy/Dockerfile sets NODE_ENV=production
 * on every image, including the one the root docker-compose.yml (README quickstart) builds with an http PUBLIC_URL and dev secrets.
 */
const production = (e.PUBLIC_URL ?? '').startsWith('https://');

/**
 * TRUST_PROXY: unset or blank = false (X-Forwarded-For ignored). Otherwise a comma-separated list of proxy addresses or subnets.
 * Values that trust every sender (true, *, 0.0.0.0/0, ::/0, a /0 prefix) stop startup: any client could then choose its own address.
 */
export function parseTrustProxy(raw: string | undefined): false | string[] {
  const list = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return false;
  const open = list.find((s) => /^(true|\*|all)$/i.test(s) || /\/0+$/.test(s));
  if (open) throw new Error(`TRUST_PROXY "${open}" would trust every sender: list the address of your reverse proxy only`);
  return list;
}

export type S3Settings = {
  endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string;
  /** Milliseconds to open a connection to the store. */
  connectTimeoutMs: number;
  /** Milliseconds a request socket may stay idle before the request fails (the SDK's requestTimeout). */
  requestTimeoutMs: number;
  /** Sockets kept per replica towards the store (reads, writes and exports share them). */
  maxSockets: number;
};
/**
 * Where the daily database dumps go. Unset (no BACKUP_S3_* variable): the live bucket, under `backups/`, which a warning in the logs flags.
 * BACKUP_S3_BUCKET set: a separate bucket; endpoint, region and keys default to the live ones unless BACKUP_S3_ENDPOINT, _REGION, _ACCESS_KEY, _SECRET_KEY say otherwise
 * (give it its own keys so the application's keys cannot reach the dumps). Another BACKUP_S3_* variable without the bucket stops startup.
 */
export function backupS3Settings(env: NodeJS.ProcessEnv, live: S3Settings): S3Settings | undefined {
  const bucket = env.BACKUP_S3_BUCKET?.trim();
  if (!bucket) {
    const stray = ['ENDPOINT', 'REGION', 'ACCESS_KEY', 'SECRET_KEY'].filter((k) => env[`BACKUP_S3_${k}`]?.trim()).map((k) => `BACKUP_S3_${k}`);
    if (stray.length) throw new Error(`${stray.join(', ')} set without BACKUP_S3_BUCKET: the dumps would go to the live bucket`);
    return undefined;
  }
  const pick = (k: string) => env[`BACKUP_S3_${k}`]?.trim() || undefined;
  // Keys are taken as a pair: one without the other would mix the backup account with the application's.
  const [ak, sk] = [pick('ACCESS_KEY'), pick('SECRET_KEY')];
  if (!ak !== !sk) throw new Error('BACKUP_S3_ACCESS_KEY and BACKUP_S3_SECRET_KEY must be set together');
  return { ...live, endpoint: pick('ENDPOINT') ?? live.endpoint, region: pick('REGION') ?? live.region, bucket, accessKeyId: ak ?? live.accessKeyId, secretAccessKey: sk ?? live.secretAccessKey };
}

/**
 * Where the `custom_domain` module registers verified customer hostnames (Dokploy's API, `domain.create`), so Traefik routes them and
 * gets a Let's Encrypt certificate. All of DOKPLOY_URL, DOKPLOY_API_KEY and one target (DOKPLOY_APPLICATION_ID, or DOKPLOY_COMPOSE_ID
 * with DOKPLOY_SERVICE_NAME) or none of them: none = the operator adds the hostnames by hand (Administration > Domains).
 * A partial set stops startup, as it would leave every verified domain stuck.
 */
export type DokploySettings = {
  url: string; apiKey: string;
  target: { kind: 'application'; applicationId: string } | { kind: 'compose'; composeId: string; serviceName: string };
  /** Container port Traefik forwards the hostnames to. */
  port: number;
};
export function dokploySettings(env: NodeJS.ProcessEnv): DokploySettings | undefined {
  const pick = (k: string) => env[`DOKPLOY_${k}`]?.trim() || undefined;
  const [url, apiKey, app, compose] = [pick('URL'), pick('API_KEY'), pick('APPLICATION_ID'), pick('COMPOSE_ID')];
  if (!url && !apiKey && !app && !compose) return undefined;
  const missing = [!url && 'DOKPLOY_URL', !apiKey && 'DOKPLOY_API_KEY', !app && !compose && 'DOKPLOY_APPLICATION_ID or DOKPLOY_COMPOSE_ID'].filter(Boolean);
  if (missing.length) throw new Error(`Custom domains through Dokploy need ${missing.join(', ')} as well (or none of the DOKPLOY_* variables)`);
  if (app && compose) throw new Error('Set DOKPLOY_APPLICATION_ID or DOKPLOY_COMPOSE_ID, not both');
  let base: URL;
  try { base = new URL(url!); } catch { throw new Error(`DOKPLOY_URL is not a URL: "${url}"`); }
  if (!/^https?:$/.test(base.protocol)) throw new Error('DOKPLOY_URL must be an http(s) URL');
  return {
    url: trimEndChar(base.toString(), '/'), apiKey: apiKey!,
    target: app ? { kind: 'application', applicationId: app } : { kind: 'compose', composeId: compose!, serviceName: pick('SERVICE_NAME') ?? 'app' },
    port: positiveInt('DOKPLOY_PORT', env.DOKPLOY_PORT, 3000),
  };
}

/** CUSTOM_DOMAIN_CNAME_TARGET, else the host of PUBLIC_URL: the name customers point their CNAME at. */
export function cnameTarget(env: NodeJS.ProcessEnv, publicUrl: string): string {
  const raw = env.CUSTOM_DOMAIN_CNAME_TARGET?.trim().toLowerCase().replace(/\.$/, '');
  if (!raw) return new URL(publicUrl).hostname;
  if (raw.includes('/') || raw.includes(':') || !/^[a-z0-9.-]+$/.test(raw)) throw new Error(`CUSTOM_DOMAIN_CNAME_TARGET must be a bare host name such as ingest.example.com (got "${raw}")`);
  return raw;
}

const liveS3: S3Settings = {
  endpoint: e.S3_ENDPOINT || undefined,
  region: e.S3_REGION ?? 'us-east-1',
  bucket: e.S3_BUCKET ?? 'sheeptrack',
  connectTimeoutMs: positiveInt('S3_CONNECT_TIMEOUT_MS', e.S3_CONNECT_TIMEOUT_MS, 5_000, 100),
  requestTimeoutMs: positiveInt('S3_REQUEST_TIMEOUT_MS', e.S3_REQUEST_TIMEOUT_MS, 30_000, 100),
  maxSockets: positiveInt('S3_MAX_SOCKETS', e.S3_MAX_SOCKETS, 64),
  accessKeyId: requireInProduction('S3_ACCESS_KEY', e.S3_ACCESS_KEY, production, 'session replays, exports and blobs are written to the bucket with it (no default credential chain)'),
  secretAccessKey: requireInProduction('S3_SECRET_KEY', e.S3_SECRET_KEY, production, 'session replays, exports and blobs are written to the bucket with it (no default credential chain)'),
};

export const config = {
  port: positiveInt('PORT', e.PORT, 3000),
  logLevel: e.LOG_LEVEL ?? 'info',
  databaseUrl: required('DATABASE_URL'),
  /** Connections in the PostgreSQL pool, per replica. */
  databasePoolMax: positiveInt('DATABASE_POOL_MAX', e.DATABASE_POOL_MAX, 20),
  /** Analytics queries running at once, per replica: their forks must leave pool connections for everything else. */
  analyticsConcurrency: positiveInt('ANALYTICS_CONCURRENCY', e.ANALYTICS_CONCURRENCY, 5),
  /** Analytics queries allowed to wait for a slot, in total and per organization; beyond that the request is refused (503 / 429). */
  analyticsQueueMax: positiveInt('ANALYTICS_QUEUE_MAX', e.ANALYTICS_QUEUE_MAX, 256),
  analyticsQueuePerOrg: positiveInt('ANALYTICS_QUEUE_PER_ORG', e.ANALYTICS_QUEUE_PER_ORG, 64),
  /** Longest an analytics query waits for a slot (ms) before the request is refused with a 503. */
  analyticsQueueWaitMs: positiveInt('ANALYTICS_QUEUE_WAIT_MS', e.ANALYTICS_QUEUE_WAIT_MS, 20_000),
  publicUrl: (e.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  /** express "trust proxy" value: false (default) or a list of proxy addresses/subnets. */
  trustProxy: parseTrustProxy(e.TRUST_PROXY),
  geoipDbPath: e.GEOIP_DB_PATH || undefined,
  jwtSecret: checkSecret('JWT_SECRET', required('JWT_SECRET'), production),
  encryptionKey: checkSecret('ENCRYPTION_KEY', required('ENCRYPTION_KEY'), production),
  tenancyMode: (e.TENANCY_MODE === 'multi' ? 'multi' : 'single') as 'single' | 'multi',
  signupEnabled: e.SIGNUP_ENABLED === 'true',
  smtpUrl: e.SMTP_URL || undefined,
  smtpFrom: e.SMTP_FROM ?? 'SheepTrack <no-reply@localhost>',
  oidc: e.OIDC_ISSUER ? { issuer: e.OIDC_ISSUER, clientId: required('OIDC_CLIENT_ID'), clientSecret: e.OIDC_CLIENT_SECRET ?? '' } : undefined,
  databaseMigrateUrl: e.DATABASE_MIGRATE_URL || undefined,
  /** Read-only connection used by the daily backup (role sheeptrack_backup). Without it the backup falls back to databaseMigrateUrl. */
  databaseBackupUrl: e.DATABASE_BACKUP_URL || undefined,
  /** Instance operators (superadmin): plans, organizations, support access. Needs a verified e-mail. */
  operatorEmails: (e.OPERATOR_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  /** Multi mode: e-mail verification before first login (FR-ORG-11). */
  requireEmailVerification: e.TENANCY_MODE === 'multi' && e.REQUIRE_EMAIL_VERIFICATION !== 'false',
  /** Bearer token for /metrics; unset = internal network only. */
  metricsToken: e.METRICS_TOKEN || undefined,
  orgDeletionGraceDays: positiveInt('ORG_DELETION_GRACE_DAYS', e.ORG_DELETION_GRACE_DAYS, 14, 0),
  backupRetentionDays: 14,
  /** Open sign-ups per hour and per IP (FR-ORG-11). */
  signupRatePerHour: positiveInt('SIGNUP_RATE_PER_HOUR', e.SIGNUP_RATE_PER_HOUR, 5),
  /** REST API keys (sk_…): requests per second and burst, per key. The MCP endpoint has its own limit. */
  apiRate: { perSecond: positiveInt('API_RATE_PER_SECOND', e.API_RATE_PER_SECOND, 10), burst: positiveInt('API_RATE_BURST', e.API_RATE_BURST, 50),
    /** Source map uploads (CI bursts of hundreds of files, not retried on 429 by the CLI): a bucket of their own, per key. */
    uploads: { perSecond: positiveInt('API_UPLOAD_RATE_PER_SECOND', e.API_UPLOAD_RATE_PER_SECOND, 50), burst: positiveInt('API_UPLOAD_RATE_BURST', e.API_UPLOAD_RATE_BURST, 500) } },
  /** Source map uploads handled at once on the instance (each is buffered in memory, up to 50 MB). */
  sourcemapUpload: {
    concurrency: positiveInt('SOURCEMAP_UPLOAD_CONCURRENCY', e.SOURCEMAP_UPLOAD_CONCURRENCY, 8),
    /** Per API key, so one tenant cannot hold the whole pool (the CLI sends 4 files at a time). */
    perKey: positiveInt('SOURCEMAP_UPLOAD_PER_KEY', e.SOURCEMAP_UPLOAD_PER_KEY, 4),
    /** Milliseconds a slot can be held; the request is cut after that. */
    timeoutMs: positiveInt('SOURCEMAP_UPLOAD_TIMEOUT_MS', e.SOURCEMAP_UPLOAD_TIMEOUT_MS, 120_000, 1000),
  },
  /** Organization exports running at once, per replica: each reads the database page by page for as long as it runs (one per organization at most). */
  exportConcurrency: positiveInt('EXPORT_CONCURRENCY', e.EXPORT_CONCURRENCY, 2),
  consentLogRetentionDays: positiveInt('CONSENT_LOG_RETENTION_DAYS', e.CONSENT_LOG_RETENTION_DAYS, 395),
  /** Audit log retention in days; 0 keeps entries forever. `advancedRetentionDays` applies to organizations that have the `audit_log_advanced` module. */
  auditLog: {
    retentionDays: positiveInt('AUDIT_LOG_RETENTION_DAYS', e.AUDIT_LOG_RETENTION_DAYS, 365, 0),
    advancedRetentionDays: positiveInt('AUDIT_LOG_ADVANCED_RETENTION_DAYS', e.AUDIT_LOG_ADVANCED_RETENTION_DAYS, 1825, 0),
  },
  s3: liveS3,
  /** Separate storage for the database dumps; undefined = the live bucket under `backups/`. */
  backupS3: backupS3Settings(e, liveS3),
  /**
   * Organization S3 export (`s3_export` module): a customer bucket on a private or loopback address (an internal MinIO) is refused unless this is true.
   * Leave it false on a shared (hosted) instance; a self-hosted operator that trusts its administrators can allow it.
   */
  s3Export: { allowPrivateEndpoints: e.S3_EXPORT_ALLOW_PRIVATE_ENDPOINTS === 'true' },
  /**
   * Paid module `alerts`: Slack and webhook URLs must be public https addresses (SSRF guard). true also accepts http and private addresses,
   * for a self-hosted instance whose administrators are trusted (a Mattermost or webhook receiver on the internal network). Never on a shared instance.
   */
  alerts: { allowPrivateTargets: e.ALERTS_ALLOW_PRIVATE_TARGETS === 'true' },
  /** `custom_domain` module: the CNAME target shown to customers and the optional Dokploy registration (see dokploySettings). */
  customDomain: { cnameTarget: cnameTarget(e, e.PUBLIC_URL ?? 'http://localhost:3000'), dokploy: dokploySettings(e) },
  /** Plan name given to new organizations and to those whose subscription ends (the free tier). Unset = no plan. */
  defaultPlan: e.DEFAULT_PLAN || undefined,
  /** FR-ORG-14: self-serve billing, enabled when both Stripe secrets are set (multi mode only). */
  stripe: e.STRIPE_SECRET_KEY ? { secretKey: e.STRIPE_SECRET_KEY, webhookSecret: required('STRIPE_WEBHOOK_SECRET'), apiBase: (e.STRIPE_API_BASE ?? 'https://api.stripe.com').replace(/\/$/, '') } : undefined,
  /** GitHub REST API of the per-project integration: GitHub Enterprise Server answers on https://<host>/api/v3. */
  githubApiUrl: (e.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
  /** Contract texts of the hosted offer: dpa.fr.md, dpa.en.md and subprocessors.json (default: legal/ next to dist/). */
  legalDir: e.LEGAL_DIR || fileURLToPath(new URL('../legal', import.meta.url)),
  dashboardDir: e.DASHBOARD_DIR || undefined,
  playerDir: e.PLAYER_DIR || undefined,
  playerOrigin: undefined as string | undefined, // set below
  sdkDir: e.SDK_DIR || undefined,
  /** Marketing site (build of the sheeptrack-site repository, in SITE_DIR) on /fr and /en, with `/` sent there when signed out. Off by default: self-hosted instances keep the dashboard on `/`. */
  frontOffice: e.FRONT_OFFICE === 'true',
  siteDir: e.SITE_DIR || undefined,
  /**
   * AI session summaries (`ai_replay` module, ee/): the instance's Anthropic API key (Claude Console). Unset = the feature answers
   * "not configured". The monthly cap per organization is an operator setting stored in the database (Administration > AI summaries).
   * ANTHROPIC_BASE_URL is only for a gateway or proxy in front of the Anthropic API.
   */
  replayAi: {
    apiKey: e.ANTHROPIC_API_KEY?.trim() || undefined,
    baseUrl: trimTrailingSlashes(e.ANTHROPIC_BASE_URL?.trim() ?? '') || undefined,
  },
};

/** Optional absolute URL of a second host serving /player (SEC-07): the dashboard then embeds the player with allow-same-origin, which is only safe on another origin. */
function playerOrigin(): string | undefined {
  if (!e.PLAYER_ORIGIN) return undefined;
  // A bare host ("player.example.com") gets the scheme of PUBLIC_URL instead of crash-looping the app.
  const o = new URL(e.PLAYER_ORIGIN.includes('://') ? e.PLAYER_ORIGIN : `${new URL(config.publicUrl).protocol}//${e.PLAYER_ORIGIN}`).origin;
  if (o === new URL(config.publicUrl).origin) throw new Error('PLAYER_ORIGIN must differ from PUBLIC_URL (same origin + allow-same-origin would expose the dashboard cookies)');
  return o;
}
config.playerOrigin = playerOrigin();

export const secureCookies = config.publicUrl.startsWith('https://');
