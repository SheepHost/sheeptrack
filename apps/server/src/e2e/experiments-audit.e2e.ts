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

test('a stored goal that cannot be evaluated (property filter without operand) is a 400 on its results, not a 500, and does not keep the experiment running', async () => {
  const f = await flag(`badgoal-${randomUUID()}`, 'prod', TWO);
  const e = (await experiment(f)).json;
  await h.owner.query(`UPDATE experiments SET status = 'running', started_at = now() - interval '1 hour', goal = $2::jsonb WHERE id = $1`,
    [e.id, JSON.stringify({ kind: 'event', event: 'purchase', properties: [{ key: 'plan', op: 'eq' }] })]);
  const r = await A.client.req('GET', api(`/experiments/${e.id}/results`));
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /needs a string, number or boolean/);
  const stop = await A.client.req('POST', api(`/experiments/${e.id}/stop`), {});
  assert.equal(stop.status, 201, stop.text);
  assert.equal(stop.json.status, 'stopped');
  assert.equal((await A.client.req('GET', api(`/experiments/${e.id}/results`))).status, 400, 'still said when the results are read');
});

const auditRows = async (action: string, target: string) => (await h.owner.query(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = $2 AND target = $3`, [A.orgId, action, target])).rows;

test('experiment writes are audited; a new goal replaces the old one', async () => {
  const f = await flag(`aud-${randomUUID()}`, 'prod', TWO);
  const created = await A.client.req('POST', api('/experiments'), { name: 'audited', flagId: f, alpha: 0.01, goal: { kind: 'funnel', steps: [{ event: 'a' }, { event: 'b' }], windowSeconds: 600 } });
  assert.equal(created.status, 201, created.text);
  const id = created.json.id as string;
  assert.equal((await auditRows('experiment.create', id)).length, 1);
  const patched = await A.client.req('PATCH', api(`/experiments/${id}`), { goal: { kind: 'event', event: 'purchase' } });
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(patched.json.goal, { kind: 'event', event: 'purchase', alpha: 0.01 }, 'no leftover steps or window of the funnel goal');
  assert.equal((await auditRows('experiment.update', id)).length, 1);
  const renamed = await A.client.req('PATCH', api(`/experiments/${id}`), { name: 'renamed' });
  assert.deepEqual(renamed.json.goal, patched.json.goal, 'a rename leaves the goal alone');
  assert.equal((await A.client.req('DELETE', api(`/experiments/${id}`))).status, 204);
  assert.equal((await auditRows('experiment.delete', id)).length, 1);
});

test('a running experiment whose flag was deleted can be stopped, or deleted', async () => {
  const run = async () => {
    const f = await flag(`gone-${randomUUID()}`, 'prod', TWO);
    const e = (await experiment(f)).json;
    assert.equal((await A.client.req('POST', api(`/experiments/${e.id}/start`))).status, 201);
    await h.owner.query(`DELETE FROM feature_flags WHERE id = $1`, [f]);
    return e.id as string;
  };
  const a = await run();
  const results = (await A.client.req('GET', api(`/experiments/${a}/results`))).json;
  assert.deepEqual([results.status, results.analysis, results.note], ['running', null, 'Flag deleted']);
  const shipGone = await A.client.req('POST', api(`/experiments/${a}/stop`), { winner: 'test' });
  assert.equal(shipGone.status, 400, shipGone.text);
  const stop = await A.client.req('POST', api(`/experiments/${a}/stop`), {});
  assert.equal(stop.status, 201, stop.text);
  assert.equal(stop.json.status, 'stopped');
  assert.equal((await A.client.req('GET', api(`/experiments/${a}/results`))).json.frozen, true);
  const b = await run();
  assert.equal((await A.client.req('DELETE', api(`/experiments/${b}`))).status, 204);
  // with its flag still there, a running experiment is still protected
  const live = (await experiment(await flag(`live-${randomUUID()}`, 'prod', TWO))).json;
  await A.client.req('POST', api(`/experiments/${live.id}/start`));
  assert.equal((await A.client.req('DELETE', api(`/experiments/${live.id}`))).status, 409);
});

test('results flag a sample ratio mismatch against the flag weights', async () => {
  const key = `srm-${randomUUID()}`;
  const e = (await experiment(await flag(key, 'prod', TWO))).json;
  await A.client.req('POST', api(`/experiments/${e.id}/start`));
  const expose = (variant: string, n: number, tag = '') => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), now(), '$feature_flag_called', $3 || i, 'prod', $4::jsonb FROM generate_series(1, $5::int) i`,
    [pid, A.orgId, `s${tag}-${variant}-`, JSON.stringify({ flag: key, variant }), n]);
  await expose('control', 520); await expose('test', 480);
  const ok = (await A.client.req('GET', api(`/experiments/${e.id}/results`))).json.analysis.sampleRatio;
  assert.equal(ok.mismatch, false, 'a 52/48 split of 1000 is within chance');
  assert.deepEqual(ok.expected, { control: 0.5, test: 0.5 });
  await expose('control', 400, 'x'); // more distinct users, not the same ones again
  const bad = (await A.client.req('GET', api(`/experiments/${e.id}/results`))).json.analysis.sampleRatio;
  assert.equal(bad.mismatch, true);
});
