// Queries that join several per-user sets must stay linear in the number of users. The planner cannot estimate how many users a CTE
// returns; when it guessed one, it computed the conversions again for each exposed user: 2,300 users reached the 30 s limit (503).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let pid: string;
const USERS = 10_000;
const HOUR = 3600_000;
const NOW = Date.now();
const FROM = new Date(NOW - 48 * HOUR);
const filters = { dateFrom: FROM.toISOString(), dateTo: new Date(NOW).toISOString() };
const api = (p: string) => `/api/v1/projects/${pid}${p}`;
/** A query over 10,000 users takes well under a second; the bound only has to be far from both that and the 30 s limit. */
const MAX_MS = 10_000;

async function timed(method: string, path: string, body?: unknown) {
  const t0 = performance.now();
  const r = await A.client.req(method, api(path), body);
  const ms = performance.now() - t0;
  assert.ok(r.status < 300, `${path}: ${r.status} ${r.text}`);
  assert.ok(ms < MAX_MS, `${path} took ${Math.round(ms)} ms`);
  return r.json;
}

/** Users u1, u2...: all see the flag, then every 2nd signs up, every 4th adds to the cart and every 8th buys (the variants alternate by block of 100). */
before(async () => {
  h = await start();
  A = await signup(h.base, 'scale');
  pid = (await A.client.req('POST', '/api/v1/projects', { name: `scale-${randomUUID()}`, timezone: 'UTC' })).json.id;
  const insert = (name: string, every: number, minutes: number, props = `'{}'::jsonb`) => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), $3::timestamptz + i * interval '1 second' + $4::int * interval '1 minute', $5, 'u' || i, 's' || i, 'prod', ${props}
     FROM generate_series(1, $6::int) i WHERE i % $7::int = 0`, [pid, A.orgId, new Date(NOW - 40 * HOUR), minutes, name, USERS, every]);
  await insert('$feature_flag_called', 1, 0, `jsonb_build_object('flag', 'checkout', 'variant', CASE WHEN (i / 100) % 2 = 0 THEN 'control' ELSE 'test' END)`);
  await insert('signup', 2, 10);
  await insert('cart', 4, 20);
  await insert('purchase', 8, 30);
});
after(() => h?.close());

async function experiment(goal: object) {
  const flagId = (await h.owner.query(
    `INSERT INTO feature_flags (project_id, organization_id, key, environment, active, variants, filters) VALUES ($1, $2, 'checkout', 'prod', true, $3::jsonb, '[]')
     ON CONFLICT (project_id, key, environment) DO UPDATE SET active = true RETURNING id`,
    [pid, A.orgId, JSON.stringify([{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }])])).rows[0].id;
  const e = (await A.client.req('POST', api('/experiments'), { name: 'e', flagId, goal })).json;
  await A.client.req('POST', api(`/experiments/${e.id}/start`));
  await h.owner.query('UPDATE experiments SET started_at = $2 WHERE id = $1', [e.id, FROM]);
  return e.id as string;
}
const totals = (r: any) => [r.analysis.variants.reduce((a: number, v: any) => a + v.exposed, 0), r.analysis.variants.reduce((a: number, v: any) => a + v.converted, 0)];

test('experiment results over 10,000 exposed users, for an event and a funnel goal; the experiment can be stopped', async () => {
  for (const goal of [{ kind: 'event', event: 'purchase' }, { kind: 'event', event: 'purchase', windowSeconds: 7200 }, { kind: 'funnel', steps: [{ event: 'signup' }, { event: 'purchase' }] }]) {
    const id = await experiment(goal);
    assert.deepEqual(totals(await timed('GET', `/experiments/${id}/results`)), [USERS, USERS / 8], JSON.stringify(goal));
    assert.equal((await timed('POST', `/experiments/${id}/stop`, {})).status, 'stopped');
  }
});

test('funnels over 10,000 users: strict, with optional steps, loose, with a breakdown, and the list of dropped users', async () => {
  const [flag, signupStep, cart, purchase] = ['$feature_flag_called', 'signup', 'cart', 'purchase'].map((event) => ({ event }));
  const all = [flag, signupStep, cart, purchase];
  const optional = [flag, { ...signupStep, optional: true }, { ...cart, optional: true }, purchase];
  for (const [steps, reached] of [[all, [USERS, USERS / 2, USERS / 4, USERS / 8]], [optional, [USERS, USERS, USERS, USERS / 8]]] as const) {
    for (const order of ['strict', 'loose']) {
      const r = await timed('POST', '/analytics/funnel', { filters, steps, order });
      assert.deepEqual(r.groups[0].steps.map((s: any) => s.reached), reached, order);
    }
  }
  for (const order of ['strict', 'loose']) {
    const by = await timed('POST', '/analytics/funnel', { filters, steps: all, order, breakdown: { property: 'variant' } });
    assert.equal(by.groups.reduce((a: number, g: any) => a + g.steps[3].reached, 0), USERS / 8);
    assert.equal((await timed('POST', '/analytics/funnel/dropped', { filters, steps: all, order, step: 2 })).total, USERS / 2);
  }
});

test('retention, correlation and cohort rules over 10,000 users', async () => {
  const ret = await timed('POST', '/analytics/retention', { filters, startEvent: '$feature_flag_called', returnEvent: 'purchase', period: 'day', periods: 4 });
  assert.equal(ret.cohorts.reduce((a: number, c: any) => a + c.size, 0), USERS);
  const corr = await timed('POST', '/analytics/correlation', { filters, steps: ['$feature_flag_called', 'signup', 'cart', 'purchase'].map((event) => ({ event })) });
  assert.deepEqual([corr.successUsers, corr.failureUsers], [USERS / 8, USERS - USERS / 8]);
  const rule = (event: string) => ({ type: 'event', event, op: 'gte', count: 1, days: 7 });
  for (const [match, n] of [['all', USERS / 8], ['any', USERS / 2]] as const) {
    const c = await timed('POST', '/cohorts', { name: `c-${match}`, kind: 'dynamic', definition: { match, rules: [rule('signup'), rule('cart'), rule('purchase')] } });
    assert.equal((await timed('GET', '/cohorts')).find((x: any) => x.id === c.id).memberCount, n);
  }
});
