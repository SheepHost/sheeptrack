import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES } from '@sheeptrack/server/auth/capabilities.js';
import { EXTERNAL_RESTRICTION, confirmToken, externalState, normalizeEmail, readConfirmToken, unlinked } from './external.js';
import { signExternalUnsubscribe, signUnsubscribe, verifyExternalUnsubscribe, verifyUnsubscribe } from './token.js';

const ORG = '11111111-1111-4111-8111-111111111111', SID = '22222222-2222-4222-8222-222222222222', RID = '33333333-3333-4333-8333-333333333333';

test('normalizeEmail: one plain address in lower case, nothing that could add a header or a second recipient', () => {
  assert.equal(normalizeEmail('  Ana.B+news@Example.CO.uk '), 'ana.b+news@example.co.uk');
  assert.equal(normalizeEmail('a@b.io'), 'a@b.io');
  for (const bad of [
    'Ana <ana@example.com>', 'a@x.com,b@x.com', 'a@x.com;b@x.com', 'a@x.com\r\nBcc: c@x.com', 'a@x.com\nBcc: c@x.com', 'a\r\n@x.com',
    'a b@x.com', 'a..b@x.com', '.a@x.com', 'a.@x.com', 'a@@x.com', 'a@x@y.com', 'ana@localhost', 'ana@x.c', 'ana@x.123', 'ana@-x.com',
    'élise@example.com', 'ana@exämple.com', '"a"@x.com', '(c)a@x.com', 'a@[127.0.0.1]', 'a@x.com\u0000', '', '   ',
    'a@' + 'x'.repeat(64) + '.com', 'a'.repeat(65) + '@x.com', 'a@' + 'b.'.repeat(130) + 'com',
  ]) assert.equal(normalizeEmail(bad), null, JSON.stringify(bad));
  for (const notString of [undefined, null, 42, ['a@x.com'], { email: 'a@x.com' }]) assert.equal(normalizeEmail(notString), null);
});

test('confirmation token: random, stored as a hash, names its ids and nothing else is read as one', () => {
  const a = confirmToken(ORG, RID), b = confirmToken(ORG, RID);
  assert.notEqual(a.token, b.token);
  assert.notEqual(a.hash, b.hash);
  assert.ok(!a.hash.includes(a.token.split('.')[3]), 'the stored hash does not contain the secret');
  assert.deepEqual(readConfirmToken(a.token), { orgId: ORG, recipientId: RID, hash: a.hash });
  const secret = a.token.split('.')[3];
  for (const bad of [
    a.token + 'x', a.token.slice(0, -1), a.token.replace('c1.', 'c2.'), a.token.toUpperCase(), ` ${a.token}`, `${a.token}\n`,
    signExternalUnsubscribe({ orgId: ORG, scheduleId: SID, recipientId: RID }), `c1.${'0'.repeat(32)}.${'0'.repeat(32)}`, '', 'x'.repeat(300),
  ]) assert.equal(readConfirmToken(bad), null, bad);
  assert.equal(readConfirmToken(42), null);
  // Another secret with the same ids reads, but its hash differs: the lookup by hash finds nothing.
  const forged = a.token.replace(secret, 'A'.repeat(43));
  assert.notEqual(readConfirmToken(forged)?.hash, a.hash);
});

test('unsubscribe tokens of members and outside people are never read as each other', () => {
  const member = signUnsubscribe({ orgId: ORG, scheduleId: SID, userId: RID });
  const outside = signExternalUnsubscribe({ orgId: ORG, scheduleId: SID, recipientId: RID });
  assert.deepEqual(verifyExternalUnsubscribe(outside), { orgId: ORG, scheduleId: SID, recipientId: RID });
  assert.equal(verifyExternalUnsubscribe(member), null);
  assert.equal(verifyUnsubscribe(outside), null);
  const [body, mac] = outside.split('.');
  assert.equal(verifyExternalUnsubscribe(`${body}.${mac.slice(0, -2)}AA`), null);
  assert.equal(verifyExternalUnsubscribe(`${Buffer.from(`x1.${ORG}.${SID}.${ORG}`).toString('base64url')}.${mac}`), null);
});

test('state shown for an outside address, and the narrowest view for their report', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  assert.equal(externalState({ state: 'pending', tokenExpiresAt: new Date('2026-12-22T12:00:01Z') }, now), 'pending');
  assert.equal(externalState({ state: 'pending', tokenExpiresAt: now }, now), 'expired');
  assert.equal(externalState({ state: 'pending', tokenExpiresAt: null }, now), 'expired');
  assert.equal(externalState({ state: 'confirmed', tokenExpiresAt: null }, now), 'confirmed');
  assert.equal(externalState({ state: 'unsubscribed', tokenExpiresAt: null }, now), 'unsubscribed');
  assert.equal(EXTERNAL_RESTRICTION.baseRole, 'viewer');
  assert.deepEqual([...EXTERNAL_RESTRICTION.removed].sort(), [...CAPABILITIES].sort());
});

test('unlinked: a name in a mail to someone who has not confirmed cannot become a link', () => {
  assert.equal(unlinked('Acme Inc.'), 'Acme Inc.');
  assert.equal(unlinked('Ana B. Smith'), 'Ana B. Smith');
  assert.equal(unlinked('v2.3 release'), 'v2\u20243 release');
  for (const name of ['http:http:////3639551848/login', 'hxxp:/\\/x', 'a:/b://c', 'https://evil.example/login', 'HTTP://evil.example', 'go to www.evil.example now', 'evil.co', 'ana@evil.example', 'javascript://x.y', 'ftp://a.b', 'évil.exämple']) {
    const out = unlinked(name);
    assert.ok(!/:[\\/]/.test(out) && !/\w\.\w/u.test(out) && !/[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(out), `${name} -> ${out}`);
  }
});
