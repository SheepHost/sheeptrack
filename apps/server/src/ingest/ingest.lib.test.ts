import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { evaluateFlag, type FlagDefinition } from '@sheeptrack/protocol';
import {
  SESSION_ID_RE, TtlCache, cleanEvent, cohortIds, consoleLevels, consentAllows, errorFingerprint, flagProps, inflate, isCheckpoint, isServerOnly, normalizeErrorMessage, normalizeStackFrame, originAllowed, parseBatch, parseUA, resolveCohorts, stackFrames,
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
  // Past: a device clock stuck at 1970 is clamped to now, the first plausible instant (2000-01-01) is kept as is.
  assert.equal(cleanEvent(ev({ ts: '1970-01-01T00:00:00Z' }), now)!.at.getTime(), now);
  assert.equal(cleanEvent(ev({ ts: '1999-12-31T23:59:59.999Z' }), now)!.clamped, true);
  assert.equal(cleanEvent(ev({ ts: '2000-01-01T00:00:00Z' }), now)!.clamped, undefined);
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

const fp = (props: Record<string, unknown>) => errorFingerprint({ type: 'TypeError', message: "Cannot read properties of undefined (reading 'id')", ...props }).fingerprint;
const v8 = (fn: string, file: string, pos = '1:2345', origin = 'https://shop.example.com') => `TypeError: boom\n    at ${fn} (${origin}/assets/${file}:${pos})\n    at https://shop.example.com/assets/vendor-aaaa1111.js:2:9`;

test('errorFingerprint: the same bug keeps one fingerprint across deployments (minified names, hashed files, positions)', () => {
  const builds = [
    v8('Ut', 'index-Dk9HfQzL.js'),
    v8('e', 'index-BvX3Xq2P.js', '1:98765'),
    v8('xy', 'index-a1b2c3d4.js', '7:3'),
    v8('Ut', 'index-DkxHfQzL.js'), // base64url hash without any digit
    v8('async $e_', 'index-Dk9-HfQz.js'), // base64url hash containing a dash
    v8('t', 'index-Zz8_HfqA.js', '1:2', 'https://preview-42.example.com'), // underscore + other origin (preview deployment)
    v8('Ut', 'index-Dk9HfQzL.js?v=2#frag'), // query / hash
    v8('Ut', 'index.0a1b2c3d4e5f.js'), // webpack contenthash
    v8('Ut', 'index.js'), // unhashed build
  ];
  const fps = builds.map((stack) => fp({ stack }));
  assert.equal(new Set(fps).size, 1, `fingerprints differ: ${JSON.stringify(fps)}`);
  // Minified receiver of a readable method name: `e.handleClick` / `t.handleClick`
  assert.equal(fp({ stack: v8('e.handleClick', 'index-Dk9HfQzL.js') }), fp({ stack: v8('t.handleClick', 'index-BvX3Xq2P.js') }));
  // Firefox / Safari frame shape
  assert.equal(fp({ stack: 'Ut@https://x.test/assets/index-Dk9HfQzL.js:1:2345\nfoo@https://x.test/a.js:1:1' }), fps[0]);
  assert.equal(fp({ stack: '@https://x.test/assets/index-BvX3Xq2P.js:1:99' }), fp({ stack: 'q@https://x.test/assets/index-Dk9HfQzL.js:5:5' }));
});

test('errorFingerprint: genuinely different bugs stay separate', () => {
  const base = fp({ stack: v8('Ut', 'index-Dk9HfQzL.js') });
  assert.notEqual(fp({ stack: v8('Ut', 'checkout-Dk9HfQzL.js') }), base, 'other file');
  assert.notEqual(fp({ stack: v8('Ut', 'index-Dk9HfQzL.js').replace('/assets/', '/lib/') }), base, 'other directory');
  assert.notEqual(fp({ stack: v8('addToCart', 'index-Dk9HfQzL.js') }), base, 'readable function names are kept');
  assert.notEqual(fp({ stack: v8('Ut', 'index-Dk9HfQzL.js'), message: 'other message' }), base);
  assert.notEqual(fp({ stack: v8('Ut', 'index-Dk9HfQzL.js'), type: 'RangeError' }), base);
  // camelCase / PascalCase / dotted / versioned file names are not mistaken for hashes
  const file = (f: string) => fp({ stack: `E\n at addToCart (https://x.test/src/${f}:1:1)` });
  assert.equal(new Set(['userProfile.js', 'orderList.js', 'ProductCard.js', 'app.component.js', 'app.service.js', 'jquery-3.6.0.min.js', 'getUserById.js'].map(file)).size, 7);
  assert.equal(normalizeStackFrame('at handler (https://x.test/src/app.component.ts:1:1)'), 'handler|/src/app.component.ts');
  assert.equal(normalizeStackFrame('at handler (https://x.test/src/jquery-3.6.0.min.js:1:1)'), 'handler|/src/jquery-3.6.0.min.js');
});

test('errorFingerprint: a hashed URL in the message does not split issues either', () => {
  const m = (file: string) => fp({ message: `Failed to fetch dynamically imported module: https://x.test/assets/${file}.` });
  assert.equal(m('page-Dk9HfQzL.js'), m('page-BvX3Xq2P.js'));
  assert.notEqual(m('page-Dk9HfQzL.js'), m('other-Dk9HfQzL.js'));
  assert.equal(normalizeErrorMessage('Loading chunk 12 failed (0x1F) https://a.test/c/1700000000.js?x=1'), 'Loading chunk 0 failed (X) /c/.js');
});

test('errorFingerprint: edge inputs (no stack, header only, empty message, junk, truncation)', () => {
  assert.match(fp({}), /^[0-9a-f]{32}$/);
  assert.equal(fp({ stack: '' }), fp({}));
  assert.equal(fp({ stack: 'TypeError: boom' }), fp({}), 'header-only stack has no frame');
  assert.equal(fp({ stack: '\n\n   \n' }), fp({}));
  assert.equal(errorFingerprint({}).title, 'Error: ');
  assert.equal(errorFingerprint({ message: 'x'.repeat(1000) }).title.length, 200);
  assert.deepEqual(stackFrames('', 3), []);
  assert.deepEqual(stackFrames('E: x', 3), []);
  assert.deepEqual(stackFrames('E: msg@home\n    at alpha (f.js:1:1)\n    at beta (g.js:2:2)\n    at gamma (h.js:3:3)', 2), ['alpha|f.js', 'beta|g.js'], 'header skipped even with an @, capped at max');
  assert.deepEqual(stackFrames('a (f.js:1:1)', 3), [], 'not a frame');
  assert.equal(normalizeStackFrame('at <anonymous>'), '?|<anonymous>');
  assert.equal(normalizeStackFrame('at new CartService (https://x.test/a-Dk9HfQzL.js:1:1)'), 'CartService|/a.js');
  assert.equal(normalizeStackFrame('#0      main (package:app/main.dart:12:3)'), 'main|package:app/main.dart');
  assert.equal(fp({ stack: 'E\n at com.shop.Cart.add(Cart.kt:12)' }), fp({ stack: 'E\n at com.shop.Cart.add(Cart.kt:99)' }));
  // an explicit fingerprint still wins, truncated to the column budget
  assert.equal(errorFingerprint({ fingerprint: 'a'.repeat(200), stack: v8('Ut', 'x-Dk9HfQzL.js') }).fingerprint, 'a'.repeat(128));
});

test('errorFingerprint: hash stripping holds for random bundler hashes (seeded, deterministic)', () => {
  let seed = 0x9e3779b9; // mulberry32: an LCG's low-quality output would skew the case/digit mix of the hashes
  const rnd = () => {
    let t = (seed = (seed + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const b64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';
  const hash = (n: number, cs: string) => Array.from({ length: n }, () => cs[Math.floor(rnd() * cs.length)]).join('');
  const reference = normalizeStackFrame('at f (https://x.test/assets/index.js:1:1)');
  let missed = 0;
  const N = 5000;
  for (let i = 0; i < N; i++) {
    if (normalizeStackFrame(`at f (https://x.test/assets/index-${hash(8, b64)}.js:1:1)`) !== reference) missed++;
  }
  // Only the ~0.1 % of hashes made of lowercase letters only (and a few with a dash) survive; a regression of the heuristic would show up here.
  assert.ok(missed / N < 0.003, `${missed}/${N} vite-style hashes not stripped`);
  for (let i = 0; i < 1000; i++) assert.equal(normalizeStackFrame(`at f (https://x.test/assets/index.${hash(8, '0123456789abcdef')}.js:1:1)`), reference);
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

test('SESSION_ID_RE: safe charset, never a dot segment (it ends up in S3 keys)', () => {
  for (const ok of ['abc', 'a.b', 'a..b', '.hidden', '..x', 'x..', 'A_b-1']) assert.ok(SESSION_ID_RE.test(ok), ok);
  for (const bad of ['.', '..', '', 'a/b', 'a b', 'x'.repeat(201)]) assert.ok(!SESSION_ID_RE.test(bad), JSON.stringify(bad));
  assert.ok(SESSION_ID_RE.test('x'.repeat(200)));
});
