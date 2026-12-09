import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { requireInProduction } from './config.js';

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
