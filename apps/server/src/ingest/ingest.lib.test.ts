import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { evaluateFlag, type FlagDefinition } from '@sheeptrack/protocol';
import {
  TtlCache, cleanEvent, cohortIds, consoleLevels, consentAllows, errorFingerprint, flagProps, inflate, isCheckpoint, isServerOnly, originAllowed, parseBatch, parseUA, resolveCohorts,
} from './ingest.lib.js';

const ev = (over: Record<string, unknown> = {}) => ({ id: '0192f1c2-7b1e-7c3a-9a55-3f1d2c0e8b11', event: '$pageview', ts: '2026-10-20T10:12:03.120Z', distinct_id: 'anon_1', ...over });

test('inflate: gzip detected by magic bytes, plain passthrough, size caps', async () => {
  const body = Buffer.from(JSON.stringify({ a: 1 }));
  assert.deepEqual(await inflate(gzipSync(body), 1000), body);
  assert.deepEqual(await inflate(body, 1000), body);
  await assert.rejects(inflate(gzipSync(Buffer.alloc(5000)), 1000), { status: 413 });
  await assert.rejects(inflate(gzipSync(Buffer.alloc(64 * 1_048_576)), 8 * 1_048_576), { status: 413 }); // 64 MiB bomb, ~64 KiB gzipped
  await assert.rejects(inflate(Buffer.alloc(2000), 1000), { status: 413 });
  await assert.rejects(inflate(Buffer.from([0x1f, 0x8b, 1, 2, 3]), 1000), { status: 400 });
});

test('cleanEvent / parseBatch: invalid events dropped one by one, future ts clamped', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  assert.ok(cleanEvent(ev(), now));
  assert.equal(cleanEvent(ev({ id: 'not-a-uuid' }), now), null);
  assert.equal(cleanEvent(ev({ ts: 'yesterday' }), now), null);
  assert.equal(cleanEvent(ev({ props: [1] }), now), null);
  assert.equal(cleanEvent(ev({ environment: 'staging' }), now), null);
  assert.equal(cleanEvent(ev({ ts: '2030-01-01T00:00:00Z' }), now)!.at.getTime(), now);
  assert.equal(cleanEvent(ev({ ts: '2030-01-01T00:00:00Z' }), now)!.clamped, true);
  assert.equal(cleanEvent(ev(), now)!.clamped, undefined);
  const b = parseBatch({ api_key: 'pk_x', batch: [ev(), { nope: true }, ev({ distinct_id: '' })] });
  assert.equal(b.events.length, 1);
  assert.equal(b.rejected, 2);
  assert.equal(b.apiKey, 'pk_x');
  assert.throws(() => parseBatch({ batch: 'x' }), { status: 400 });
});

test('originAllowed: exact, wildcard subdomain, app id, dev mode', () => {
  const p = { allowedOrigins: ['https://www.a.fr', 'https://*.b.fr'], allowedAppIds: ['fr.sheep.app'] };
  assert.ok(originAllowed(p, 'https://www.a.fr'));
  assert.ok(originAllowed(p, 'https://x.b.fr'));
  assert.ok(!originAllowed(p, 'https://evilb.fr'));
  assert.ok(!originAllowed(p, 'http://x.b.fr'));
  assert.ok(!originAllowed(p, 'https://a.fr'));
  assert.ok(originAllowed(p, undefined, 'fr.sheep.app'));
  assert.ok(!originAllowed(p, undefined, 'other.app'));
  assert.ok(!originAllowed(p));
  assert.ok(originAllowed({ allowedOrigins: [], allowedAppIds: [] }));
});

test('parseUA', () => {
  assert.deepEqual(parseUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'),
    { browser: 'Chrome', browser_version: '130.0.0.0', os: 'Windows', os_version: '10.0' });
  assert.deepEqual(parseUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'),
    { browser: 'Safari', browser_version: '17.4', os: 'iOS', os_version: '17.4' });
  assert.equal(parseUA('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36').os, 'Android');
  assert.equal(parseUA('Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0').browser, 'Firefox');
});

test('errorFingerprint: stable across numbers, explicit fingerprint wins', () => {
  const a = errorFingerprint({ type: 'TypeError', message: 'x is undefined at 12', stack: 'TypeError\n    at f (app.js:10:5)' });
  const b = errorFingerprint({ type: 'TypeError', message: 'x is undefined at 99', stack: 'TypeError\n    at f (app.js:11:7)' });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(a.title, 'TypeError: x is undefined at 12');
  assert.notEqual(a.fingerprint, errorFingerprint({ type: 'RangeError', message: 'x is undefined at 12' }).fingerprint);
  assert.equal(errorFingerprint({ fingerprint: 'abc' }).fingerprint, 'abc');
});

