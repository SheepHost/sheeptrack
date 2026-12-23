// What the people who dropped at a funnel step met in the session where they stopped, on a dataset counted by hand.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000, D0 = Math.floor((Date.now() - 5 * DAY) / DAY) * DAY;
const filters = { dateFrom: new Date(D0).toISOString(), dateTo: new Date(D0 + DAY).toISOString() };
interface Row { name: string; did: string; sid?: string | null; min: number; props?: Record<string, unknown> }
const api = (pid: string, p: string) => `/api/v1/projects/${pid}/analytics/${p}`;

async function project(): Promise<string> {
  const r = await A.client.req('POST', '/api/v1/projects', { name: `fe-${randomUUID()}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
const insert = (pid: string, rows: Row[]) => h.owner.query(
  `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
   SELECT $1, $2, gen_random_uuid(), x.ts, x.name, x.did, x.sid, 'prod', x.props::jsonb FROM unnest($3::timestamptz[], $4::text[], $5::text[], $6::uuid[], $7::text[]) AS x(ts, name, did, sid, props)`,
  [pid, A.orgId, rows.map((r) => new Date(D0 + r.min * 60_000).toISOString()), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => r.sid ?? null), rows.map((r) => JSON.stringify(r.props ?? {}))]);
const issue = async (pid: string, fingerprint: string, title: string, status = 'open') => (await h.owner.query(
  `INSERT INTO issues (project_id, organization_id, fingerprint, title, status, first_seen, last_seen, count) VALUES ($1, $2, $3, $4, $5, now(), now(), 1) RETURNING id`, [pid, A.orgId, fingerprint, title, status])).rows[0].id as string;
const ask = async (pid: string, body: object, c = A.client) => c.req('POST', api(pid, 'funnel/dropped/errors'), body);
const ok = async (pid: string, body: object) => { const r = await ask(pid, body); assert.equal(r.status, 201, r.text); return r.json; };
const err = (fingerprint: string) => ({ name: '$error', props: { fingerprint, type: 'TypeError', message: 'x' } });
const net = (method: string, url: string, status: number) => ({ name: '$network', props: { method, url, status } });
const NONE = { total: 0, examined: 0, withoutSession: 0, affected: 0, errors: 0, failedRequests: 0, rageClicks: 0, topErrors: [], topRequests: [] };
const steps = [{ event: 'cart' }, { event: 'pay' }, { event: 'done' }];

before(async () => { h = await start(); A = await signup(h.base, 'funnel-errors'); });
after(() => h?.close());

test('people are counted once, in the session where they stopped; ignored errors and successful requests are left out', async () => {
  const pid = await project();
  const s: Record<string, string> = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'old'].map((k) => [k, randomUUID()]));
  const [i1, i2] = [await issue(pid, 'f1', 'TypeError: price is undefined'), await issue(pid, 'f2', 'RangeError: date')];
  await issue(pid, 'noise', 'ResizeObserver loop', 'ignored');
  const U = 'https://shop.example.com', cart = (did: string, sid: string | null, min = 10, props = {}) => ({ name: 'cart', did, sid, min, props }), pay = (did: string, sid: string | null, min = 12) => ({ name: 'pay', did, sid, min });
  await insert(pid, [
    { name: '$pageview', did: 'a', sid: s.a, min: 9, props: { url: `${U}/cart` } },
    // a: two errors of the same group, one of another, a failed request twice
    cart('a', s.a, 10, { plan: 'pro' }), pay('a', s.a), { ...err('f1'), did: 'a', sid: s.a, min: 13 }, { ...err('f1'), did: 'a', sid: s.a, min: 14 }, { ...err('f2'), did: 'a', sid: s.a, min: 14 },
    { ...net('POST', `${U}/api/pay?card=1`, 500), did: 'a', sid: s.a, min: 13 }, { ...net('POST', `${U}/api/pay?card=2`, 500), did: 'a', sid: s.a, min: 13 },
    // b: same error group and same request, answered 502; on another host, no answer
    cart('b', s.b), pay('b', s.b), { ...err('f1'), did: 'b', sid: s.b, min: 11 }, { ...net('POST', `${U}/api/pay`, 502), did: 'b', sid: s.b, min: 13 }, { ...net('GET', 'https://api.bank.example/v1/check', 0), did: 'b', sid: s.b, min: 13 },
    // c: rage click only. d: an ignored error and a request that worked, 399 and 400 around the limit
    cart('c', s.c), pay('c', s.c), { name: '$rageclick', did: 'c', sid: s.c, min: 13 },
    cart('d', s.d), pay('d', s.d), { ...err('noise'), did: 'd', sid: s.d, min: 13 }, { ...net('GET', `${U}/ok`, 200), did: 'd', sid: s.d, min: 13 }, { ...net('GET', `${U}/moved`, 399), did: 'd', sid: s.d, min: 13 },
    // e: an error, but in an earlier session. f: no session at all. g: error, and it did convert
    cart('e', s.old, 1), { ...err('f1'), did: 'e', sid: s.old, min: 2 }, pay('e', s.e, 100),
    cart('f', null), pay('f', null), { ...err('f1'), did: 'f', sid: null, min: 13 },
    cart('g', s.g), pay('g', s.g), { ...err('f1'), did: 'g', sid: s.g, min: 13 }, { name: 'done', did: 'g', sid: s.g, min: 14 },
  ]);
  const want = {
    total: 6, examined: 6, withoutSession: 1, affected: 3, errors: 2, failedRequests: 2, rageClicks: 1,
    topErrors: [{ issueId: i1, title: 'TypeError: price is undefined', users: 2 }, { issueId: i2, title: 'RangeError: date', users: 1 }],
    topRequests: [
      { method: 'GET', host: 'api.bank.example', path: '/v1/check', status: 0, users: 1 },
      { method: 'POST', host: null, path: '/api/pay', status: 500, users: 1 }, { method: 'POST', host: null, path: '/api/pay', status: 502, users: 1 },
    ],
  };
  for (const order of ['strict', 'loose']) {
    const q = { filters, steps, windowSeconds: 7200, order, step: 3 };
    assert.deepEqual(await ok(pid, q), want, order);
    assert.equal((await A.client.req('POST', api(pid, 'funnel/dropped'), q)).json.total, want.total, 'same people as the list');
    assert.deepEqual(await ok(pid, { ...q, step: 2 }), NONE, `${order}: nobody dropped there`);
  }
  // one breakdown group: the value of the first step
  const g = await ok(pid, { filters, steps, windowSeconds: 7200, step: 3, breakdown: { property: 'plan' }, breakdownValue: 'pro' });
  assert.deepEqual([g.total, g.affected, g.topErrors.length, g.topRequests], [1, 1, 2, [{ method: 'POST', host: null, path: '/api/pay', status: 500, users: 1 }]]);
});

test('a group that no longer exists keeps its error type; an error without a fingerprint counts, unnamed; three lines at most', async () => {
  const pid = await project();
  const rows: Row[] = [];
  for (let i = 0; i < 5; i++) {
    const sid = randomUUID();
    rows.push({ name: 'cart', did: `p${i}`, sid, min: 1 });
    for (let k = 0; k <= i && k < 4; k++) rows.push({ ...err(`k${k}`), did: `p${i}`, sid, min: 2 }, { ...net('GET', `https://x.example/r${k}`, 404), did: `p${i}`, sid, min: 2 });
  }
  const sid = randomUUID();
  rows.push({ name: 'cart', did: 'bare', sid, min: 1 }, { name: '$error', did: 'bare', sid, min: 2 }, { name: '$network', did: 'bare', sid, min: 2, props: { status: 'oops' } });
  await insert(pid, rows);
  const r = await ok(pid, { filters, steps: [{ event: 'cart' }, { event: 'done' }], step: 2 });
  assert.deepEqual([r.total, r.affected, r.errors, r.failedRequests], [6, 6, 6, 5]);
  assert.deepEqual(r.topErrors, [5, 4, 3].map((users) => ({ issueId: null, title: 'TypeError', users })));
  assert.deepEqual(r.topRequests.map((x: any) => [x.path, x.users]), [['/r0', 5], ['/r1', 4], ['/r2', 3]]);
});

test('wrong steps are refused, an empty project answers zeros, a viewer may ask, another organization may not', async () => {
  const pid = await project();
  assert.deepEqual(await ok(pid, { filters, steps, step: 2 }), NONE);
  for (const bad of [{ step: 1 }, { step: 4 }, {}, { step: 2.5 }, { step: 2, steps: [{ event: 'a' }, { event: 'b', optional: true }, { event: 'c' }] }]) {
    assert.equal((await ask(pid, { filters, steps, ...bad })).status, 400, JSON.stringify(bad));
  }
  const V = await signup(h.base, 'fe-viewer'), other = await signup(h.base, 'fe-foreign');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  assert.equal((await ask(pid, { filters, steps, step: 2 }, V.client)).status, 201);
  assert.equal((await ask(pid, { filters, steps, step: 2 }, other.client)).status, 404);
});
