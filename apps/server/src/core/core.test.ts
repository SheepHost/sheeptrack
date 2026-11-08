import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAutoLink } from '../auth/oidc.service.js';
import { decrypt, encrypt } from './crypto.js';
import { RateLimiter } from './rate-limiter.js';
import { limitsOf } from './usage.service.js';

test('RateLimiter: burst, refill, Retry-After, isolation per key', () => {
  const r = new RateLimiter();
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) assert.equal(r.take('k', 2, 4, t0), 0);
  assert.equal(r.take('k', 2, 4, t0), 1, 'empty bucket: wait ~1 s');
  assert.equal(r.take('other', 2, 4, t0), 0, 'other keys unaffected (noisy tenant)');
  assert.equal(r.take('k', 2, 4, t0 + 500), 0, '0.5 s refills one token at 2/s');
  r.sweep(1000, t0 + 10_000);
  assert.equal(r.size, 0);
});

test('RateLimiter: sweeps refilled buckets by itself, keeps the ones still draining', () => {
  const r = new RateLimiter();
  const t0 = 1_000_000;
  r.take('slow', 1 / 3600, 1, t0); // empty for an hour
  for (let i = 0; i < 998; i++) r.take(`k${i}`, 1, 1, t0); // full again after 1 s
  r.take('trigger', 1, 1, t0 + 5_000); // 1000th take
  assert.equal(r.size, 2, 'only "slow" and the new key remain');
  assert.equal(r.take('slow', 1 / 3600, 1, t0 + 6_000) > 0, true, 'slow bucket still enforced');
});

test('encrypt/decrypt round trip, tampering detected', () => {
  const c = encrypt('JBSWY3DPEHPK3PXP');
  assert.equal(decrypt(c), 'JBSWY3DPEHPK3PXP');
  assert.notEqual(encrypt('x'), encrypt('x'));
  const [iv, tag, data] = c.split('.');
  assert.throws(() => decrypt([iv, tag, data.slice(0, -2) + (data.endsWith('A') ? 'B' : 'A') + data.slice(-1)].join('.')));
});

test('canAutoLink: fail closed (OIDC e-mail linking)', () => {
  const issuer = 'https://id.sheephost.fr';
  const ok = { issuer, email: 'a@b.fr', emailVerified: true };
  assert.ok(canAutoLink(ok, issuer));
  assert.ok(canAutoLink({ ...ok, issuer: `${issuer}/` }, issuer));
  assert.ok(!canAutoLink({ ...ok, emailVerified: false }, issuer), 'unverified e-mail');
  assert.ok(!canAutoLink({ ...ok, issuer: 'https://evil.example' }, issuer), 'other issuer');
  assert.ok(!canAutoLink({ ...ok, email: undefined }, issuer), 'no e-mail');
  assert.ok(!canAutoLink(ok, undefined), 'OIDC not configured');
});

test('limitsOf: plan overrides defaults, no plan = defaults', () => {
  assert.equal(limitsOf(null).ingest_rps, 1000);
  assert.deepEqual(limitsOf({ limits: { ingest_rps: 5, projects: 2 } }), { ingest_rps: 5, projects: 2 });
});
