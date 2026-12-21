// Strict funnels order events by (ts, id): events of the same millisecond still chain, and one event never satisfies two stages.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
const T = new Date(Math.floor((Date.now() - 5 * DAY) / DAY) * DAY + 10 * 3600_000); // 10:00:00.000 UTC, 5 days ago
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`; // ids ordered like n
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'funnel-ties');
});
after(() => h?.close());

async function setup() {
  const r = await A.client.req('POST', '/api/v1/projects', { name: `ties-${randomUUID()}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
}
async function insert(pid: string, rows: { n: number; name: string; did: string; ms?: number; props?: object }[]) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, x.id, x.ts, x.name, x.did, 'prod', x.props::jsonb
     FROM unnest($3::uuid[], $4::timestamptz[], $5::text[], $6::text[], $7::text[]) AS x(id, ts, name, did, props)`,
    [pid, A.orgId, rows.map((r) => id(r.n)), rows.map((r) => new Date(T.getTime() + (r.ms ?? 0)).toISOString()), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => JSON.stringify(r.props ?? {}))]);
}
const post = async (pid: string, path: string, body: object) => {
  const r = await A.client.req('POST', api(`/analytics/${path}`, pid), body);
  assert.equal(r.status, 201, r.text);
  return r.json;
};
const filters = { dateFrom: new Date(T.getTime() - DAY).toISOString(), dateTo: new Date(T.getTime() + DAY).toISOString() };
const counts = (r: any) => r.groups[0].steps.map((s: any) => s.count);

test('strict funnel: events of the same millisecond chain by id; one event never counts for two stages', async () => {
  const pid = await setup();
  await insert(pid, [
    { n: 1, name: 'ft_a', did: 'u1' }, { n: 2, name: 'ft_b', did: 'u1' }, { n: 3, name: 'ft_c', did: 'u1', ms: 1000 }, // same instant, a before b by id
    { n: 11, name: 'ft_a', did: 'u2' }, { n: 10, name: 'ft_b', did: 'u2' },                                              // same instant, b has the lower id: not after a
    { n: 20, name: 'ft_a', did: 'u3' },                                                                                  // a single a
    { n: 30, name: 'ft_a', did: 'u4' }, { n: 31, name: 'ft_a', did: 'u4' },                                              // two a, same instant
    { n: 40, name: 'ft_a', did: 'u5', props: { plan: 'pro' } }, { n: 41, name: 'ft_b', did: 'u5' }, { n: 42, name: 'ft_c', did: 'u5' }, // three stages, one instant
  ]);
  const base = { filters, windowSeconds: 3600 };
  const abc = [{ event: 'ft_a' }, { event: 'ft_b' }, { event: 'ft_c' }];
  assert.deepEqual(counts(await post(pid, 'funnel', { ...base, steps: abc })), [5, 2, 2], 'u1 and u5 convert; u2 does not (b before a by id)');
  // the same event name twice: needs two distinct events, a lone event does not satisfy both stages
  assert.deepEqual(counts(await post(pid, 'funnel', { ...base, steps: [{ event: 'ft_a' }, { event: 'ft_a' }] })), [5, 1]);
  assert.deepEqual(counts(await post(pid, 'funnel', { ...base, steps: [{ event: 'ft_a' }, { event: 'ft_a' }, { event: 'ft_a' }] })), [5, 1, 0]);
  // optional middle stage: done by u1 and u5, skipped by the others, which still go on (none of them has a c)
  const opt = await post(pid, 'funnel', { ...base, steps: [{ event: 'ft_a' }, { event: 'ft_b', optional: true }, { event: 'ft_c' }] });
  assert.deepEqual(counts(opt), [5, 2, 2]);
  assert.deepEqual(opt.groups[0].steps.map((s: any) => s.reached), [5, 5, 2]);
  // breakdown on the first-step event
  const bd = await post(pid, 'funnel', { ...base, steps: abc, breakdown: { property: 'plan' } });
  assert.deepEqual(bd.groups.map((g: any) => [g.breakdown, g.steps.map((s: any) => s.count)]).sort(), [['(none)', [4, 1, 1]], ['pro', [1, 1, 1]]]);
  // loose order ignores the order: u2 has an a and a b
  assert.deepEqual(counts(await post(pid, 'funnel', { ...base, steps: abc, order: 'loose' })), [5, 3, 2]);
  // dropped at step 2: everyone who did a but never reached b after it
  const dropped = await post(pid, 'funnel/dropped', { ...base, steps: abc, step: 2 });
  assert.deepEqual(dropped.users.map((u: any) => u.distinctId).sort(), ['u2', 'u3', 'u4']);
  // correlation uses the same chain: success = reached the last stage
  const corr = await post(pid, 'correlation', { filters, steps: abc, windowSeconds: 3600, minUsers: 1 });
  assert.deepEqual([corr.successUsers, corr.failureUsers], [2, 3]);
});

test('strict funnel: the window edge is inclusive, an event a millisecond earlier is still before', async () => {
  const pid = await setup();
  await insert(pid, [
    { n: 1, name: 'ft_a', did: 'w1' }, { n: 2, name: 'ft_b', did: 'w1', ms: 3600_000 },     // exactly on the window edge: counted
    { n: 3, name: 'ft_a', did: 'w2' }, { n: 4, name: 'ft_b', did: 'w2', ms: 3600_001 },     // 1 ms past it
    { n: 6, name: 'ft_b', did: 'w3', ms: -1 }, { n: 5, name: 'ft_a', did: 'w3' },           // b a millisecond before a, lower id notwithstanding
  ]);
  assert.deepEqual(counts(await post(pid, 'funnel', { filters, windowSeconds: 3600, steps: [{ event: 'ft_a' }, { event: 'ft_b' }] })), [3, 1]);
});

test('funnel dropped: the session returned is the one of the last event in (ts, id) order, whatever the physical order of the rows', async () => {
  const pid = await setup();
  const put = (n: number, name: string, did: string, session: string) => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props, session_id) VALUES ($1,$2,$3,$4,$5,$6,'prod','{}'::jsonb,$7)`,
    [pid, A.orgId, id(n), T.toISOString(), name, did, session]);
  // two events of the same instant in two sessions; the one with the higher id is the last of the chain
  await put(1, 'ft_a', 'd1', 'd1-low'); await put(2, 'ft_a', 'd1', 'd1-high');   // ascending physical order
  await put(4, 'ft_a', 'd2', 'd2-high'); await put(3, 'ft_a', 'd2', 'd2-low');    // descending
  await put(6, 'ft_a', 'd3', 'd3-high'); await put(5, 'ft_a', 'd3', 'd3-low');
  for (const order of ['strict', 'loose']) {
    const r = await post(pid, 'funnel/dropped', { filters, windowSeconds: 3600, steps: [{ event: 'ft_a' }, { event: 'ft_b' }], step: 2, order });
    const sessions = Object.fromEntries(r.users.map((u: any) => [u.distinctId, u.sessionId]));
    assert.deepEqual(sessions, { d1: 'd1-high', d2: 'd2-high', d3: 'd3-high' }, order);
  }
});

