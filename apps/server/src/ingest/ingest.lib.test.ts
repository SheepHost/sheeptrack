import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { evaluateFlag, type FlagDefinition } from '@sheeptrack/protocol';
import { isStorableText } from '../core/text.js';
import {
  MAX_FRAME_LINE, MAX_SEQ, MAX_STACK_LINES, fromDevice, MIN_TS_MS, SESSION_ID_RE, TtlCache, clampTs, cleanEvent, cohortIds, consoleLevels, consentAllows, errorFingerprint, boundedProps, flagProps, inflate, isCheckpoint, isServerOnly, mapUrls, narrowStrict,
  MAX_UA_CHARS, clockOffset, isId, parseIsoTs, normalizeErrorMessage, normalizeStackFrame, originAllowed, refererOrigin, parseBatch, parseConsentReceipt, parseSeq, parseUA, resolveCohorts, splitStackFrame, stackFrames, withdrawChoices,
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

test('refererOrigin: http(s) origin of the header, nothing otherwise', () => {
  assert.equal(refererOrigin('https://a.fr/p?q=1#h'), 'https://a.fr');
  assert.equal(refererOrigin('http://a.fr:8080/'), 'http://a.fr:8080');
  assert.equal(refererOrigin('ftp://a.fr/'), undefined);
  assert.equal(refererOrigin(''), undefined);
  assert.equal(refererOrigin(undefined), undefined);
  assert.equal(refererOrigin(['https://a.fr/']), undefined);
  assert.equal(refererOrigin(`https://a.fr/${'x'.repeat(2048)}`), undefined);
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

test('parseUA: reads a bounded prefix, so a huge header stays cheap and edge cases hold', () => {
  const ok = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36';
  assert.deepEqual(parseUA(''), {});
  // Exactly at the limit: the token ends on the last character read, one past it is cut.
  const atLimit = 'x'.repeat(MAX_UA_CHARS - 'Firefox/9'.length) + 'Firefox/9';
  assert.equal(parseUA(atLimit).browser_version, '9');
  assert.equal(parseUA(atLimit + 'Firefox/1').browser_version, '9');
  assert.equal(parseUA('x'.repeat(MAX_UA_CHARS) + ok).browser, undefined);
  for (const hostile of ['iPhone'.repeat(3000), 'Version/1.'.repeat(1600), 'Version/1 '.repeat(1600)]) {
    const t0 = performance.now();
    parseUA(hostile);
    assert.ok(performance.now() - t0 < 20, 'bounded');
  }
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
  // What survives: hashes of lowercase letters only (0.07 %), lowercase letters then digits (`jjfrdb40`) and the ~0.3 % of mixed-case
  // ones that read as words (`sqiujZow`, kept on purpose so that `Checkout.js` is not stripped); a regression of the heuristic would show up here.
  assert.ok(missed / N < 0.012, `${missed}/${N} vite-style hashes not stripped`);
  for (let i = 0; i < 1000; i++) assert.equal(normalizeStackFrame(`at f (https://x.test/assets/index.${hash(8, '0123456789abcdef')}.js:1:1)`), reference);
});

test('errorFingerprint: readable file names are not hashes (PascalCase chunks, name+year), real hashes still are', () => {
  const frame = (file: string) => normalizeStackFrame(`at f (https://x.test/assets/${file}:1:1)`);
  // Vite names a chunk after its component: `Checkout.js`, `Checkout-Dk9HfQzL.js`. None of them may collapse into `/assets/.js`.
  for (const [file, key] of [
    ['Checkout.js', '/assets/Checkout.js'], ['Settings.js', '/assets/Settings.js'], ['Products.js', '/assets/Products.js'],
    ['Checkout-Dk9HfQzL.js', '/assets/Checkout.js'], ['Settings-BvX3Xq2P.js', '/assets/Settings.js'],
    ['utils2024.js', '/assets/utils2024.js'], ['es2015.js', '/assets/es2015.js'], ['utils2024-Dk9HfQzL.js', '/assets/utils2024.js'],
    ['userForm.js', '/assets/userForm.js'], ['onSubmit.js', '/assets/onSubmit.js'], ['React18.js', '/assets/React18.js'], ['lodash4.js', '/assets/lodash4.js'],
    // hashes: digits and letters mixed, long hex, mixed case that does not read as words, 8 capitals
    ['index-DkxHfQzL.js', '/assets/index.js'], ['index-Dk9HfQzL.js', '/assets/index.js'], ['index-ocXirtF0.js', '/assets/index.js'],
    ['index.0a1b2c3d4e5f.js', '/assets/index.js'], ['index-GsCgzmqv.js', '/assets/index.js'], ['chunk-ABCDEFGH.js', '/assets/chunk.js'],
  ] as const) assert.equal(frame(file), `?|${key}`, file);
  // Two bugs with the same message on two pages stay two issues, whatever the (minified, single-frame) function name
  const page = (file: string) => fp({ stack: `TypeError: boom\n    at e (https://shop.test/assets/${file}:1:2345)` });
  assert.notEqual(page('Checkout.js'), page('Settings.js'));
  assert.notEqual(page('Checkout-Dk9HfQzL.js'), page('Products-BvX3Xq2P.js'));
  assert.notEqual(page('utils2024.js'), page('es2015.js'));
  assert.equal(page('Checkout-Dk9HfQzL.js'), page('Checkout-BvX3Xq2P.js'), 'but one page across two builds is one issue');
  // the same in a message URL
  assert.equal(normalizeErrorMessage('Failed to fetch https://x.test/assets/Checkout-Dk9HfQzL.js'), 'Failed to fetch /assets/Checkout.js');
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
  // country: GeoIP or nothing. A caller (or a trait written with the public key) must not pick its own country.
  assert.equal(flagProps({ country: 'FR' }, {}, 'me').country, undefined, 'no GeoIP answer: the client claim is dropped');
  assert.equal('country' in flagProps({ country: 'FR' }, { country: 'DE' }, 'me'), false);
  assert.equal(flagProps({ country: 'FR' }, { country: 'DE' }, 'me', 'ES').country, 'ES', 'GeoIP wins over claim and trait');
  const fr: FlagDefinition = { key: 'f', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'country', operator: 'eq', value: 'FR' }] }] };
  assert.equal(evaluateFlag(fr, 'me', flagProps({ country: 'FR' }, {}, 'me')).enabled, false);
  assert.equal(evaluateFlag(fr, 'me', flagProps({}, {}, 'me', 'FR')).enabled, true);
  assert.equal(flagProps({ country: 'FR' }, {}, 'me', undefined, true).country, 'FR', 'the admin preview types its own country');
  assert.equal(flagProps({ country: 'FR' }, {}, 'me', 'ES', true).country, 'ES', 'GeoIP still wins when there is one');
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

test('TtlCache.peek: the live value without loading, undefined once expired or absent', () => {
  const c = new TtlCache<string>(1000);
  assert.equal(c.peek('k', 0), undefined);
  c.set('k', 'quota', 0);
  assert.equal(c.peek('k', 999), 'quota');
  assert.equal(c.peek('k', 1000), undefined);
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

test('clampTs: future, ancient, seconds instead of milliseconds, NaN and infinities all land on a usable instant', () => {
  const now = Date.parse('2026-11-24T12:00:00Z');
  assert.equal(clampTs(now - 60_000, now), now - 60_000, 'a normal past instant is kept');
  assert.equal(clampTs(MIN_TS_MS, now), MIN_TS_MS, 'the first plausible instant is kept');
  assert.equal(clampTs(MIN_TS_MS - 1, now), now, 'one ms before it: now (as cleanEvent), not 2000-01-01');
  assert.equal(clampTs(0, now), now, 'clock at 1970');
  assert.equal(clampTs(-1e20, now), now);
  assert.equal(clampTs(Math.floor(now / 1000), now), now, 'seconds instead of milliseconds read as 1970');
  assert.equal(clampTs(now, now), now);
  assert.equal(clampTs(now + 3_600_000, now), now, 'one hour ahead');
  assert.equal(clampTs(1e20, now), now);
  assert.equal(clampTs(Number.NaN, now), now);
  assert.equal(clampTs(Infinity, now), now);
  assert.equal(clampTs(-Infinity, now), now);
  for (const ts of [Number.NaN, 0, -1e20, 1e20, now, MIN_TS_MS - 1]) assert.ok(!Number.isNaN(new Date(clampTs(ts, now)).getTime()), `${ts} gives a valid Date`);
  // same verdict as cleanEvent for an event timestamp
  for (const ts of ['1970-01-01T00:00:00Z', '1999-12-31T23:59:59.999Z', '2000-01-01T00:00:00Z']) {
    assert.equal(clampTs(Date.parse(ts), now), cleanEvent({ id: '0192f1c2-7b1e-7c3a-9a55-3f1d2c0e8b11', event: 'e', ts, distinct_id: 'd' }, now)!.at.getTime(), ts);
  }
});

test('TtlCache: has() sees live entries (null included), maxSize keeps the map bounded without evicting the live ones', async () => {
  const c = new TtlCache<string | null>(1000, 3);
  assert.equal(c.has('a', 0), false);
  c.set('a', null, 0);
  assert.equal(c.has('a', 999), true, 'cached null counts');
  assert.equal(c.has('a', 1000), false, 'expired');
  c.set('b', 'v', 0); c.set('c', 'v', 0);
  c.set('d', 'v', 0); // full of live entries: not cached
  assert.equal(c.size, 3);
  assert.equal(c.has('d', 1), false);
  assert.equal(await c.get('d', async () => 'loaded', 1), 'loaded', 'still loads, just not stored');
  c.set('a', 'again', 1); // an existing key is always updated
  assert.equal(await c.get('a', async () => 'x', 2), 'again');
  c.set('e', 'v', 5000); // expired entries make room (at most one full sweep a second)
  assert.equal(c.has('e', 5000), true);
  assert.equal(c.size, 1);
});

// ---------- cost of the fingerprint on hostile input: linear, whatever the shape ----------
// Bounds are far above the measured time (about 2 ms per 100 000 characters, 15 ms per batch of 1 000 errors; the batch bound is 5 s because a loaded CI runner took 1.1 s once) and far below the
// quadratic ones this replaced (0.9 s for 16 000 characters, 8.5 s for 1 000 errors of 2 000): a slow CI does not trip them, a regression does.
const hostileLines: Record<string, (n: number) => string> = {
  spaces: (n) => `at a${' '.repeat(n)}b`,
  tabs: (n) => `#0${'\t'.repeat(n)}b`,
  'spaces then paren': (n) => `at a${' '.repeat(n)}(`,
  'open parentheses': (n) => `at a ${'('.repeat(n)}`,
  'nested parentheses': (n) => `at a ${'( '.repeat(n / 2)}`,
  'name with parentheses': (n) => `at ${'a ('.repeat(n / 3)}`,
  'repeated dashes': (n) => `at a (${'a-'.repeat(n / 2)}.js:1:1)`,
  'repeated dots': (n) => `at a (${'a.'.repeat(n / 2)})`,
  'long hexadecimal': (n) => `at a (https://x.test/${'a'.repeat(n)}.js:1:1)`,
  'long digits': (n) => `at a (x:${'1'.repeat(n)}x`,
  'repeated positions': (n) => `at a (${':1'.repeat(n / 2)}`,
  'question marks and CR': (n) => `at a (x?${'?'.repeat(n)}\r)`,
  'firefox, no at sign': (n) => `${'a'.repeat(n)}`,
  'firefox, many at signs': (n) => `@${'@'.repeat(n)}`,
  'url scheme runs': (n) => `${'a.'.repeat(n / 2)}://x`,
  'many schemes': (n) => `at a (${'a://'.repeat(n / 4)})`,
  'urls': (n) => `at a (http://${'a.'.repeat(n / 2)})`,
};
const ms = (f: () => void) => { const t0 = performance.now(); f(); return performance.now() - t0; };

test('cost: one 100 000-character line of any hostile shape is analysed in well under 200 ms, as frame and as message', () => {
  for (const [name, make] of Object.entries(hostileLines)) {
    const line = make(100_000);
    for (const [what, run] of [
      ['normalizeStackFrame', () => normalizeStackFrame(line)],
      ['splitStackFrame', () => splitStackFrame(line)],
      ['stackFrames', () => stackFrames(`TypeError: x\n${line}`, 3)],
      ['normalizeErrorMessage', () => normalizeErrorMessage(line)],
      ['errorFingerprint(stack)', () => errorFingerprint({ message: 'x', stack: `TypeError: x\n${line}` })],
      ['errorFingerprint(message)', () => errorFingerprint({ message: line, stack: `E\n at a (f.js:1:1)` })],
    ] as const) {
      const t = ms(run);
      assert.ok(t < 200, `${what} on "${name}": ${t.toFixed(0)} ms`);
    }
  }
});

test('cost: a batch of 1 000 hostile $error without fingerprint (2 MB of stacks, under the body limit) costs well under 5 s', () => {
  for (const [name, make] of Object.entries(hostileLines)) {
    const stack = `TypeError: x\n    ${make(2000)}`;
    const t = ms(() => { for (let i = 0; i < 1000; i++) errorFingerprint({ type: 'TypeError', message: 'x', stack }); });
    assert.ok(t < 5000, `"${name}" x1000: ${t.toFixed(0)} ms`);
  }
  // lines at the cap (what 'cap the whole stack at 4 000 characters' does not bound): 100 lines of 512 characters, junk before the frame
  const junk = `${'x'.repeat(MAX_FRAME_LINE - 1)}\n`.repeat(MAX_STACK_LINES) + `at a${' '.repeat(2000)}b`;
  const t = ms(() => { for (let i = 0; i < 1000; i++) errorFingerprint({ message: 'x', stack: junk }); });
  assert.ok(t < 5000, `junk lines x1000: ${t.toFixed(0)} ms`);
});

test('stackFrames caps what it reads: lines per stack and characters per line', () => {
  const frame = (i: number) => `at handler${i} (a.js:1:1)`;
  const stack = Array.from({ length: MAX_STACK_LINES + 20 }, (_, i) => frame(i)).join('\n');
  assert.equal(stackFrames(stack, 1000).length, MAX_STACK_LINES, 'frames past the line cap are not read');
  assert.deepEqual(stackFrames('junk\n'.repeat(MAX_STACK_LINES) + frame(7), 3), [], 'a frame after 100 junk lines is out of reach');
  assert.deepEqual(stackFrames('junk\n'.repeat(MAX_STACK_LINES - 1) + frame(7), 3), ['handler7|a.js']);
  const long = `at fn (https://x.test/${'d/'.repeat(1000)}app.js:1:1)`;
  assert.ok(normalizeStackFrame(long).length <= MAX_FRAME_LINE, 'the analysed line is cut at the cap');
  assert.equal(normalizeStackFrame(`${' '.repeat(5000)}at handler (f.js:1:1)`), 'handler|f.js', 'indentation does not count against the cap');
  assert.equal(normalizeStackFrame(`at handler (f.js:1:1)${' '.repeat(5000)}`), 'handler|f.js');
});

test('splitStackFrame: V8, async, new, Dart, Firefox; a line break inside a line does not make a frame disappear', () => {
  assert.deepEqual(splitStackFrame('    at addToCart (https://x.test/a.js:1:2)'), { fn: 'addToCart', loc: 'https://x.test/a.js:1:2' });
  assert.deepEqual(splitStackFrame('at async  Promise.all   (index 0)'), { fn: 'Promise.all', loc: 'index 0' });
  assert.deepEqual(splitStackFrame('at Object.eval (eval at <anonymous> (https://x/a.js:1:1), <anonymous>:1:1)'), { fn: 'Object.eval', loc: 'eval at <anonymous> (https://x/a.js:1:1), <anonymous>:1:1' }, 'the name ends at the FIRST " ("');
  assert.deepEqual(splitStackFrame('at https://x.test/a.js:1:2'), { fn: '', loc: 'https://x.test/a.js:1:2' });
  assert.deepEqual(splitStackFrame('at a(b) (c)'), { fn: 'a(b)', loc: 'c' }, 'a "(" without whitespace before it is part of the name');
  assert.deepEqual(splitStackFrame('at a ('), { fn: '', loc: 'a (' }, 'nothing after the paren: no name');
  assert.deepEqual(splitStackFrame('at async (x)'), { fn: '', loc: '(x' });
  assert.deepEqual(splitStackFrame('at x)'), { fn: '', loc: 'x' });
  assert.deepEqual(splitStackFrame('at ))'), { fn: '', loc: ')' });
  assert.deepEqual(splitStackFrame('#12\tmain (package:app/main.dart:12:3)'), { fn: 'main', loc: 'package:app/main.dart:12:3' });
  assert.deepEqual(splitStackFrame('onClick/<@https://x.test/a.js:1:2'), { fn: 'onClick/<', loc: 'https://x.test/a.js:1:2' });
  for (const l of ['', ' ', 'at', 'at ', '#0', '#x y', 'a b', 'TypeError: x', 'Error: m@home', '@', 'x@']) assert.equal(splitStackFrame(l), null, JSON.stringify(l));
  assert.deepEqual(splitStackFrame('at fn (a.js:1:1)\r'), { fn: 'fn', loc: 'a.js:1:1' }, 'CRLF stacks');
  assert.deepEqual(splitStackFrame('at fn (a\rb.js:1:1)'), { fn: 'fn', loc: 'a\rb.js:1:1' });
  assert.deepEqual(splitStackFrame('fn@a\u2028b.js:1:1'), { fn: 'fn', loc: 'a\u2028b.js:1:1' });
});

test('mapUrls / normalizeErrorMessage: same matches as the regex they replace (seeded differential test), and the edge cases', () => {
  let seed = 20261124;
  const rnd = () => { let t = (seed = (seed + 0x6d2b79f5) >>> 0); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const toks = ['http://', 'a', 'b1', '.', '-', ':', '/', ' ', ')', "'", '"', '?', ',', '_', '+', '://', 'X', '\n'];
  const reference = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]*[^\s)'".,;:!?]/gi; // what normalizeErrorMessage used before
  for (let i = 0; i < 20_000; i++) {
    let text = '';
    for (let k = 1 + Math.floor(rnd() * 14); k > 0; k--) text += toks[Math.floor(rnd() * toks.length)];
    assert.equal(mapUrls(text, (u) => `<${u}>`), text.replace(reference, (u) => `<${u}>`), JSON.stringify(text));
  }
  assert.equal(mapUrls('see https://a.test/x?y=1, and (http://b.test/z).', (u) => `<${u}>`), 'see <https://a.test/x?y=1>, and (<http://b.test/z>).');
  assert.equal(mapUrls('no url here: ://x, a://', (u) => `<${u}>`), 'no url here: ://x, a://');
  assert.equal(mapUrls('', (u) => u), '');
  assert.equal(normalizeErrorMessage('https://'), 'https://');
  assert.equal(normalizeErrorMessage('Request to https://api.test/v1/users/42?token=S1 failed (HTTP 502) at 0xDEADBEEF'), 'Request to /v0/users/0 failed (HTTP 0) at X');
});

test('cleanEvent: a NUL or a lone surrogate anywhere refuses that event (PostgreSQL would fail the whole batch)', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  assert.ok(cleanEvent(ev({ props: { emoji: '😀', url: '/a?x=é' }, traits: { name: '日本' } }), now), 'valid pairs are kept');
  for (const over of [
    { event: 'a\u0000b' }, { distinct_id: '\u0000' }, { session_id: 'ses\u0000' }, { anonymous_id: 'a\u0000' },
    { props: { url: '/a\u0000' } }, { props: { 'k\u0000': 1 } }, { props: { a: { b: [1, { c: '\ud800' }] } } }, { props: { x: '\udc00' } },
    { traits: { plan: 'x\u0000' } },
  ]) assert.equal(cleanEvent(ev(over), now), null, JSON.stringify(over));
  // One bad event among good ones only counts itself as rejected.
  const b = parseBatch({ api_key: 'pk_x', batch: [ev(), ev({ id: '0192f1c2-7b1e-7c3a-9a55-3f1d2c0e8b12', props: { a: '\u0000' } }), ev({ id: '0192f1c2-7b1e-7c3a-9a55-3f1d2c0e8b13' })] });
  assert.equal(b.events.length, 2);
  assert.equal(b.rejected, 1);
});

test('errorFingerprint: cutting an emoji in half must not store a lone surrogate', () => {
  const fp = errorFingerprint({ fingerprint: `${'a'.repeat(127)}😀`, type: `${'t'.repeat(99)}😀`, message: `${'m'.repeat(499)}😀` });
  assert.equal(fp.fingerprint, 'a'.repeat(127), 'the half emoji at the 128th unit is dropped');
  assert.ok(isStorableText(fp.fingerprint) && isStorableText(fp.title));
  assert.ok(isStorableText(errorFingerprint({ type: `${'t'.repeat(99)}😀`, message: '😀'.repeat(300) }).title));
  assert.equal(errorFingerprint({ fingerprint: 'a'.repeat(127) + 'é' }).fingerprint.length, 128, 'a BMP character at the limit stays');
});

test('parseSeq: decimal digits from 0 to 1 000 000, nothing Number() would let through', () => {
  assert.deepEqual(['0', '7', '007', '1000000', '999999'].map(parseSeq), [0, 7, 7, MAX_SEQ, 999999]);
  for (const bad of ['', ' ', ' 5', '5 ', '0x10', '1e3', '1e0', '-1', '+1', '1.5', '1,5', '1000001', '99999999', '00000000', 'Infinity', 'NaN', '٣', '5\n', null, undefined, 5, ['5'], {}]) {
    assert.equal(parseSeq(bad), null, JSON.stringify(bad));
  }
});

test('TtlCache: concurrent misses share one load; a failed load is not cached and the next get retries', async () => {
  const c = new TtlCache<number>(1000);
  let calls = 0;
  let release!: (n: number) => void;
  const load = () => { calls++; return new Promise<number>((r) => { release = r; }); };
  const a = c.get('k', load), b = c.get('k', load), d = c.get('k', load);
  assert.equal(calls, 1);
  release(7);
  assert.deepEqual(await Promise.all([a, b, d]), [7, 7, 7]);
  assert.equal(await c.get('k', () => { throw new Error('cached: not called'); }), 7);
  // failure: everybody waiting gets it, nothing is kept
  const f = new TtlCache<number>(1000);
  const bad = () => { calls++; return Promise.reject(new Error('db down')); };
  calls = 0;
  const r = await Promise.allSettled([f.get('k', bad), f.get('k', bad)]);
  assert.deepEqual([calls, r.map((x) => x.status)], [1, ['rejected', 'rejected']]);
  assert.equal(await f.get('k', async () => 9), 9);
});

test('TtlCache: a load that was running when the key was deleted is not kept, and a get after the delete does not join it', async () => {
  const c = new TtlCache<string>(1000);
  let release!: (v: string) => void;
  const old = c.get('k', () => new Promise<string>((r) => { release = r; }));
  c.delete('k'); // an admin saved: the rows the loader already read may be older than that
  assert.equal(await c.get('k', async () => 'new'), 'new', 'a fresh load, not the one in flight');
  release('old');
  assert.equal(await old, 'old', 'its own callers still get what they asked for');
  assert.equal(await c.get('k', async () => { throw new Error('cached: not called'); }), 'new', 'the stale answer did not overwrite the fresh one');
  // delete with a load running and nobody else after: nothing is cached at all
  const d = new TtlCache<string>(1000);
  let rel2!: (v: string) => void;
  const p = d.get('k', () => new Promise<string>((r) => { rel2 = r; }));
  d.delete('k');
  rel2('stale');
  await p;
  assert.equal(d.has('k'), false);
  // an entry that is not being deleted is cached as before
  const e = new TtlCache<string>(1000);
  await e.get('k', async () => 'v');
  assert.equal(e.has('k'), true);
});

test('boundedProps / flagProps: caps on count, key and value size, non-scalars read as not set', () => {
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`k${i}`, 'v']));
  assert.equal(Object.keys(boundedProps(many)).length, 100);
  assert.equal(Object.keys(boundedProps(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, 1])))).length, 100);
  assert.deepEqual(boundedProps({ a: 'x'.repeat(1024), b: 'x'.repeat(1025), c: ['x'], d: { e: 1 }, f: null, g: NaN, h: Infinity, i: 3, j: false, ['k'.repeat(101)]: 'v' }), { a: 'x'.repeat(1024), i: 3, j: false });
  assert.deepEqual(boundedProps(undefined), {});
  assert.deepEqual(boundedProps({}), {});
  const p = flagProps({ plan: 'pro', big: 'x'.repeat(5000) }, { trait: 't', blob: ['a'] }, 'me');
  assert.deepEqual(p, { plan: 'pro', trait: 't', distinct_id: 'me', $distinct_id: 'me' });
  const proto = JSON.parse('{"__proto__": "x", "a": 1}');
  assert.equal(Object.getPrototypeOf(boundedProps(proto)), Object.prototype);
});

