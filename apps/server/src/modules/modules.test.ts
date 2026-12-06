// Licence, gate, guard and loader. No database, no ee/: the AGPL build runs these as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Reflector } from '@nestjs/core';
import { TenantContext } from '../core/tenant-context.js';
import { loadEdition } from './ee-loader.js';
import { DefaultModuleGate, LicenseService, ModuleRequiredException } from './gate.js';
import { MODULE_KEYS } from './keys.js';
import { CLOCK_TOLERANCE_MS, GRACE_DAYS, LICENSE_PUBLIC_KEY, graceEnd, licenseTiming, parseLicense, publicKeyFrom } from './license.js';
import { ModuleGuard, RequireModule } from './require-module.js';

// ---- a signer of our own: the real private key never exists in tests ----
const pair = () => generateKeyPairSync('ed25519');
const KEY = pair();
const OTHER = pair();
const NOW = new Date('2026-12-06T12:00:00Z');
const sec = (d: Date) => Math.floor(+d / 1000);
const DAY = 86_400_000;

const claims = (over: Record<string, unknown> = {}) => ({ v: 1, lic: 'Acme SAS', inst: 'stats.acme.test', mods: ['sso', 'ai_replay'], iat: sec(NOW) - 86_400, exp: sec(NOW) + 30 * 86_400, ...over });
function issue(over: Record<string, unknown> = {}, key: KeyObject = KEY.privateKey, rawPayload?: string): string {
  const payload = rawPayload ?? Buffer.from(JSON.stringify(claims(over))).toString('base64url');
  return `STL1.${payload}.${sign(null, Buffer.from(`STL1.${payload}`), key).toString('base64url')}`;
}
const parse = (token: string, instance = 'stats.acme.test') => parseLicense(token, { publicKey: KEY.publicKey, instance });
const reason = (r: ReturnType<typeof parse>) => (r.ok ? 'ok' : r.reason);

function service(token: string | undefined, clock: { now: Date }, instance = 'stats.acme.test') {
  return new LicenseService({ token, instance, publicKey: KEY.publicKey, now: () => clock.now });
}

// ---- licence: signature and content ----
test('licence: a valid key parses, with the claims it was signed with', () => {
  const r = parse(issue());
  assert.ok(r.ok);
  assert.deepEqual(r.claims.mods, ['sso', 'ai_replay']);
  assert.equal(r.claims.lic, 'Acme SAS');
});

test('licence: tampered payload, tampered signature, another key, truncated or wrong shape are all refused', () => {
  const good = issue();
  const [p, payload, sig] = good.split('.');
  // Payload edited (an extra module) but the old signature kept.
  const forged = Buffer.from(JSON.stringify(claims({ mods: [...MODULE_KEYS] }))).toString('base64url');
  assert.equal(reason(parse(`${p}.${forged}.${sig}`)), 'bad_signature');
  // One bit of the signature flipped.
  const flipped = Buffer.from(sig, 'base64url');
  flipped[0] ^= 1;
  assert.equal(reason(parse(`${p}.${payload}.${flipped.toString('base64url')}`)), 'bad_signature');
  assert.equal(reason(parse(issue({}, OTHER.privateKey))), 'bad_signature');
  assert.equal(reason(parse(good.slice(0, -10))), 'malformed'); // truncated: signature of the wrong length
  assert.equal(reason(parse(`${p}.${payload}`)), 'malformed');
  assert.equal(reason(parse(`${good}.extra`)), 'malformed');
  assert.equal(reason(parse(good.replace('STL1', 'STL2'))), 'malformed');
  assert.equal(reason(parse('')), 'malformed');
  assert.equal(reason(parse('not a key at all')), 'malformed');
  assert.equal(reason(parse(`${p}.${payload}!.${sig}`)), 'malformed');
  assert.equal(reason(parse('x'.repeat(10_000))), 'malformed');
});

test('licence: a key pasted wrapped, indented or with a trailing newline is the same key', () => {
  const good = issue();
  assert.ok(parse(`  ${good}\n`).ok);
  assert.ok(parse(good.replace(/(.{40})/g, '$1\r\n')).ok);
  assert.ok(parse(`${good.slice(0, 20)} ${good.slice(20)}`).ok);
});

