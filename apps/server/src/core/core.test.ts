import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAutoLink } from '../auth/oidc.service.js';
import { checkSecret } from '../config.js';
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

test('checkSecret: production refuses short or placeholder secrets, dev keeps defaults', () => {
  const dev = 'change-me-jwt-secret-at-least-32-characters';
  assert.equal(checkSecret('JWT_SECRET', dev, false), dev);
  assert.throws(() => checkSecret('JWT_SECRET', dev, true), /JWT_SECRET/);
  assert.throws(() => checkSecret('JWT_SECRET', 'a'.repeat(31), true), /at least 32/);
  assert.equal(checkSecret('JWT_SECRET', 'a'.repeat(64), true), 'a'.repeat(64));
});
