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
  const dev = loadConfig({ PUBLIC_URL: 'http://localhost:3000', NODE_ENV: undefined, S3_ACCESS_KEY: undefined, S3_SECRET_KEY: undefined });
  assert.equal(dev.status, 0, dev.stderr);
  assert.deepEqual(JSON.parse(dev.stdout), { endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION ?? 'us-east-1', bucket: process.env.S3_BUCKET ?? 'sheeptrack', accessKeyId: '', secretAccessKey: '' });
});
