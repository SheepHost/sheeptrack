// Experiment lifecycle rules and environment isolation of exposures, against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let pid: string;
const api = (p: string) => `/api/v1/projects/${pid}${p}`;
const TWO = [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }];

before(async () => {
  h = await start();
  A = await signup(h.base, 'xp-audit');
  pid = (await A.client.req('POST', '/api/v1/projects', { name: `xp-${randomUUID()}`, timezone: 'UTC' })).json.id;
});
after(() => h?.close());

const flag = async (key: string, env: string, variants: unknown) => (await h.owner.query(
  `INSERT INTO feature_flags (project_id, organization_id, key, environment, active, variants, filters) VALUES ($1, $2, $3, $4, true, $5::jsonb, '[]') RETURNING id`,
  [pid, A.orgId, key, env, variants === null ? null : JSON.stringify(variants)])).rows[0].id as string;
const experiment = (flagId: string) => A.client.req('POST', api('/experiments'), { name: 'e', flagId, goal: { kind: 'event', event: 'purchase' } });

test('an experiment needs a flag with at least two variants of this project', async () => {
  const one = await flag(`one-${randomUUID()}`, 'prod', [{ key: 'only', weight: 100 }]);
  const none = await flag(`none-${randomUUID()}`, 'prod', null);
  const empty = await flag(`empty-${randomUUID()}`, 'prod', []);
  for (const id of [one, none, empty]) {
    const r = await experiment(id);
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /multivariate/);
  }
  assert.equal((await experiment(randomUUID())).status, 400, 'unknown flag');
  // A flag of another project of the same organization is unknown here too.
  const other = (await A.client.req('POST', '/api/v1/projects', { name: `xp-other-${randomUUID()}` })).json.id as string;
  const foreign = (await h.owner.query(`INSERT INTO feature_flags (project_id, organization_id, key, environment, active, variants, filters) VALUES ($1, $2, 'f', 'prod', true, $3::jsonb, '[]') RETURNING id`, [other, A.orgId, JSON.stringify(TWO)])).rows[0].id;
  assert.equal((await experiment(foreign)).status, 400);
  assert.equal((await experiment(await flag(`two-${randomUUID()}`, 'prod', TWO))).status, 201);
});

test('start: a draft starts once (second call 409, startedAt untouched, two concurrent calls start it once); the flag is checked again', async () => {
  const f = await flag(`start-${randomUUID()}`, 'prod', TWO);
  const e = (await experiment(f)).json;
  assert.equal(e.status, 'draft');
  const first = await A.client.req('POST', api(`/experiments/${e.id}/start`));
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json.status, 'running');
  assert.ok(first.json.startedAt);
  const again = await A.client.req('POST', api(`/experiments/${e.id}/start`));
  assert.equal(again.status, 409);
  assert.match(again.text, /Already started/);
  assert.equal(new Date((await A.client.req('GET', api(`/experiments/${e.id}`))).json.startedAt).getTime(), new Date(first.json.startedAt).getTime(), 'startedAt is not rewritten');

  const race = (await experiment(await flag(`race-${randomUUID()}`, 'prod', TWO))).json;
  const [x, y] = await Promise.all([A.client.req('POST', api(`/experiments/${race.id}/start`)), A.client.req('POST', api(`/experiments/${race.id}/start`))]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409]);

  // The flag lost a variant since the draft was saved: starting is refused, the draft stays a draft.
  const shrink = await flag(`shrink-${randomUUID()}`, 'prod', TWO);
  const d = (await experiment(shrink)).json;
  await h.owner.query(`UPDATE feature_flags SET variants = $2::jsonb WHERE id = $1`, [shrink, JSON.stringify([{ key: 'control', weight: 100 }])]);
  const refused = await A.client.req('POST', api(`/experiments/${d.id}/start`));
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.text, /multivariate/);
  assert.equal((await A.client.req('GET', api(`/experiments/${d.id}`))).json.status, 'draft');
  // The flag was deleted: the experiment keeps existing, but cannot start.
  const gone = await flag(`gone-${randomUUID()}`, 'prod', TWO);
  const g = (await experiment(gone)).json;
  await h.owner.query(`DELETE FROM feature_flags WHERE id = $1`, [gone]);
  const noFlag = await A.client.req('POST', api(`/experiments/${g.id}/start`));
  assert.equal(noFlag.status, 400, noFlag.text);
  assert.match(noFlag.text, /flag was deleted/);
  // Unknown experiment, and results of a draft.
  assert.equal((await A.client.req('POST', api(`/experiments/${randomUUID()}/start`))).status, 404);
  const draftResults = (await A.client.req('GET', api(`/experiments/${(await experiment(await flag(`dr-${randomUUID()}`, 'prod', TWO))).json.id}/results`))).json;
  assert.deepEqual([draftResults.status, draftResults.analysis, draftResults.note], ['draft', null, 'Not started']);
});