test('licence: signed garbage is refused (not JSON, wrong types, version 2, expiry before issue)', () => {
  const raw = (s: string) => issue({}, KEY.privateKey, Buffer.from(s).toString('base64url'));
  assert.equal(reason(parse(raw('not json'))), 'malformed');
  assert.equal(reason(parse(raw('null'))), 'malformed');
  assert.equal(reason(parse(raw('[]'))), 'malformed');
  assert.equal(reason(parse(issue({ mods: 'sso' }))), 'malformed');
  assert.equal(reason(parse(issue({ mods: [1] }))), 'malformed');
  assert.equal(reason(parse(issue({ exp: 'soon' }))), 'malformed');
  assert.equal(reason(parse(issue({ iat: 0 }))), 'malformed');
  assert.equal(reason(parse(issue({ exp: sec(NOW) - 10 * 86_400 }))), 'malformed'); // exp <= iat
  assert.equal(reason(parse(issue({ v: 2 }))), 'unsupported_version');
});

test('licence: bound to one host (case ignored) or to any with *; another host is refused', () => {
  assert.equal(reason(parse(issue(), 'other.test')), 'wrong_instance');
  assert.equal(reason(parse(issue({ inst: 'STATS.Acme.test' }))), 'ok');
  assert.equal(reason(parse(issue({ inst: '*' }), 'whatever.test')), 'ok');
  assert.equal(reason(parse(issue({ inst: '' }))), 'wrong_instance');
});

test('licence: the embedded public key is a valid Ed25519 key, and a wrong-sized one is refused', () => {
  assert.equal(publicKeyFrom(LICENSE_PUBLIC_KEY).asymmetricKeyType, 'ed25519');
  assert.throws(() => publicKeyFrom('AAAA'), /32 bytes/);
  // With the production key, a key from our test pair is just a bad signature, never a crash.
  assert.equal(reason(parseLicense(issue(), { instance: 'stats.acme.test' })), 'bad_signature');
});

// ---- licence: the clock ----
test('timing: exact edges of validity and of the grace period', () => {
  const c = { iat: sec(NOW) - 100, exp: sec(NOW) + 1000 };
  const at = (ms: number) => licenseTiming(c, new Date(ms));
  const exp = c.exp * 1000;
  assert.equal(at(exp - 1), 'active');
  assert.equal(at(exp), 'grace');
  assert.equal(at(graceEnd(c) - 1), 'grace');
  assert.equal(at(graceEnd(c)), 'expired');
  assert.equal(graceEnd(c) - exp, GRACE_DAYS * DAY);
});

test('timing: a clock set back is caught beyond one day, tolerated within it', () => {
  const c = { iat: sec(NOW), exp: sec(NOW) + 30 * 86_400 };
  assert.equal(licenseTiming(c, new Date(+NOW - CLOCK_TOLERANCE_MS)), 'active'); // exactly the tolerance
  assert.equal(licenseTiming(c, new Date(+NOW - CLOCK_TOLERANCE_MS - 1000)), 'not_yet_valid');
  assert.equal(licenseTiming(c, new Date(+NOW - 3 * DAY)), 'not_yet_valid');
});

// ---- gate ----
const gateOf = (token: string | undefined, clock: { now: Date }, source?: { hosted: boolean; hasModule: (o: string, k: never) => boolean | Promise<boolean> }) =>
  new DefaultModuleGate(service(token, clock), source as never);

test('gate: no key, or a key that is refused, means every module off and no exception at start-up', async () => {
  const clock = { now: NOW };
  for (const token of [undefined, '', '   ', 'garbage', issue({}, OTHER.privateKey), issue({ inst: 'elsewhere.test' })]) {
    const g = gateOf(token, clock);
    for (const k of MODULE_KEYS) assert.equal(await g.has(null, k), false, `${token?.slice(0, 12)} ${k}`);
  }
});

