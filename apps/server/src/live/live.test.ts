import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Restrictions } from '../auth/restrictions.service.js';
import { PgEventStore, LIVE_CONCURRENCY } from '../analytics/pg-event-store.js';
import { nextLiveCursor } from '../analytics/sql/events.js';
import { config } from '../config.js';
import type { Principal } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { LiveController } from './live.controller.js';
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

// ---------- LiveController: stream lifecycle ----------

const ORG = '00000000-0000-4000-8000-0000000000a1';
const PID = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000c1';
const tick = () => new Promise<void>((r) => setImmediate(r));

interface Harness { principal: Principal; membership: unknown; scopeFails: () => unknown; polls: number }

function open(h: Harness) {
  const analytics = {
    scope: async () => { const e = h.scopeFails(); if (e) throw e; return { orgId: ORG, projectId: PID, tz: 'UTC' }; },
    store: { live: async () => { h.polls++; return { events: [], cursor: null }; } },
  };
  const auth = { authenticate: async () => h.principal };
  const prisma = {
    project: { findUnique: async () => ({ organizationId: ORG }) },
    membership: { findUnique: async () => h.membership },
    projectMember: { findUnique: async () => null },
  };
  const ctrl = new LiveController(analytics as never, auth as never, prisma as never, new Reflector(), new Restrictions({} as never));
  const req = { params: { projectId: PID }, headers: {}, cookies: {}, method: 'GET' };
  const msgs: { type?: string; data?: { message?: string } }[] = [];
  let done = false;
  const sub = ctrl.stream(req as never, { orgId: ORG, principal: h.principal }, PID, {} as never).subscribe({ next: (m) => msgs.push(m as never), complete: () => { done = true; } });
  return { msgs, sub, done: () => done };
}

const user = (): Principal => ({ kind: 'user', id: USER, orgId: ORG });
const errors = (msgs: { type?: string; data?: { message?: string } }[]) => msgs.filter((m) => m.type === 'error').map((m) => m.data?.message);

test('live: a deleted project ends the stream once, with a generic message', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h: Harness = { principal: user(), membership: { role: 'viewer' }, scopeFails: () => new NotFoundException(), polls: 0 };
  const s = open(h);
  await tick();
  assert.deepEqual(errors(s.msgs), ['Project not found']);
  assert.equal(s.done(), true);
  t.mock.timers.tick(10_000); // no timer left running: no further error every 2 s
  await tick();
  assert.deepEqual(errors(s.msgs), ['Project not found']);
  s.sub.unsubscribe();
});

test('live: other failures never leak their raw message and do not stop the stream', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  let fail: unknown = new Error('relation "events_2026_11" does not exist (host=10.0.0.5)');
  const h: Harness = { principal: user(), membership: { role: 'viewer' }, scopeFails: () => fail, polls: 0 };
  const s = open(h);
  await tick();
  assert.deepEqual(errors(s.msgs), ['Live feed temporarily unavailable']);
  assert.equal(s.done(), false);
  fail = null; // the database is back: the next poll goes through
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(h.polls, 1);
  s.sub.unsubscribe();
});

test('live: the recheck every minute re-applies membership and API key scopes', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  // still a member: the stream survives the recheck
  const ok: Harness = { principal: user(), membership: { role: 'viewer' }, scopeFails: () => null, polls: 0 };
  const a = open(ok);
  await tick();
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(a.done(), false);
  a.sub.unsubscribe();

  // membership removed
  const gone: Harness = { principal: user(), membership: { role: 'viewer' }, scopeFails: () => null, polls: 0 };
  const b = open(gone);
  await tick();
  gone.membership = null;
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(b.done(), true);
  assert.deepEqual(errors(b.msgs), ['Session expired or access revoked']);

  // API key narrowed to another area (no analytics scope any more)
  const key: Harness = { principal: { kind: 'api_key', id: 'k1', orgId: ORG, projectId: PID, scopes: ['analytics:read'] }, membership: null, scopeFails: () => null, polls: 0 };
  const c = open(key);
  await tick();
  key.principal = { ...key.principal, scopes: ['flags:read'] };
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(c.done(), true);

  // API key moved to another project
  const other: Harness = { principal: { kind: 'api_key', id: 'k2', orgId: ORG, projectId: PID, scopes: ['read'] }, membership: null, scopeFails: () => null, polls: 0 };
  const d = open(other);
  await tick();
  other.principal = { ...other.principal, projectId: '00000000-0000-4000-8000-0000000000b2' };
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(d.done(), true);
});

test('live: a failing recheck keeps the stream open and reports a generic error', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h: Harness = { principal: user(), membership: { role: 'viewer' }, scopeFails: () => null, polls: 0 };
  const analytics = { scope: async () => ({ orgId: ORG, projectId: PID, tz: 'UTC' }), store: { live: async () => ({ events: [], cursor: null }) } };
  let down = false;
  const prisma = {
    project: { findUnique: async () => { if (down) throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); return { organizationId: ORG }; } },
    membership: { findUnique: async () => h.membership },
    projectMember: { findUnique: async () => null },
  };
  const ctrl = new LiveController(analytics as never, { authenticate: async () => h.principal } as never, prisma as never, new Reflector(), new Restrictions({} as never));
  const msgs: { type?: string; data?: { message?: string } }[] = [];
  let done = false;
  ctrl.stream({ params: { projectId: PID }, headers: {}, cookies: {}, method: 'GET' } as never, { orgId: ORG, principal: h.principal }, PID, {} as never)
    .subscribe({ next: (m) => msgs.push(m as never), complete: () => { done = true; } });
  await tick();
  down = true;
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(done, false);
  assert.deepEqual(errors(msgs), ['Live feed temporarily unavailable']);
});