test('clockOffset: only a plausible sent_at AHEAD of the server by more than the margin counts', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const at = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(clockOffset(at(0), now), 0);
  assert.equal(clockOffset(at(-60_000), now), 0, 'a minute ahead: ordinary skew');
  assert.equal(clockOffset(at(-60_001), now), -60_001, 'marked from half the margin (the id check on a retry)');
  assert.equal(clockOffset(at(-3_600_000 * 5), now), -3_600_000 * 5);
  assert.equal(clockOffset(at(3_600_000), now), 0, 'behind: may be a retry of an older batch, never shifted');
  assert.equal(clockOffset(at(399 * 86_400_000), now), 0);
  assert.equal(clockOffset(at(-399 * 86_400_000), now), -399 * 86_400_000);
  assert.equal(clockOffset(at(-401 * 86_400_000), now), 0, 'more than a year ahead: not a clock reading we trust');
  for (const bad of ['', '1', 'yesterday', '2026-13-45T00:00:00Z', undefined, null, 12, {}, 'x'.repeat(41), '1970-01-01T00:00:00Z', '1999-12-31T23:59:59Z', 'Tue, 20 Oct 2026 23:00:00 GMT', '12/31/2026']) assert.equal(clockOffset(bad, now), 0, String(bad));
});

test('parseIsoTs: ISO 8601 only, a time without a zone is UTC (not the zone of the server)', () => {
  const utc = Date.UTC(2026, 9, 20, 10, 12, 3, 120);
  for (const ok of ['2026-10-20T10:12:03.120Z', '2026-10-20T10:12:03.120', '2026-10-20 10:12:03.120', '2026-10-20T10:12:03,120', '2026-10-20T12:12:03.120+02:00', '2026-10-20T12:12:03.120+0200', '2026-10-20T12:12:03.120+02', '2026-10-20T05:12:03.120-05:00', '2026-10-20T10:12:03.120000Z']) assert.equal(parseIsoTs(ok), utc, ok);
  assert.equal(parseIsoTs('2026-10-20'), Date.UTC(2026, 9, 20));
  assert.equal(parseIsoTs('2026-10-20T10:12'), Date.UTC(2026, 9, 20, 10, 12));
  assert.equal(parseIsoTs('2026-10-20T10:12:03z'), Date.UTC(2026, 9, 20, 10, 12, 3));
  for (const bad of ['', 'yesterday', '2026-13-45T00:00:00Z', 'Oct 20 2026 10:12', '10/20/2026', '2026-10-20T10', '1', '2026-10-20T10:12:03.Z', '2026-10-20T10:12:03+25:00x']) assert.ok(Number.isNaN(parseIsoTs(bad)), bad);
});

