import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Secret, TOTP } from 'otpauth';
import { createHash } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex'); // not imported from core/: that would load the config before the harness sets its environment

let h: Harness;
before(async () => { h = await start(); });
after(() => h?.close());

const BACKUP_FORMAT = /^[a-z2-9]{5}-[a-z2-9]{5}$/;

// The second factor has its own per-account throttle (5 attempts per 5 minutes, failures and successes alike, shared by login, enabling,
// regenerating and disabling): each test below gets its own user and stays within that budget.
async function enrolled(label: string) {
  const u = await signup(h.base, label);
  const pw = { email: u.email, password: 'correct horse battery' };
  const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  const at = (steps: number) => totp.generate({ timestamp: Date.now() + steps * 30_000 });
  const verify = await u.client.req('POST', '/api/v1/auth/totp/verify', { code: at(0) }); // attempt 1 of 5
  assert.equal(verify.status, 200, verify.text);
  const codes: string[] = verify.json.backupCodes;
  const login = (code: string) => new Client(h.base).req('POST', '/api/v1/auth/login', { ...pw, totp: code });
  return { u, at, codes, login, verify };
}

test('TOTP backup codes: shown once at enrolment, single use, case and space tolerant', async () => {
  const { u, codes, login } = await enrolled('totp-backup');
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, BACKUP_FORMAT);
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, 10);

  // A backup code opens a session once; spelling variants of the same code are the same code.
  assert.equal((await login(codes[0])).status, 200);
  assert.equal((await login(codes[0])).status, 401, 'a spent backup code');
  assert.equal((await login(codes[0].toUpperCase())).status, 401, 'still spent when typed in capitals');
  assert.equal((await login(codes[1].toUpperCase().replace('-', ' '))).status, 200, 'capitals and a space instead of the dash');
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, 8);
});

test('TOTP backup codes: a dash is optional, and a wrong shape never matches', async () => {
  const { u, codes, login } = await enrolled('totp-backup-shape');
  assert.equal((await login(codes[2].replace('-', ''))).status, 200, 'no dash');
  assert.equal((await login('abcde-fghij')).status, 401, 'a code that was never issued');
  assert.equal((await login(codes[3].slice(0, 9))).status, 401, 'one character short');
  assert.equal((await login(codes[3] + 'a')).status, 401, 'one character too many');
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, 9);
});

test('TOTP backup codes: regenerated with a TOTP code from the app, the old set is dead', async () => {
  const { u, at, codes, login } = await enrolled('totp-backup-regen');
  // Regenerating needs a TOTP code from the app: a backup code is refused, and so is a request without a session.
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: codes[4] })).status, 401);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/totp/backup-codes', { code: at(1) })).status, 401, 'needs a session');
  const regen = await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: at(1) });
  assert.equal(regen.status, 200, regen.text);
  const fresh: string[] = regen.json.backupCodes;
  assert.equal(fresh.length, 10);
  assert.ok(fresh.every((c) => !codes.includes(c)));
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, 10);
  assert.equal((await login(codes[4])).status, 401, 'old unused code dead after regeneration');
  assert.equal((await login(fresh[0])).status, 200);
  const audit = await u.client.req('GET', `/api/v1/organizations/${u.orgId}/audit`);
  assert.ok(audit.json.some((a: { action: string }) => a.action === 'user.totp_backup_codes_regenerate'));
});

test('TOTP backup codes: a backup code confirms the disable, the codes go with the secret, enabling again gives a new set', async () => {
  const { u, codes } = await enrolled('totp-backup-disable');
  const other = new Client(h.base);
  other.cookies = new Map(u.client.cookies);
  const off = await u.client.req('POST', '/api/v1/auth/totp/disable', { code: codes[1] });
  assert.equal(off.status, 200, off.text);
  assert.equal((await other.req('GET', '/api/v1/me')).status, 401, 'other sessions revoked');
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, undefined);
  const row = await h.owner.query('SELECT totp_backup_hashes FROM users WHERE email = $1', [u.email]);
  assert.deepEqual(row.rows[0].totp_backup_hashes, []);

  const again = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  const totp2 = new TOTP({ secret: Secret.fromBase32(again.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  const on = await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp2.generate() });
  assert.equal(on.status, 200, on.text);
  assert.equal(on.json.backupCodes.length, 10);
  assert.ok(on.json.backupCodes.every((c: string) => !codes.includes(c)));
  const hashes: string[] = (await h.owner.query('SELECT totp_backup_hashes FROM users WHERE email = $1', [u.email])).rows[0].totp_backup_hashes;
  assert.equal(hashes.length, 10);
  assert.ok(!codes.some((c) => hashes.includes(sha256(c.replace('-', '')))), 'no old code survives');
  assert.ok(on.json.backupCodes.every((c: string) => hashes.includes(sha256(c.replace('-', '')))), 'stored as SHA-256 of the code without its dash');
});

test('TOTP backup codes: regenerating needs TOTP to be on, and a wrong app code is refused', async () => {
  const u = await signup(h.base, 'totp-backup-off');
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: '123456' })).status, 409, 'TOTP is off');
  const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp.generate() })).status, 200);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: '000000' })).status, 401);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: 'not a code' })).status, 401);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: 'x'.repeat(17) })).status, 400, 'over the length limit');
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/backup-codes', { code: '12345' })).status, 400, 'under the length limit');
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.backupCodesRemaining, 10, 'refused calls change nothing');
});

test('TOTP backup code used by concurrent requests: exactly one wins', async () => {
  const u = await signup(h.base, 'totp-backup-race');
  const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  const { backupCodes } = (await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp.generate() })).json;
  const pw = { email: u.email, password: 'correct horse battery' };
  const res = await Promise.all(Array.from({ length: 4 }, () => new Client(h.base).req('POST', '/api/v1/auth/login', { ...pw, totp: backupCodes[0] })));
  assert.equal(res.filter((r) => r.status === 200).length, 1, res.map((r) => r.status).join());
});
