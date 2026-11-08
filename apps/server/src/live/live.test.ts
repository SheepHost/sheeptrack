import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextLiveCursor } from '../analytics/sql/events.js';
import { credentialsExpiry } from './live.lib.js';

test('nextLiveCursor: keeps the latest arrival and the ids sent inside the overlap window', () => {
  const r = (id: string, at: string) => ({ id, at });
  const c1 = nextLiveCursor(null, [r('a', '2026-11-08T10:00:00.000000Z'), r('b', '2026-11-08T10:00:10.000000Z')])!;
  assert.equal(c1.at, '2026-11-08T10:00:10.000000Z');
  assert.deepEqual(c1.sent!.map((x) => x.id), ['a', 'b']);
  // a late commit older than the cursor does not move it back; 'a' leaves the window once the cursor is 16 s past it
  const c2 = nextLiveCursor(c1, [r('late', '2026-11-08T10:00:05.000000Z')])!;
  assert.equal(c2.at, c1.at);
  assert.deepEqual(c2.sent!.map((x) => x.id), ['a', 'b', 'late']);
  const c3 = nextLiveCursor(c2, [r('c', '2026-11-08T10:00:17.000000Z')])!;
  assert.deepEqual(c3.sent!.map((x) => x.id), ['b', 'late', 'c']);
  assert.equal(nextLiveCursor(c3, []), c3);
});

test('credentialsExpiry: session JWT exp, support grant end, API keys never', () => {
  const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
  assert.equal(credentialsExpiry({ cookies: { st_session: jwt({ exp: 2000 }) } }, { kind: 'user', id: 'u' }), 2_000_000);
  assert.equal(credentialsExpiry({ cookies: { st_session: jwt({ exp: 2000 }) } }, { kind: 'user', id: 'u', support: { operatorId: 'o', expiresAt: 5 } }), 5);
  assert.equal(credentialsExpiry({ cookies: {} }, { kind: 'api_key', id: 'k' }), Infinity);
  assert.equal(credentialsExpiry({ cookies: { st_session: 'garbage' } }, { kind: 'user', id: 'u' }), Infinity);
});