test('consentAllows (FR-CMP-08)', () => {
  const now = Date.parse('2026-10-20T00:00:00Z');
  const policy = { version: 2, validityDays: 180 };
  const log = { choices: { replay: true }, ts: new Date(now - 86_400_000), policyVersion: 2 };
  const state = { id: 'c1', categories: { replay: true } };
  assert.ok(consentAllows('replay', state, policy, log, now));
  assert.ok(!consentAllows('replay', { id: 'c1', categories: {} }, policy, log, now), 'client must claim it');
  assert.ok(!consentAllows('replay', state, policy, null, now), 'no log');
  assert.ok(!consentAllows('replay', state, policy, { ...log, choices: { replay: false } }, now), 'log says no (withdrawn)');
  assert.ok(!consentAllows('replay', state, policy, { ...log, ts: new Date(now - 200 * 86_400_000) }, now), 'expired');
  assert.ok(!consentAllows('replay', state, policy, { ...log, policyVersion: 1 }, now), 'older policy version');
  assert.ok(!consentAllows('replay', { categories: { replay: true } }, policy, log, now), 'no consent id');
  assert.ok(consentAllows('replay', state, null, null, now), 'no SheepTrack consent config: client claim');
  assert.ok(!consentAllows('replay', undefined, null, null, now));
});

test('cohorts: $cohort conditions resolved server-side, then evaluateFlag', () => {
  const flag: FlagDefinition = { key: 'beta', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: '$cohort', operator: 'in', value: ['c1', 'c2'] }] }] };
  assert.deepEqual(cohortIds([flag]), ['c1', 'c2']);
  assert.ok(isServerOnly(flag));
  assert.ok(isServerOnly({ ...flag, groups: [{ conditions: [{ property: 'email', operator: 'eq', value: 'a@b.c' }] }] }));
  assert.ok(isServerOnly({ ...flag, groups: [{ conditions: [{ property: 'country', operator: 'eq', value: 'FR' }] }] }));
  assert.ok(!isServerOnly({ ...flag, groups: [{ conditions: [{ property: 'plan', operator: 'eq', value: 'pro' }] }] }));
  const run = (members: string[], f = flag) => { const r = resolveCohorts(f, new Set(members)); return evaluateFlag(r.flag, 'u1', r.props).enabled; };
  assert.equal(run(['c2']), true);
  assert.equal(run([]), false);
  const nin: FlagDefinition = { ...flag, groups: [{ conditions: [{ property: '$cohort', operator: 'nin', value: 'c1' }] }] };
  assert.equal(run(['c1'], nin), false);
  assert.equal(run(['c9'], nin), true);
});

test('flagProps: ids and e-mail never come from the caller (no membership oracle)', () => {
  const p = flagProps({ plan: 'pro', email: 'victim@x.io', $email: 'v@x.io', distinct_id: 'victim', $distinct_id: 'victim', country: 'US' }, { email: 'me@x.io' }, 'me', 'FR');
  assert.deepEqual(p, { plan: 'pro', email: 'me@x.io', country: 'FR', distinct_id: 'me', $distinct_id: 'me' });
  assert.equal(flagProps({ email: 'victim@x.io' }, {}, 'me').email, undefined);
  const flag: FlagDefinition = { key: 'f', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'email', operator: 'eq', value: 'victim@x.io' }] }] };
  assert.equal(evaluateFlag(flag, 'me', flagProps({ email: 'victim@x.io' }, {}, 'me')).enabled, false);
});

test('TtlCache: loads once per ttl, caches null, sweeps expired entries', async () => {
  const c = new TtlCache<string | null>(1000);
  let loads = 0;
  const load = async () => { loads++; return null; };
  assert.equal(await c.get('k', load, 0), null);
  assert.equal(await c.get('k', load, 999), null);
  assert.equal(loads, 1);
  await c.get('k', load, 1000);
  assert.equal(loads, 2);
  c.set('x', 'v', 0);
  assert.equal(await c.get('x', load, 500), 'v');
  c.sweep(5000);
  await c.get('x', load, 5000);
  assert.equal(loads, 3);
});

test('isCheckpoint: first chunk, DOM chunk with an rrweb full snapshot, frames chunk with a frame', () => {
  assert.equal(isCheckpoint('dom', 0, { events: [] }), true);
  assert.equal(isCheckpoint('dom', 3, { events: [{ type: 3 }, { type: 4 }, { type: 2 }] }), true);
  assert.equal(isCheckpoint('dom', 3, { events: [{ type: 3 }, { type: 4 }] }), false);
  assert.equal(isCheckpoint('dom', 3, { events: [{ type: 2 }, { type: 3 }] }), false, 'snapshot whose Meta ended the previous chunk');
  assert.equal(isCheckpoint('dom', 3, { events: [{ type: 2 }, { type: 4 }] }), false, 'Meta after the snapshot');
  assert.equal(isCheckpoint('dom', 3, { events: 'x' }), false);
  assert.equal(isCheckpoint('frames', 2, { events: [], frames: [{}] }), true);
  assert.equal(isCheckpoint('frames', 2, { events: [{ type: 2 }], frames: [] }), false);
});

test('consoleLevels keeps known levels, false, or nothing (SDK default)', () => {
  assert.deepEqual(consoleLevels(['error', 'bogus', 'log', 'error']), ['log', 'error']);
  assert.equal(consoleLevels(false), false);
  assert.equal(consoleLevels(undefined), undefined);
  assert.equal(consoleLevels('warn'), undefined);
  assert.deepEqual(consoleLevels([]), []);
});