test('gate: a valid key grants exactly its modules; the others (known or not) stay off, and assert gives the 402', async () => {
  const g = gateOf(issue({ mods: ['sso', 'future_module'] }), { now: NOW });
  assert.equal(await g.has('org-1', 'sso'), true);
  assert.equal(await g.has('org-1', 'ai_replay'), false);
  await assert.rejects(g.assert('org-1', 'ai_replay'), (e: unknown) => {
    assert.ok(e instanceof ModuleRequiredException);
    assert.equal(e.getStatus(), 402);
    assert.deepEqual(e.getResponse(), { statusCode: 402, error: 'module_required', module: 'ai_replay', message: 'The "ai_replay" module is not part of this plan or licence' });
    return true;
  });
  await g.assert('org-1', 'sso');
});

test('gate: expiry is judged at every call: active, then grace (still on), then off, with no restart', async () => {
  const clock = { now: NOW };
  const exp = sec(NOW) + 1000;
  const g = gateOf(issue({ exp }), clock);
  assert.equal(await g.has(null, 'sso'), true);
  clock.now = new Date(exp * 1000 - 1);
  assert.equal(await g.has(null, 'sso'), true);
  clock.now = new Date(exp * 1000); // first instant after expiry: grace
  assert.equal(await g.has(null, 'sso'), true);
  clock.now = new Date(exp * 1000 + GRACE_DAYS * DAY - 1);
  assert.equal(await g.has(null, 'sso'), true);
  clock.now = new Date(exp * 1000 + GRACE_DAYS * DAY);
  assert.equal(await g.has(null, 'sso'), false);
  await assert.rejects(g.assert(null, 'sso'), ModuleRequiredException);
  clock.now = NOW; // clock back inside validity
  assert.equal(await g.has(null, 'sso'), true);
});

test('gate: the clock set far back switches the modules off (not_yet_valid) instead of extending them', async () => {
  const clock = { now: new Date(+NOW - 5 * DAY) };
  assert.equal(await gateOf(issue(), clock).has(null, 'sso'), false);
});

test('gate, hosted offer: the subscription answers per organization; the licence still grants', async () => {
  const clock = { now: NOW };
  const source = { hosted: true, hasModule: (org: string, key: string) => org === 'paid' && key === 'sso' };
  const hosted = gateOf(undefined, clock, source);
  assert.equal(await hosted.has('paid', 'sso'), true);
  assert.equal(await hosted.has('paid', 'ai_replay'), false);
  assert.equal(await hosted.has('free', 'sso'), false);
  assert.equal(await hosted.has(null, 'sso'), false); // no organization: only the licence could grant
  await assert.rejects(hosted.assert('free', 'sso'), ModuleRequiredException);
  assert.equal(await gateOf(issue({ mods: ['ai_replay'] }), clock, source).has('free', 'ai_replay'), true);
});

test('gate, no hosted offer (self-hosted, multi without Stripe): only the licence decides, the subscription is never asked', async () => {
  const clock = { now: NOW };
  const source = { hosted: false, hasModule: () => { throw new Error('must not be asked'); } };
  for (const g of [gateOf(undefined, clock, source), gateOf(undefined, clock)]) {
    for (const k of MODULE_KEYS) assert.equal(await g.has('any', k), false);
  }
  assert.equal(await gateOf(issue({ mods: ['sso'] }), clock, source).has('any', 'sso'), true);
});

test('gate, hosted offer: a licence in grace keeps granting, an expired one hands over to the subscription', async () => {
  const clock = { now: NOW };
  const exp = sec(NOW) + 1000;
  const g = gateOf(issue({ exp, mods: ['sso'] }), clock, { hosted: true, hasModule: () => false });
  clock.now = new Date(exp * 1000 + DAY); // grace
  assert.equal(await g.has('o', 'sso'), true);
  clock.now = new Date(exp * 1000 + GRACE_DAYS * DAY);
  assert.equal(await g.has('o', 'sso'), false);
});

test('gate, hosted offer: a failing subscription lookup refuses with the error, never opens the module', async () => {
  const g = gateOf(undefined, { now: NOW }, { hosted: true, hasModule: async () => { throw new Error('db down'); } });
  await assert.rejects(g.has('o', 'sso'), /db down/);
});