test('loose funnel breakdown: events of the same instant take the value of the lowest id, like the strict chain', async () => {
  const pid = await setup();
  await insert(pid, [
    { n: 50, name: 'ft_a', did: 'b1', props: { plan: 'aaa' } }, { n: 51, name: 'ft_a', did: 'b1', props: { plan: 'zzz' } }, // lowest id carries 'aaa' (max() of the text would give 'zzz')
    { n: 60, name: 'ft_a', did: 'b2', props: { plan: 'zzz' } }, { n: 61, name: 'ft_a', did: 'b2', props: { plan: 'aaa' } },
  ]);
  for (const order of ['strict', 'loose']) {
    const r = await post(pid, 'funnel', { filters, windowSeconds: 3600, steps: [{ event: 'ft_a' }, { event: 'ft_b' }], breakdown: { property: 'plan' }, order });
    assert.deepEqual(r.groups.map((g: any) => [g.breakdown, g.steps[0].count]).sort(), [['aaa', 1], ['zzz', 1]], order);
  }
});

test('loose funnel breakdown: the group is the property of the first step event, even when another step happens earlier', async () => {
  const pid = await setup();
  await insert(pid, [
    { n: 1, name: 'ft_b', did: 'l1', ms: -1000 }, { n: 2, name: 'ft_a', did: 'l1', props: { plan: 'pro' } },    // b before a: still 'pro'
    { n: 3, name: 'ft_b', did: 'l2', ms: -1000, props: { plan: 'wrong' } }, { n: 4, name: 'ft_a', did: 'l2', props: { plan: 'free' } },
    { n: 5, name: 'ft_a', did: 'l3', props: { plan: 'pro' } }, { n: 6, name: 'ft_b', did: 'l3', ms: 1000 },    // a first
    { n: 7, name: 'ft_b', did: 'l4', props: { plan: 'pro' } },                                                   // no step 1: in no group
  ]);
  const r = await post(pid, 'funnel', { filters, windowSeconds: 3600, steps: [{ event: 'ft_a' }, { event: 'ft_b' }], breakdown: { property: 'plan' }, order: 'loose' });
  assert.deepEqual(r.groups.map((g: any) => [g.breakdown, g.steps.map((s: any) => s.count)]).sort(), [['free', [1, 1]], ['pro', [2, 2]]]);
});

