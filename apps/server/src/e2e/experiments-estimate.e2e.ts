// The estimate of the creation dialog: rate of the goal and traffic over the last 30 days, on the unified id, in the flag's environment.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { minSampleSize } from '../experiments/stats.js';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let projectA: string;
let flag: string;
let onOff: string;

before(async () => {
  h = await start();
  A = await signup(h.base, 'estimate');
  B = await signup(h.base, 'estimateother');
  projectA = (await A.client.req('POST', '/api/v1/projects', { name: 'estimate' })).json.id;
  const mk = async (body: object) => (await A.client.req('POST', `/api/v1/projects/${projectA}/flags`, body)).json.id as string;
  flag = await mk({ key: 'ab', active: true, rolloutPercent: 100, variants: [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }] });
  onOff = await mk({ key: 'onoff', active: true, rolloutPercent: 50 });
});
after(() => h?.close());

const url = () => `/api/v1/projects/${projectA}/experiments/estimate`;
const estimate = async (body: object, c: Client = A.client) => c.req('POST', url(), body);
const ok = async (body: object) => { const r = await estimate(body); assert.equal(r.status, 200, r.text); return r.json; };
const goal = { kind: 'event', event: 'buy' };
/** `n` people u0.. do `name`, `daysAgo` days ago. */
const events = (name: string, n: number, daysAgo: number, env = 'prod', props: object = {}) => h.owner.query(
  `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
   SELECT $1, $2, gen_random_uuid(), now() - $3::int * interval '1 day' + interval '1 minute', $4, 'u' || g, $5, $6::jsonb FROM generate_series(0, $7::int - 1) g`,
  [projectA, A.orgId, daysAgo, name, env, JSON.stringify(props), n]);

test('a project with no event: no rate, no traffic; a rate typed by hand still gives the sample', async () => {
  const none = await ok({ flagId: flag, goal });
  assert.deepEqual([none.measured, none.people, none.days, none.perVariant, none.problem], [null, 0, 0, null, 'no_history']);
  const manual = await ok({ flagId: flag, goal, baseline: 0.1 });
  assert.deepEqual([manual.perVariant, manual.daysNeeded, manual.problem], [minSampleSize(0.1, 0.1), null, 'no_traffic']);
});

test('rate and traffic are those of the last 30 days of the flag\'s environment, per person', async () => {
  await events('$pageview', 1000, 10);
  await events('$pageview', 1000, 2); // the same people again
  await events('buy', 100, 2, 'prod', { plan: 'pro' });
  await events('buy', 500, 2, 'dev'); // another environment
  await events('$pageview', 4000, 40); // before the window
  await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) SELECT $1, $2, \'u\' || g, \'u\' || (g + 500) FROM generate_series(0, 99) g', [projectA, A.orgId]);

  const r = await ok({ flagId: flag, goal });
  assert.deepEqual([r.people, r.days, r.share, r.targeted, r.problem], [900, 10, 1, false, null]);
  assert.equal(r.measured, 100 / 900, 'u0..u99 are u500..u599: the buyers are counted under their unified id');
  assert.equal(r.perVariant, minSampleSize(100 / 900, 0.1));
  assert.equal(r.daysNeeded, Math.ceil(r.perVariant / (90 * 0.5)));
  assert.ok((await ok({ flagId: flag, goal, mde: 0.5 })).daysNeeded < r.daysNeeded);

  const filtered = await ok({ flagId: flag, goal: { ...goal, properties: [{ key: 'plan', op: 'eq', value: 'free' }] } });
  assert.deepEqual([filtered.measured, filtered.problem], [null, 'no_history']);
  const funnel = await ok({ flagId: flag, goal: { kind: 'funnel', steps: [{ event: '$pageview' }, { event: 'buy' }] } });
  assert.equal(funnel.measured, 100 / 900);
  const never = await ok({ flagId: flag, goal: { kind: 'event', event: 'never' } });
  assert.deepEqual([never.measured, never.problem], [null, 'no_history']);
});

test('bad requests, a viewer and another organization', async () => {
  assert.equal((await estimate({ flagId: onOff, goal })).status, 400, 'an on/off flag');
  assert.equal((await A.client.req('POST', `/api/v1/projects/${projectA}/experiments`, { name: 'x', flagId: flag })).status, 400, 'no goal');
  assert.equal((await estimate({ flagId: '00000000-0000-4000-8000-000000000000', goal })).status, 400);
  for (const body of [{ flagId: flag }, { flagId: flag, goal: { kind: 'event' } }, { flagId: flag, goal, baseline: 0 }, { flagId: flag, goal, baseline: 1 }, { flagId: flag, goal, mde: 0 }]) {
    assert.equal((await estimate(body)).status, 400, JSON.stringify(body));
  }
  assert.ok([403, 404].includes((await estimate({ flagId: flag, goal }, B.client)).status));
  const viewer = await signup(h.base, 'estimateviewer');
  await h.owner.query(`INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'viewer')`, [A.orgId, viewer.userId]);
  assert.equal((await viewer.client.req('POST', url(), { flagId: flag, goal }, { 'x-organization-id': A.orgId })).status, 403);
});