test('parseBatch: a client clock ahead of the server is corrected from sent_at, a correct or slow one is left untouched', () => {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  // Client two hours ahead: its events are timestamped in the future (ts > now + 1 h would be clamped to now without correction).
  const ahead = parseBatch({ sent_at: iso(now + 2 * 3_600_000), batch: [ev({ ts: iso(now + 2 * 3_600_000 - 5000) })] }).events[0];
  assert.ok(Math.abs(ahead.at.getTime() - (now - 5000)) < 2000, 'shifted back by two hours');
  assert.equal(ahead.clamped, true, 'a retry shifts differently: deduped on the id');
  // Between the half margin and the margin: ts kept, but marked for the id check (a retry may fall on either side of the margin).
  const near = parseBatch({ sent_at: iso(now + 90_000), batch: [ev({ ts: iso(now - 1000) })] }).events[0];
  assert.equal(near.at.getTime(), now - 1000);
  assert.equal(near.clamped, true);
  // A slow clock or a retried batch (sent_at old): never moved.
  for (const lag of [1000, 3 * 86_400_000]) {
    const e = parseBatch({ sent_at: iso(now - lag), batch: [ev({ ts: iso(now - lag - 60_000) })] }).events[0];
    assert.equal(e.at.getTime(), now - lag - 60_000);
    assert.equal(e.clamped, undefined);
  }
  for (const sent_at of ['', undefined, 'garbage', iso(now)]) {
    const e = parseBatch({ sent_at, batch: [ev({ ts: iso(now - 60_000) })] }).events[0];
    assert.equal(e.at.getTime(), now - 60_000);
    assert.equal(e.clamped, undefined);
  }
  // A corrected ts that still lands in the future is clamped like any other.
  const still = parseBatch({ sent_at: iso(now + 3_600_000), batch: [ev({ ts: iso(now + 4 * 3_600_000) })] }).events[0];
  assert.ok(still.at.getTime() <= Date.now() + 1);
  assert.equal(still.clamped, true);
});