test('funnel: a conversion that starts inside the period completes inside the window, past the end of the period', async () => {
  const pid = await setup();
  const H = 3600_000;
  await insert(pid, [
    { n: 1, name: 'ft_a', did: 'p1', ms: -1000 }, { n: 2, name: 'ft_b', did: 'p1', ms: 2 * H },          // starts in the period, ends 2 h after it
    { n: 3, name: 'ft_a', did: 'p2', ms: -1000 }, { n: 4, name: 'ft_b', did: 'p2', ms: 4 * H },          // past the window (3 h)
    { n: 5, name: 'ft_a', did: 'p3', ms: 10 * H }, { n: 6, name: 'ft_b', did: 'p3', ms: 11 * H },        // starts after the period: not counted
    { n: 7, name: 'ft_a', did: 'p4', ms: -1000 }, { n: 8, name: 'ft_b', did: 'p4', ms: 3 * H - 1000 },   // exactly on the window edge
  ]);
  const edge = { dateFrom: new Date(T.getTime() - H).toISOString(), dateTo: T.toISOString() };
  const steps = [{ event: 'ft_a' }, { event: 'ft_b' }];
  for (const order of ['strict', 'loose']) {
    const r = await post(pid, 'funnel', { filters: edge, windowSeconds: 3 * 3600, steps, order });
    assert.deepEqual(counts(r), [3, 2], order);
    const d = await post(pid, 'funnel/dropped', { filters: edge, windowSeconds: 3 * 3600, steps, step: 2, order });
    assert.deepEqual(d.users.map((u: any) => u.distinctId), ['p2'], order);
  }
  // a funnel breakdown and the previous period follow the same rule
  const cmp = await post(pid, 'funnel', { filters: { dateFrom: T.toISOString(), dateTo: new Date(T.getTime() + 12 * H).toISOString() }, windowSeconds: 3 * 3600, steps, compare: true });
  assert.deepEqual(counts(cmp), [1, 1]);
  assert.deepEqual(counts(cmp.previous), [3, 2]);
});

test('compare: both periods get the same time to convert', async () => {
  const pid = await setup();
  const H = 3600_000, now = Date.now() - T.getTime(); // ms from T to now
  await insert(pid, [
    // the current period (24 h) ended 2 h ago: c1 converts within the hour, c2 has not yet
    { n: 1, name: 'cc_a', did: 'c1', ms: now - 5 * H }, { n: 2, name: 'cc_b', did: 'c1', ms: now - 4 * H }, { n: 3, name: 'cc_a', did: 'c2', ms: now - 3 * H },
    // the period before it: p1 converts 1 h after its end, p2 only 10 h after (inside the 14-day window, but nobody of the current period had that long)
    { n: 4, name: 'cc_a', did: 'p1', ms: now - 27 * H }, { n: 5, name: 'cc_b', did: 'p1', ms: now - 25 * H }, { n: 6, name: 'cc_a', did: 'p2', ms: now - 27 * H }, { n: 7, name: 'cc_b', did: 'p2', ms: now - 16 * H },
  ]);
  const at = (h: number) => new Date(T.getTime() + now - h * H).toISOString();
  const steps = [{ event: 'cc_a' }, { event: 'cc_b' }];
  for (const order of ['strict', 'loose']) {
    const r = await post(pid, 'funnel', { filters: { dateFrom: at(26), dateTo: at(2) }, steps, order, compare: true });
    assert.deepEqual([counts(r), counts(r.previous)], [[2, 1], [2, 1]], order);
    // asked for on its own, the same earlier period still counts everyone who finished inside the window
    assert.deepEqual(counts(await post(pid, 'funnel', { filters: { dateFrom: at(50), dateTo: at(26) }, steps, order })), [2, 2], order);
  }
});
