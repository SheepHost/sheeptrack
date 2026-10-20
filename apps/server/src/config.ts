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
  consentLogRetentionDays: Number(e.CONSENT_LOG_RETENTION_DAYS ?? 395),
  s3: {
    endpoint: e.S3_ENDPOINT || undefined,
    region: e.S3_REGION ?? 'us-east-1',
    bucket: e.S3_BUCKET ?? 'sheeptrack',
    accessKeyId: e.S3_ACCESS_KEY ?? '',
    secretAccessKey: e.S3_SECRET_KEY ?? '',
  },
  dashboardDir: e.DASHBOARD_DIR || undefined,
  playerDir: e.PLAYER_DIR || undefined,
  sdkDir: e.SDK_DIR || undefined,
};

export const secureCookies = config.publicUrl.startsWith('https://');