test('cleanEvent: a ts that is not ISO 8601 is refused, a ts without a zone means UTC', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  assert.equal(cleanEvent(ev({ ts: '2026-10-20T10:12:03' }), now)!.at.toISOString(), '2026-10-20T10:12:03.000Z');
  assert.equal(cleanEvent(ev({ ts: 'Oct 20 2026 10:12' }), now), null);
  assert.equal(cleanEvent(ev({ ts: '1760954400000' }), now), null);
});

test('ids: no control character, 1 to 200 characters', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const ls = String.fromCharCode(0x2028);
  const ps = String.fromCharCode(0x2029);
  assert.ok(isId('a'.repeat(200)));
  assert.ok(!isId('a'.repeat(201)));
  assert.ok(!isId(''));
  assert.ok(isId('user@example.com') && isId('Zoë 北京') && isId('a b:c/d'));
  for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\x00b', 'a\x7fb', 'a\x85b', `a${ls}b`, `a${ps}b`]) assert.ok(!isId(bad), JSON.stringify(bad));
  assert.ok(isId('x'.repeat(100), 100) && !isId('x'.repeat(101), 100));
  for (const field of ['distinct_id', 'session_id', 'anonymous_id']) {
    assert.ok(cleanEvent(ev({ [field]: 'ok_1' }), now), field);
    assert.equal(cleanEvent(ev({ [field]: 'a\nb' }), now), null, field);
    assert.equal(cleanEvent(ev({ [field]: 'a'.repeat(201) }), now), null, field);
    assert.ok(cleanEvent(ev({ [field]: 'a'.repeat(200) }), now), field);
  }
});