test('licence view: reports state, licensee and unknown modules without granting them', () => {
  const clock = { now: NOW };
  const v = service(issue({ mods: ['sso', 'sso', 'nope'] }), clock).view();
  assert.equal(v.status, 'active');
  assert.ok('modules' in v);
  assert.deepEqual(v.modules, ['sso']);
  assert.deepEqual(v.unknownModules, ['nope']);
  assert.deepEqual(service(undefined, clock).view(), { status: 'absent' });
  assert.deepEqual(service('x.y.z', clock).view(), { status: 'invalid', reason: 'malformed' });
});

// ---- guard ----
test('guard: RequireModule refuses with 402 in the request tenant, and passes when the gate says yes', async () => {
  class Routes { @RequireModule('sso') premium() { return 1; } free() { return 2; } }
  const ctx = (handler: () => unknown) => ({ getHandler: () => handler, getClass: () => Routes }) as never;
  const seen: (string | null)[] = [];
  const gate = { has: async () => true, assert: async (org: string | null, key: string) => { seen.push(org); if (org !== 'paid') throw new ModuleRequiredException(key as never); } };
  const guard = new ModuleGuard(new Reflector(), gate);
  await TenantContext.run(async () => {
    TenantContext.set({ orgId: 'free' });
    await assert.rejects(guard.canActivate(ctx(Routes.prototype.premium)), ModuleRequiredException);
    assert.equal(await guard.canActivate(ctx(Routes.prototype.free)), true); // no module required on this route
    TenantContext.set({ orgId: 'paid' });
    assert.equal(await guard.canActivate(ctx(Routes.prototype.premium)), true);
  });
  assert.deepEqual(seen, ['free', 'paid']);
  await TenantContext.run(async () => { await assert.rejects(guard.canActivate(ctx(Routes.prototype.premium))); }); // no organization at all: null, refused
  assert.equal(seen.at(-1), null);
});

// ---- edition loader ----
const dir = () => mkdtempSync(join(tmpdir(), 'st-ee-'));
const file = (body: string) => { const p = join(dir(), 'index.mjs'); writeFileSync(p, body); return p; };
const none = join(tmpdir(), 'st-ee-does-not-exist', 'dist', 'index.js');
const GOOD = "export const edition = { apiVersion: 1, modules: [], provides: ['ai_replay'] };";

test('loader: no edition installed is a calm info, the core starts', async () => {
  const r = await loadEdition({}, none);
  assert.equal(r.edition, null);
  assert.deepEqual(r.report.map((x) => x.level), ['log']);
});

test('loader: SHEEPTRACK_EE=off skips a present edition; a present one loads', async () => {
  const p = file(GOOD);
  assert.equal((await loadEdition({ SHEEPTRACK_EE: 'off' }, p)).edition, null);
  const r = await loadEdition({}, p);
  assert.deepEqual(r.edition?.provides, ['ai_replay']);
  assert.equal(r.report[0].level, 'log');
});

test('loader: present but broken (throws, no export, wrong API version) is an error in the report and the core still starts', async () => {
  for (const body of ['throw new Error("boom at import");', 'export const nothing = 1;', 'export const edition = { apiVersion: 2, modules: [] };', "import 'a-package-that-is-not-installed-xyz';", 'export const edition = { apiVersion: 1, modules: "no" };']) {
    const r = await loadEdition({}, file(body));
    assert.equal(r.edition, null, body);
    assert.equal(r.report.at(-1)?.level, 'error', body);
  }
  const missing = await loadEdition({}, file("import 'a-package-that-is-not-installed-xyz';"));
  assert.match(missing.report[0].message, /dependency is missing/);
});

test('loader: SHEEPTRACK_EE_DIR is explicit, so a wrong path or a broken file stops the start', async () => {
  await assert.rejects(loadEdition({ SHEEPTRACK_EE_DIR: none }, none), /does not exist/);
  await assert.rejects(loadEdition({ SHEEPTRACK_EE_DIR: file('throw new Error("boom");') }, none), /boom/);
  const d = dir();
  mkdirSync(join(d, 'dist'));
  writeFileSync(join(d, 'package.json'), '{"type":"module"}'); // a folder is read as <dir>/dist/index.js, an ES module here
  writeFileSync(join(d, 'dist', 'index.js'), GOOD);
  assert.deepEqual((await loadEdition({ SHEEPTRACK_EE_DIR: d }, none)).edition?.provides, ['ai_replay']);
});
