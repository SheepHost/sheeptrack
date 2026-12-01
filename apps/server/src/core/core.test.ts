import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAutoLink } from '../auth/oidc.service.js';
import { checkSecret } from '../config.js';
import { decrypt, encrypt } from './crypto.js';
import { Prisma } from '../generated/prisma/client.js';
import { limiter } from './limit.js';
import { PrismaService } from './prisma.service.js';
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

test('RateLimiter: a rate under 0.5/s still lets one request through (the default burst is never below one token)', () => {
  const r = new RateLimiter();
  const t0 = 1_000_000;
  assert.equal(r.take('slow', 0.2, undefined, t0), 0, 'first request: 0.2/s would give a burst of 0.4 tokens, which is never enough');
  assert.equal(r.take('slow', 0.2, undefined, t0), 5, 'second one waits for a whole token: 1 / 0.2 s');
  assert.equal(r.take('slow', 0.2, undefined, t0 + 4_999), 1, 'still short of a token');
  assert.equal(r.take('slow', 0.2, undefined, t0 + 5_000), 0, 'allowed again after 5 s');
  assert.equal(r.take('tiny', 0.001, 0.5, t0), 0, 'an explicit burst below one is raised to one too');
  assert.ok(r.take('tiny', 0.001, 0.5, t0) > 0, 'and it is one, not more');
});

test('RateLimiter.check: remaining tokens and time to refill, exactly at the burst', () => {
  const r = new RateLimiter();
  const t0 = 1_000_000;
  const seen = [];
  for (let i = 0; i < 5; i++) seen.push(r.check('k', 2, 4, t0));
  assert.deepEqual(seen.slice(0, 4).map((x) => x.remaining), [3, 2, 1, 0]);
  assert.deepEqual(seen.slice(0, 4).map((x) => x.wait), [0, 0, 0, 0], 'the burst is allowed');
  assert.equal(seen[4].wait, 1, 'burst + 1 is refused');
  assert.equal(seen[4].remaining, 0);
  assert.equal(seen[3].resetSeconds, 2, '4 tokens at 2/s');
  assert.equal(r.check('k', 2, 4, t0 + 1000).wait, 0, 'one second refills two tokens');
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
  // Flip one bit of a decoded byte: editing a base64 character could leave the bytes unchanged (padding bits, same letter).
  const raw = Buffer.from(data, 'base64url');
  raw[0] ^= 1;
  assert.throws(() => decrypt([iv, tag, raw.toString('base64url')].join('.')));
  const badTag = Buffer.from(tag, 'base64url');
  badTag[0] ^= 1;
  assert.throws(() => decrypt([iv, badTag.toString('base64url'), data].join('.')));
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

test('limiter: at most n at once, every call runs, errors free their slot', async () => {
  const slot = limiter(2);
  let active = 0, peak = 0;
  const job = (i: number) => slot(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (i === 1) throw new Error('boom');
    return i;
  });
  const out = await Promise.allSettled([0, 1, 2, 3, 4].map(job));
  assert.equal(peak, 2);
  assert.deepEqual(out.map((o) => (o.status === 'fulfilled' ? o.value : 'err')), [0, 'err', 2, 3, 4]);
  assert.equal(await slot(async () => 'free'), 'free');
});

test('deleteBatched: one transaction per batch until a short batch, rows picked by primary key', async () => {
  const counts = [3, 3, 1];
  const statements: string[] = [];
  const fake = {
    withOrg: async (_org: string, fn: (tx: unknown) => Promise<number>) =>
      fn({ $executeRaw: async (q: Prisma.Sql) => { statements.push(q.sql); return counts.shift()!; } }),
  };
  const n = await PrismaService.prototype.deleteBatched.call(fake as never, 'org', 'events', 'project_id, ts, id', Prisma.sql`project_id = ${'p'}::uuid`, 3);
  assert.equal(n, 7);
  assert.equal(statements.length, 3);
  assert.match(statements[0], /^DELETE FROM events WHERE \(project_id, ts, id\) IN \(SELECT project_id, ts, id FROM events WHERE project_id = \?::uuid LIMIT \?::int\)$/);
});