// Shared with the web and Android SDK tests: the receipts they really send must be accepted and recorded by the server rules.
const RECEIPTS = JSON.parse(readFileSync(new URL('../../../../packages/protocol/test-vectors/consent-receipts.json', import.meta.url), 'utf8')) as {
  cases: { name: string; receipt: unknown; previous: Record<string, boolean> | null; stored: Record<string, boolean> | null }[];
};
for (const c of RECEIPTS.cases) {
  test(`consent receipt fixture: ${c.name}`, () => {
    if (c.stored === null) return assert.throws(() => parseConsentReceipt(c.receipt), { status: 400 });
    const r = parseConsentReceipt(c.receipt);
    assert.deepEqual(r.source === 'withdraw' ? withdrawChoices(r.choices, c.previous) : r.choices, c.stored);
  });
}

test('withdrawChoices: edges (empty, only necessary, previous without the category, false stays false)', () => {
  assert.deepEqual(withdrawChoices({}, { analytics: true }), {});
  assert.deepEqual(withdrawChoices({ necessary: true }, undefined), { necessary: true });
  assert.deepEqual(withdrawChoices({ analytics: true }, {}), { analytics: false });
  assert.deepEqual(withdrawChoices({ analytics: false }, { analytics: true }), { analytics: false });
  assert.deepEqual(withdrawChoices({ analytics: true }, { analytics: true }), { analytics: true });
});