test('exposures are read in the environment of the experiment flag: dev exposures never reach the results of a prod flag', async () => {
  const key = `env-${randomUUID()}`;
  const prod = await flag(key, 'prod', TWO);
  await flag(key, 'dev', TWO); // same key in dev
  const e = (await experiment(prod)).json;
  assert.equal((await A.client.req('POST', api(`/experiments/${e.id}/start`))).status, 201);
  const expose = (env: string, variant: string, n: number, did: string) => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), now(), '$feature_flag_called', $3 || i, $4, $5::jsonb FROM generate_series(1, $6::int) i`,
    [pid, A.orgId, did, env, JSON.stringify({ flag: key, variant }), n]);
  await expose('prod', 'control', 4, 'p-c'); await expose('prod', 'test', 6, 'p-t');
  await expose('dev', 'control', 50, 'd-c'); await expose('dev', 'test', 70, 'd-t');
  const r = (await A.client.req('GET', api(`/experiments/${e.id}/results`))).json;
  assert.equal(r.status, 'running');
  assert.deepEqual(r.analysis.variants.map((v: { variant: string; exposed: number }) => [v.variant, v.exposed]), [['control', 4], ['test', 6]]);
  // And the other way round: an experiment on the dev flag only counts dev.
  const devFlag = (await h.owner.query(`SELECT id FROM feature_flags WHERE project_id = $1 AND key = $2 AND environment = 'dev'`, [pid, key])).rows[0].id;
  const d = (await experiment(devFlag)).json;
  await h.owner.query(`UPDATE experiments SET status = 'running', started_at = now() - interval '1 hour' WHERE id = $1`, [d.id]);
  const rd = (await A.client.req('GET', api(`/experiments/${d.id}/results`))).json;
  assert.deepEqual(rd.analysis.variants.map((v: { variant: string; exposed: number }) => [v.variant, v.exposed]), [['control', 50], ['test', 70]]);
});

test('a stored goal that cannot be evaluated (property filter without operand) is a 400 on results and stop, not a 500', async () => {
  const f = await flag(`badgoal-${randomUUID()}`, 'prod', TWO);
  const e = (await experiment(f)).json;
  await h.owner.query(`UPDATE experiments SET status = 'running', started_at = now() - interval '1 hour', goal = $2::jsonb WHERE id = $1`,
    [e.id, JSON.stringify({ kind: 'event', event: 'purchase', properties: [{ key: 'plan', op: 'eq' }] })]);
  const r = await A.client.req('GET', api(`/experiments/${e.id}/results`));
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /needs a string, number or boolean/);
  const stop = await A.client.req('POST', api(`/experiments/${e.id}/stop`), {});
  assert.equal(stop.status, 400, stop.text);
  assert.equal((await A.client.req('GET', api(`/experiments/${e.id}`))).json.status, 'running', 'not stopped by a failed analysis');
});
