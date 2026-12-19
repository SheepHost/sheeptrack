import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { backupS3Settings, cnameTarget, dokploySettings, parseTrustProxy, requireInProduction } from './config.js';

test('requireInProduction: production refuses a missing, empty or blank value with a clear message', () => {
  for (const v of [undefined, '', '   ']) {
    assert.throws(() => requireInProduction('S3_ACCESS_KEY', v, true, 'replays need it'), /S3_ACCESS_KEY is required in production: replays need it/);
  }
});

test('requireInProduction: production accepts a value; dev and test stay permissive', () => {
  assert.equal(requireInProduction('S3_SECRET_KEY', 'k', true, 'x'), 'k');
  assert.equal(requireInProduction('S3_SECRET_KEY', undefined, false, 'x'), '');
  assert.equal(requireInProduction('S3_SECRET_KEY', '', false, 'x'), '');
  assert.equal(requireInProduction('S3_SECRET_KEY', 'k', false, 'x'), 'k');
});

/** Loads config.js in a fresh process: the module reads process.env once at import. */
function loadConfig(env: Record<string, string | undefined>) {
  const url = new URL('./config.js', import.meta.url).href;
  const base = { ...process.env, PUBLIC_URL: 'https://sheeptrack.example.com', JWT_SECRET: 'j'.repeat(40), ENCRYPTION_KEY: 'e'.repeat(40) };
  const merged: Record<string, string | undefined> = { ...base, ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return spawnSync(process.execPath, ['--input-type=module', '-e', `const { config } = await import(${JSON.stringify(url)}); process.stdout.write(JSON.stringify(config.s3));`], { env: merged as NodeJS.ProcessEnv, encoding: 'utf8' });
}

test('config: production (https PUBLIC_URL) refuses to start without S3 keys, naming the variable', () => {
  const r = loadConfig({ S3_ACCESS_KEY: undefined, S3_SECRET_KEY: 'secret' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /S3_ACCESS_KEY is required in production/);
  const r2 = loadConfig({ S3_ACCESS_KEY: 'key', S3_SECRET_KEY: '' });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /S3_SECRET_KEY is required in production/);
});

test('config: production starts with both S3 keys; dev and test start without', () => {
  assert.equal(loadConfig({ S3_ACCESS_KEY: 'key', S3_SECRET_KEY: 'secret' }).status, 0);
  // The environment of the test run must not leak in: S3_ENDPOINT unset makes JSON.stringify drop the key.
  const dev = loadConfig({ PUBLIC_URL: 'http://localhost:3000', NODE_ENV: undefined, S3_ACCESS_KEY: undefined, S3_SECRET_KEY: undefined, S3_ENDPOINT: undefined, S3_REGION: undefined, S3_BUCKET: undefined });
  assert.equal(dev.status, 0, dev.stderr);
  assert.deepEqual(JSON.parse(dev.stdout), { region: 'us-east-1', bucket: 'sheeptrack', connectTimeoutMs: 5000, requestTimeoutMs: 30000, maxSockets: 64, accessKeyId: '', secretAccessKey: '' });
  const custom = loadConfig({ PUBLIC_URL: 'http://localhost:3000', S3_ENDPOINT: 'http://s3:9000', S3_REGION: 'eu-west-1', S3_BUCKET: 'b', S3_ACCESS_KEY: undefined, S3_SECRET_KEY: undefined });
  assert.deepEqual(JSON.parse(custom.stdout), { endpoint: 'http://s3:9000', region: 'eu-west-1', bucket: 'b', connectTimeoutMs: 5000, requestTimeoutMs: 30000, maxSockets: 64, accessKeyId: '', secretAccessKey: '' });
});

test('config: S3 timeouts and pool size come from the environment and reject bad values', () => {
  const ok = loadConfig({ PUBLIC_URL: 'http://localhost:3000', S3_CONNECT_TIMEOUT_MS: '100', S3_REQUEST_TIMEOUT_MS: '1000', S3_MAX_SOCKETS: '1' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /"connectTimeoutMs":100,"requestTimeoutMs":1000,"maxSockets":1/);
  for (const bad of [{ S3_CONNECT_TIMEOUT_MS: '99' }, { S3_REQUEST_TIMEOUT_MS: '0' }, { S3_MAX_SOCKETS: '0' }, { S3_MAX_SOCKETS: 'x' }]) {
    assert.notEqual(loadConfig({ PUBLIC_URL: 'http://localhost:3000', ...bad }).status, 0, JSON.stringify(bad));
  }
});

test('config: NODE_ENV=production alone does not switch on the strict checks (root docker-compose quickstart: http PUBLIC_URL, change-me secrets)', () => {
  // deploy/Dockerfile sets NODE_ENV=production; docker-compose.yml builds it with http://localhost and these default secrets.
  const quickstart = loadConfig({
    NODE_ENV: 'production', PUBLIC_URL: 'http://localhost:3000',
    JWT_SECRET: 'local-dev-jwt-secret-change-me-32-chars', ENCRYPTION_KEY: 'local-dev-encryption-key-change-me-32',
    S3_ACCESS_KEY: 'sheeptrack', S3_SECRET_KEY: 'sheeptrack-secret',
  });
  assert.equal(quickstart.status, 0, quickstart.stderr);
  // ... and without S3 keys either: the S3 requirement follows the same https-only condition.
  const noKeys = loadConfig({ NODE_ENV: 'production', PUBLIC_URL: 'http://localhost:3000', S3_ACCESS_KEY: undefined, S3_SECRET_KEY: undefined });
  assert.equal(noKeys.status, 0, noKeys.stderr);
});

test('config: an https PUBLIC_URL still refuses change-me secrets, whatever NODE_ENV says', () => {
  for (const NODE_ENV of ['production', undefined]) {
    const r = loadConfig({ NODE_ENV, JWT_SECRET: 'local-dev-jwt-secret-change-me-32-chars', S3_ACCESS_KEY: 'key', S3_SECRET_KEY: 'secret' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /JWT_SECRET must be a random string/);
  }
});

const live = { endpoint: 'http://s3:9000', region: 'eu-west-1', bucket: 'live', accessKeyId: 'app-key', secretAccessKey: 'app-secret', connectTimeoutMs: 5000, requestTimeoutMs: 30000, maxSockets: 64 };

test('backupS3Settings: no BACKUP_S3_* variable (or blank ones) keeps the dumps in the live bucket', () => {
  assert.equal(backupS3Settings({}, live), undefined);
  assert.equal(backupS3Settings({ BACKUP_S3_BUCKET: '', BACKUP_S3_ENDPOINT: '  ' }, live), undefined);
});

test('backupS3Settings: a bucket alone reuses the live endpoint, region and keys', () => {
  assert.deepEqual(backupS3Settings({ BACKUP_S3_BUCKET: ' dumps ' }, live), { ...live, bucket: 'dumps' });
});

test('backupS3Settings: its own endpoint, region and keys override the live ones', () => {
  const r = backupS3Settings({ BACKUP_S3_BUCKET: 'dumps', BACKUP_S3_ENDPOINT: 'https://other:9000', BACKUP_S3_REGION: 'auto', BACKUP_S3_ACCESS_KEY: 'bk', BACKUP_S3_SECRET_KEY: 'bs' }, live);
  // The timeouts and the socket limit are the live store's: only the target changes.
  assert.deepEqual(r, { ...live, endpoint: 'https://other:9000', region: 'auto', bucket: 'dumps', accessKeyId: 'bk', secretAccessKey: 'bs' });
});

test('backupS3Settings: a variable without the bucket, or one key without the other, stops startup', () => {
  assert.throws(() => backupS3Settings({ BACKUP_S3_ACCESS_KEY: 'k', BACKUP_S3_SECRET_KEY: 's' }, live), /BACKUP_S3_ACCESS_KEY, BACKUP_S3_SECRET_KEY set without BACKUP_S3_BUCKET/);
  assert.throws(() => backupS3Settings({ BACKUP_S3_ENDPOINT: 'http://x' }, live), /BACKUP_S3_ENDPOINT set without BACKUP_S3_BUCKET/);
  assert.throws(() => backupS3Settings({ BACKUP_S3_BUCKET: 'd', BACKUP_S3_ACCESS_KEY: 'k' }, live), /must be set together/);
  assert.throws(() => backupS3Settings({ BACKUP_S3_BUCKET: 'd', BACKUP_S3_SECRET_KEY: 's' }, live), /must be set together/);
});

test('parseTrustProxy: empty, unset and blank mean no trusted proxy', () => {
  for (const v of [undefined, '', '  ', ' , ']) assert.equal(parseTrustProxy(v), false);
});

test('parseTrustProxy: keeps a list of addresses and subnets, trimmed', () => {
  assert.deepEqual(parseTrustProxy('172.18.0.2'), ['172.18.0.2']);
  assert.deepEqual(parseTrustProxy(' 172.18.0.2 , loopback,10.0.0.0/8 '), ['172.18.0.2', 'loopback', '10.0.0.0/8']);
  assert.deepEqual(parseTrustProxy('::1, 2001:db8::/32, 192.168.0.0/16'), ['::1', '2001:db8::/32', '192.168.0.0/16']);
});

test('parseTrustProxy: values that trust every sender are refused, alone or in a list', () => {
  for (const v of ['true', 'TRUE', '*', 'all', '0.0.0.0/0', '::/0', '10.0.0.0/00', '172.18.0.2, 0.0.0.0/0']) {
    assert.throws(() => parseTrustProxy(v), /would trust every sender/, v);
  }
  // A prefix that merely ends in 0 is not a /0 range.
  assert.deepEqual(parseTrustProxy('10.0.0.0/10'), ['10.0.0.0/10']);
});

test('dokploySettings: none set = manual mode; a partial set stops startup, naming what is missing', () => {
  assert.equal(dokploySettings({}), undefined);
  assert.equal(dokploySettings({ DOKPLOY_URL: '  ', DOKPLOY_API_KEY: '' }), undefined);
  assert.throws(() => dokploySettings({ DOKPLOY_URL: 'https://dokploy.example.com' }), /DOKPLOY_API_KEY, DOKPLOY_APPLICATION_ID or DOKPLOY_COMPOSE_ID/);
  assert.throws(() => dokploySettings({ DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c' }), /need DOKPLOY_URL as well/);
  assert.throws(() => dokploySettings({ DOKPLOY_URL: 'https://d.example.com', DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c', DOKPLOY_APPLICATION_ID: 'a' }), /not both/);
  assert.throws(() => dokploySettings({ DOKPLOY_URL: 'dokploy.example.com', DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c' }), /not a URL/);
  assert.throws(() => dokploySettings({ DOKPLOY_URL: 'ftp://d.example.com', DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c' }), /http\(s\)/);
  assert.throws(() => dokploySettings({ DOKPLOY_URL: 'https://d.example.com', DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c', DOKPLOY_PORT: '0' }), /DOKPLOY_PORT/);
  assert.deepEqual(dokploySettings({ DOKPLOY_URL: 'https://d.example.com/', DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c' }),
    { url: 'https://d.example.com', apiKey: 'k', target: { kind: 'compose', composeId: 'c', serviceName: 'app' }, port: 3000 });
  assert.deepEqual(dokploySettings({ DOKPLOY_URL: 'http://10.0.0.2:3000', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'a', DOKPLOY_PORT: '8080' }),
    { url: 'http://10.0.0.2:3000', apiKey: 'k', target: { kind: 'application', applicationId: 'a' }, port: 8080 });
  const url = (u: string) => dokploySettings({ DOKPLOY_URL: u, DOKPLOY_API_KEY: 'k', DOKPLOY_COMPOSE_ID: 'c' })?.url;
  assert.equal(url('https://d.example.com/dokploy///'), 'https://d.example.com/dokploy');
  assert.equal(url('https://d.example.com/dokploy'), 'https://d.example.com/dokploy');
  // Long runs of slashes, at the end or not, are handled in linear time (the old /\/+$/ was quadratic).
  for (const [u, want] of [
    ['https://d.example.com/' + '/'.repeat(100_000), 'https://d.example.com'],
    ['https://d.example.com/' + '/'.repeat(100_000) + 'a', 'https://d.example.com/' + '/'.repeat(100_000) + 'a'],
  ]) {
    const t = performance.now();
    assert.equal(url(u), want);
    assert.ok(performance.now() - t < 500, `took ${performance.now() - t} ms`);
  }
});

test('cnameTarget: defaults to the host of PUBLIC_URL; an explicit value must be a bare host name', () => {
  assert.equal(cnameTarget({}, 'https://analytics.example.com'), 'analytics.example.com');
  assert.equal(cnameTarget({ CUSTOM_DOMAIN_CNAME_TARGET: ' Ingest.Example.com. ' }, 'https://analytics.example.com'), 'ingest.example.com');
  for (const bad of ['https://ingest.example.com', 'ingest.example.com:443', 'ingest example.com', 'ingest.example.com/x']) {
    assert.throws(() => cnameTarget({ CUSTOM_DOMAIN_CNAME_TARGET: bad }, 'https://a.example.com'), /bare host name/, bad);
  }
});