test('narrowStrict: only strict event types, major versions, no campaign anywhere, referrer cut to its site, mark set', () => {
  const e = { event: '$pageview', props: {
    url: 'https://shop.example/p?id=3&utm_source=news&gclid=abc#/cart?fbclid=1', referrer: 'https://news.example/article?id=9&utm_medium=mail',
    utm_campaign: 'xmas', fbclid: 'z', browser: 'Chrome', browser_version: '126.0.6478.61', os: 'macOS', os_version: '14.5.1',
    href: 'https://shop.example/next?msclkid=1&q=ok', title: 'Shoes', $strict: false,
  } as Record<string, unknown> };
  assert.equal(narrowStrict(e), true);
  assert.deepEqual(e.props, {
    url: 'https://shop.example/p?id=3', referrer: 'https://news.example/', browser: 'Chrome', browser_version: '126', os: 'macOS', os_version: '14',
    href: 'https://shop.example/next?q=ok', title: 'Shoes', $strict: true,
  });
  // encoded forms: a double-encoded name, a campaign hidden in an encoded path
  const enc = { event: '$autocapture', props: { url: 'https://a.example/x?utm%255Fsource=1&k=v', referrer: 'not a url', browser_version: 'beta' } as Record<string, unknown> };
  assert.equal(narrowStrict(enc), true);
  assert.deepEqual(enc.props, { url: 'https://a.example/x?k=v', $strict: true });
  const path = { event: '$scroll_depth', props: { url: 'https://a.example/x%3Futm_source%3Dnews' } as Record<string, unknown> };
  narrowStrict(path);
  assert.equal(path.props.url, 'https://a.example/x');
  // relative addresses; a text that only looks like one is left alone
  const rel = { event: '$autocapture', props: { href: '/next?utm_source=a&q=ok#/cart', a: '?gclid=1', b: '/a%3Futm_source%3Dx', text: '#1 / month', path: '/café', c: '//cdn.example/x?utm_source=a' } as Record<string, unknown> };
  narrowStrict(rel);
  assert.deepEqual(rel.props, { href: '/next?q=ok#/cart', b: '/a%3Futm_source%3Dx', text: '#1 / month', path: '/café', $strict: true });
  // no props at all, and every other event type is refused
  const bare: { event: string; props?: Record<string, unknown> } = { event: '$screen' };
  assert.equal(narrowStrict(bare), true);
  assert.deepEqual(bare.props, { $strict: true });
  for (const event of ['signup', '$error', '$identify', '$web_vitals', '$console', '$feature_flag_called', '$exposure']) assert.equal(narrowStrict({ event, props: {} }), false, event);
  assert.equal(narrowStrict({ event: '$pageview', identified: true, props: {} }), false, 'anonymous only');
  // a URL over 8 KB is not a page address: dropped, not parsed
  const long = { event: '$pageview', props: { url: `https://a.example/?q=${'x'.repeat(8200)}` } as Record<string, unknown> };
  narrowStrict(long);
  assert.equal(long.props.url, undefined);
});