// ---------- PgEventStore: the live feed has its own semaphore ----------

test('PgEventStore: live polls are not queued behind saturated analytics, and are bounded themselves', async () => {
  const hang = new Promise<never>(() => {});
  const started: string[] = [];
  const prisma = {
    withOrg: (org: string, fn: (tx: unknown) => Promise<unknown>) => {
      started.push(org);
      return org.startsWith('slow') ? hang : fn({ $executeRaw: async () => 0, $queryRaw: async () => [] });
    },
  };
  const store = new PgEventStore(prisma as never);
  const sc = (orgId: string) => ({ orgId, projectId: PID, tz: 'UTC' });
  for (let i = 0; i < config.analyticsConcurrency + 2; i++) void store.names(sc(`slow-a${i}`), {} as never, undefined, 10);
  await tick();
  assert.equal(started.length, config.analyticsConcurrency, 'analytics saturated: the extra queries wait');
  const timeout = new Promise<'starved'>((r) => setTimeout(() => r('starved'), 500).unref());
  const r = await Promise.race([store.live(sc('fast'), null, 30, undefined), timeout]);
  assert.notEqual(r, 'starved', 'a live poll waited behind saturated analytics');
  assert.deepEqual((r as { events: unknown[] }).events, []);

  // live slots: LIVE_CONCURRENCY hanging polls fill the semaphore, the next one waits
  const before = started.length;
  for (let i = 0; i < LIVE_CONCURRENCY + 1; i++) void store.live(sc(`slow-l${i}`), null, 30, undefined);
  await tick();
  assert.equal(started.length - before, LIVE_CONCURRENCY);
});

test('live: at most 5 streams per principal and 100 per organization, a slot comes back when a stream ends or its response closes', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const analytics = { scope: async () => ({ orgId: ORG, projectId: PID, tz: 'UTC' }), store: { live: async () => ({ events: [], cursor: null }) } };
  const ctrl = new LiveController(analytics as never, { authenticate: async () => user() } as never, {} as never, new Reflector(), new Restrictions({} as never));
  const principal = (id: string): Principal => ({ kind: 'user', id, orgId: ORG });
  let closeLast = () => {}; // closes the response of the stream opened last
  const stream = (who: Principal, org = ORG) => {
    const res = { once: (_e: string, fn: () => void) => { closeLast = fn; } };
    return ctrl.stream({ params: { projectId: PID }, headers: {}, cookies: {}, method: 'GET', res } as never, { orgId: org, principal: who }, PID, {} as never);
  };
  const opened = Array.from({ length: 5 }, () => stream(principal(USER)).subscribe());
  assert.throws(() => stream(principal(USER)), (e: unknown) => e instanceof TooManyRequestsException && e.getStatus() === 429 && e.retryAfter === 30);
  assert.doesNotThrow(() => stream(principal('00000000-0000-4000-8000-0000000000c2')).subscribe().unsubscribe(), 'another user is not affected');
  assert.doesNotThrow(() => stream({ kind: 'api_key', id: USER, orgId: ORG }).subscribe().unsubscribe(), 'a key with the same id is another principal');

  opened[0].unsubscribe();
  const again = stream(principal(USER)).subscribe(); // the freed slot is usable
  assert.throws(() => stream(principal(USER)), TooManyRequestsException);
  opened[0].unsubscribe(); // idempotent: it must not free a second slot
  assert.throws(() => stream(principal(USER)), TooManyRequestsException);

  // A stream Nest never subscribed to: the response closing gives its slot back, once (a later teardown does not free another).
  void stream(principal('00000000-0000-4000-8000-0000000000c3'));
  const closeUnsubscribed = closeLast;
  const keep = Array.from({ length: 4 }, () => stream(principal('00000000-0000-4000-8000-0000000000c3')).subscribe());
  assert.throws(() => stream(principal('00000000-0000-4000-8000-0000000000c3')), TooManyRequestsException);
  closeUnsubscribed(); // the response of the stream that was never subscribed closes
  closeUnsubscribed(); // idempotent
  assert.doesNotThrow(() => stream(principal('00000000-0000-4000-8000-0000000000c3')).subscribe().unsubscribe());

  // Organization cap: 100 streams from 20 users, the 101st is refused whoever asks.
  const org = '00000000-0000-4000-8000-0000000000a9';
  const many = Array.from({ length: 100 }, (_, i) => stream(principal(`u${Math.floor(i / 5)}`), org).subscribe());
  assert.throws(() => stream(principal('someone-else'), org), (e: Error) => e instanceof TooManyRequestsException && /Too many live streams/.test(e.message));
  assert.doesNotThrow(() => stream(principal('someone-else'), ORG).subscribe().unsubscribe(), 'another organization is not affected');
  for (const s of [...opened, again, ...keep, ...many]) s.unsubscribe();
});
