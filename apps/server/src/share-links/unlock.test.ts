import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRANT_MS, signGrant, verifyGrant } from './unlock.js';

const LINK = '0b8a1f5e-2c3d-4e5f-8a9b-0c1d2e3f4a5b';
const HASH = '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA';

test('a grant opens its link until it expires, never past the link itself', () => {
  const now = 1_800_000_000_000;
  const { grant, expiresAt } = signGrant(LINK, HASH, null, now);
  assert.equal(expiresAt.getTime(), now + GRANT_MS);
  assert.equal(verifyGrant(grant, LINK, HASH, now), true);
  assert.equal(verifyGrant(grant, LINK, HASH, now + GRANT_MS - 1), true);
  assert.equal(verifyGrant(grant, LINK, HASH, now + GRANT_MS), false, 'expired at the exact millisecond');
  const short = signGrant(LINK, HASH, new Date(now + 60_000), now);
  assert.equal(short.expiresAt.getTime(), now + 60_000, 'capped by the link expiry');
});

test('a grant is bound to the link and to the password hash, and cannot be edited', () => {
  const now = 1_800_000_000_000;
  const { grant } = signGrant(LINK, HASH, null, now);
  assert.equal(verifyGrant(grant, LINK.replace('0b8a', '0b8b'), HASH, now), false);
  assert.equal(verifyGrant(grant, LINK, `${HASH}x`, now), false);
  const [v, exp, mac] = grant.split('.');
  assert.equal(verifyGrant(`${v}.${Number(exp) + 1}.${mac}`, LINK, HASH, now), false);
  assert.equal(verifyGrant(`g2.${exp}.${mac}`, LINK, HASH, now), false);
  assert.equal(verifyGrant(`${grant}.x`, LINK, HASH, now), false);
  assert.equal(verifyGrant(`${v}.${exp}.${mac.slice(0, -2)}`, LINK, HASH, now), false, 'truncated signature');
  for (const bad of [undefined, null, 42, '', 'g1', 'g1..', 'g1.abc.def', `g1.1e20.${mac}`, 'x'.repeat(201)]) assert.equal(verifyGrant(bad, LINK, HASH, now), false, String(bad));
});