test('fromDevice: what an SDK sends, not what the server of the operator declares', () => {
  assert.equal(fromDevice({ event: 'invoice_paid', props: { amount: 49 } }), false);
  assert.equal(fromDevice({ event: 'invoice_paid' }), false);
  assert.equal(fromDevice({ event: 'invoice_paid', session_id: 's' }), true);
  for (const k of ['platform', 'url', 'screen']) assert.equal(fromDevice({ event: 'x', props: { [k]: 'v' } }), true, k);
  assert.equal(fromDevice({ event: '$pageview', props: {} }), true);
});

test('narrowStrict stays linear on hostile URLs: thousands of campaign parameters', () => {
  const many = (n: number) => `https://a.example/?${Array.from({ length: n }, (_, i) => `utm_${i}=1&k${i}=2`).join('&')}`.slice(0, 8192);
  const time = (u: string) => { const t = performance.now(); for (let i = 0; i < 20; i++) narrowStrict({ event: '$pageview', props: { url: u, a: u, b: u } }); return performance.now() - t; };
  const e = { event: '$pageview', props: { url: many(2000) } as Record<string, unknown> };
  narrowStrict(e);
  assert.ok(!String(e.props.url).includes('utm_'));
  assert.ok(time(many(2000)) < 1000, 'well under a second for 60 URLs of 8 KB');
});
