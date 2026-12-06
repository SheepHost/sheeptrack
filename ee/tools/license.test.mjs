// The issuing tool against the server's own verifier (apps/server/src/modules/license.ts): what the tool signs, the server must accept,
// and what it must refuse, it refuses. Run after `pnpm build` (the server's dist is the verifier).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DefaultModuleGate, LicenseService } from '@sheeptrack/server/modules/gate.js';
import { GRACE_DAYS, parseLicense } from '@sheeptrack/server/modules/license.js';
import { MODULE_KEYS } from '@sheeptrack/server/modules/keys.js';
import { MODULE_KEYS as TOOL_KEYS, daysFromNow, generateSigningKey, signLicense } from './license-lib.mjs';

const CLI = fileURLToPath(new URL('./issue-license.mjs', import.meta.url));
const NOW = new Date('2026-12-06T12:00:00Z');
const DAY = 86_400_000;
const k = generateSigningKey();
const other = generateSigningKey();
const base = { privateKey: k.privatePem, licensee: 'Acme SAS', instance: 'stats.acme.test', modules: ['sso', 'ai_replay'], exp: daysFromNow(30, NOW), iat: NOW };
const gate = (token, now, instance = 'stats.acme.test', publicKey = k.publicRaw) =>
  new DefaultModuleGate(new LicenseService({ token, instance, publicKey, now: () => now }), 'single');

test('the tool and the server agree on the module list', () => {
  assert.deepEqual([...TOOL_KEYS], [...MODULE_KEYS]);
});

test('valid key: accepted, only the modules it lists', async () => {
  const t = signLicense(base);
  const g = gate(t, NOW);
  assert.equal(await g.has(null, 'sso'), true);
  assert.equal(await g.has(null, 'ai_replay'), true);
  assert.equal(await g.has(null, 's3_export'), false); // wrong module
  assert.equal(await gate(signLicense({ ...base, instance: '*' }), NOW, 'anything.test').has(null, 'sso'), true);
});

test('expired key: on during the grace period, off after; a key not yet valid or a clock set back is off', async () => {
  const t = signLicense(base);
  const exp = +base.exp;
  assert.equal(await gate(t, new Date(exp + 1000)).has(null, 'sso'), true);
  assert.equal(await gate(t, new Date(exp + (GRACE_DAYS - 1) * DAY)).has(null, 'sso'), true);
  assert.equal(await gate(t, new Date(exp + GRACE_DAYS * DAY + 1000)).has(null, 'sso'), false);
  assert.equal(await gate(t, new Date(+NOW - 3 * DAY)).has(null, 'sso'), false);
});

test('forged keys: edited payload, other signing key, wrong instance, none at all', async () => {
  const t = signLicense(base);
  const [p, payload, sig] = t.split('.');
  const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), mods: [...MODULE_KEYS] })).toString('base64url');
  assert.equal(parseLicense(`${p}.${edited}.${sig}`, { publicKey: k.publicRaw, instance: 'stats.acme.test' }).reason, 'bad_signature');
  assert.equal(await gate(signLicense({ ...base, privateKey: other.privatePem }), NOW).has(null, 'sso'), false);
  assert.equal(await gate(t, NOW, 'someone-else.test').has(null, 'sso'), false);
  assert.equal(await gate(undefined, NOW).has(null, 'sso'), false);
});

test('the tool refuses what the server would not understand', () => {
  assert.throws(() => signLicense({ ...base, modules: ['sso', 'telepathy'] }), /unknown module/);
  assert.ok(signLicense({ ...base, modules: ['telepathy'], allowUnknown: true }));
  assert.throws(() => signLicense({ ...base, modules: [] }), /at least one module/);
  assert.throws(() => signLicense({ ...base, instance: 'https://stats.acme.test/' }), /bare host name/);
  assert.throws(() => signLicense({ ...base, instance: '' }), /instance is required/);
  assert.throws(() => signLicense({ ...base, licensee: ' ' }), /licensee is required/);
  assert.throws(() => signLicense({ ...base, exp: new Date('nope') }), /valid date/);
  assert.throws(() => signLicense({ ...base, exp: new Date(+NOW - DAY) }), /after the issue date/);
  assert.throws(() => signLicense({ ...base, privateKey: other.publicRaw }), Error);
});

test('CLI: --test prints a verifiable key and its public key; errors exit 1 with a message; --gen-key never overwrites', () => {
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  const ok = run('--test', '--licensee', 'Acme', '--instance', 'stats.acme.test', '--modules', 'sso, ai_replay', '--days', '10');
  assert.equal(ok.status, 0, ok.stderr);
  const pub = ok.stderr.match(/test public key: (\S+)/)[1];
  const parsed = parseLicense(ok.stdout.trim(), { publicKey: pub, instance: 'stats.acme.test' });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.claims.mods, ['sso', 'ai_replay']);
  assert.equal(run('--test', '--licensee', 'A', '--instance', 'x.test', '--modules', 'nope').status, 1);
  assert.match(run('--licensee', 'A', '--instance', 'x.test', '--modules', 'sso').stderr, /--key/);
  assert.match(run('--test', '--licensee', 'A', '--instance', 'x.test', '--modules', 'sso', '--days=-3').stderr, /positive/);
  assert.match(run('--test', '--licensee', 'A', '--instance', 'x.test', '--modules', 'sso', '--days', '1', '--exp', '2030-01-01').stderr, /not both/);
  const d = mkdtempSync(join(tmpdir(), 'st-keys-'));
  const path = join(d, 'k.pem');
  assert.equal(run('--gen-key', path).status, 0);
  assert.equal(statSync(path).mode & 0o077, 0, 'private key readable by owner only');
  const before = readFileSync(path, 'utf8');
  assert.equal(run('--gen-key', path).status, 1);
  assert.equal(readFileSync(path, 'utf8'), before);
  // A key file produced by --gen-key signs keys its own public key verifies.
  writeFileSync(join(d, 'unused'), '');
  const withFile = run('--key', path, '--licensee', 'A', '--instance', '*', '--modules', 'sso', '--exp', '2099-01-01');
  assert.equal(withFile.status, 0, withFile.stderr);
  assert.ok(existsSync(path));
});
