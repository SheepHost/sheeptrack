// Session list filtered by cohort, against a hand-written set of sessions: anonymous ids, small and large cohorts, foreign ids, rights.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, uuid7, type Harness } from './harness.js'; // first: it sets the environment the config reads
import { COHORT_IDS_INLINE } from '../replay/replay.service.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>, B: Awaited<ReturnType<typeof signup>>, V: Awaited<ReturnType<typeof signup>>;
let pid: string, other: string;
const id = { alice: '', team: '', empty: '', old: '', foreign: '', edge: '', big: '' };
const api = (p: string, project = pid) => `/api/v1/projects/${project}${p}`;

/** [session, id it was recorded with, minutes ago] */
const SESSIONS: [string, string, number][] = [['s-anon', 'anon-a', 1], ['s-alice', 'alice', 2], ['s-bob', 'bob', 3], ['s-ghost', 'anon-x', 4], ['s-carol', 'carol', 5], ['s-dave', 'dave-old', 6]];
const ALL = SESSIONS.map((s) => s[0]);

async function cohort(name: string, distinctIds: string[], project = pid): Promise<string> {
  const r = await A.client.req('POST', api('/cohorts', project), { name, kind: 'static', distinctIds });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
async function list(q: string, c: Client = A.client): Promise<string[]> {
  const r = await c.req('GET', api(`/sessions?${q}`));
  assert.equal(r.status, 200, r.text);
  return r.json.items.map((s: { id: string }) => s.id);
}

before(async () => {
  h = await start();
  [A, B, V] = [await signup(h.base, 'sc'), await signup(h.base, 'sc-other'), await signup(h.base, 'sc-viewer')];
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  pid = (await A.client.req('POST', '/api/v1/projects', { name: `sc-${randomUUID()}` })).json.id;
  other = (await A.client.req('POST', '/api/v1/projects', { name: `sc2-${randomUUID()}` })).json.id;
  for (const [sid, who, ago] of SESSIONS) {
    await h.owner.query(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, duration_ms) VALUES ($1, $2, $3, $4, now() - $5::int * interval '1 minute', now(), 1000)`, [pid, A.orgId, sid, who, ago]);
    await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id, session_id, props) VALUES ($1, $2, $3, '$pageview', now() - $4::int * interval '1 minute', $5, $6, '{}')`, [uuid7(), pid, A.orgId, ago, who, sid]);
  }
  for (const [anon, who] of [['anon-a', 'alice'], ['dave-old', 'dave']]) await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, $3, $4)', [pid, A.orgId, anon, who]);
  id.alice = await cohort('alice', ['alice']);
  id.team = await cohort('team', ['bob', 'carol']);
  id.empty = await cohort('empty', []);
  id.old = await cohort('an id that became another person', ['dave-old']);
  id.foreign = await cohort('other project', ['alice', 'bob'], other);
  // Alice counts for two ids (her own and her anonymous one): exactly the inline limit, then one more.
  id.edge = await cohort('at the limit', ['alice', ...Array.from({ length: COHORT_IDS_INLINE - 2 }, (_, i) => `nobody-${i}`)]);
  id.big = await cohort('over the limit', ['alice', ...Array.from({ length: COHORT_IDS_INLINE - 1 }, (_, i) => `nobody-${i}`)]);
});
after(() => h?.close());

test('in a cohort: every id its members were seen under, latest first', async () => {
  assert.deepEqual(await list(''), ALL);
  assert.deepEqual(await list(`cohortIds=${id.alice}`), ['s-anon', 's-alice']);
  assert.deepEqual(await list(`cohortIds=${id.team}`), ['s-bob', 's-carol']);
  assert.deepEqual(await list(`cohortIds=${id.alice},${id.team}`), ['s-anon', 's-alice', 's-bob', 's-carol'], 'in one or the other');
  assert.deepEqual(await list(`cohortIds=${id.empty}`), []);
  assert.deepEqual(await list(`cohortIds=${id.old}`), [], 'an anonymous id since linked to a person is no longer someone');
});

test('not in a cohort, and both at once', async () => {
  assert.deepEqual(await list(`excludeCohortIds=${id.alice}`), ['s-bob', 's-ghost', 's-carol', 's-dave']);
  assert.deepEqual(await list(`excludeCohortIds=${id.empty}`), ALL);
  assert.deepEqual(await list(`cohortIds=${id.alice},${id.team}&excludeCohortIds=${id.team}`), ['s-anon', 's-alice']);
  assert.deepEqual(await list(`cohortIds=${id.alice}&excludeCohortIds=${id.alice}`), []);
});

test('a cohort at the inline limit and one above it give the same sessions', async () => {
  for (const c of [id.edge, id.big]) {
    assert.deepEqual(await list(`cohortIds=${c}`), ['s-anon', 's-alice']);
    assert.deepEqual(await list(`excludeCohortIds=${c}`), ['s-bob', 's-ghost', 's-carol', 's-dave']);
  }
  assert.deepEqual(await list(`cohortIds=${id.big}&excludeCohortIds=${id.team}`), ['s-anon', 's-alice']);
});

test('the list and the analyses agree on who is in the cohort', async () => {
  const visitors = async (filters: object) => (await A.client.req('POST', api('/analytics/trends'), { interval: 'day', filters: { lastDays: 2, ...filters }, series: [{ id: 'A', event: '$pageview', math: 'total' }] })).json.series[0].total;
  for (const c of [id.alice, id.team, id.old, id.big]) {
    assert.equal(await visitors({ cohortIds: [c] }), (await list(`cohortIds=${c}`)).length);
    assert.equal(await visitors({ excludeCohortIds: [c] }), (await list(`excludeCohortIds=${c}`)).length);
  }
  const events = async (q: string) => (await A.client.req('GET', api(`/events?${q}`))).json.events.map((e: { sessionId: string }) => e.sessionId);
  assert.deepEqual(await events(`cohortIds=${id.alice}`), ['s-anon', 's-alice']);
  assert.deepEqual(await events(`excludeCohortIds=${id.alice}`), ['s-bob', 's-ghost', 's-carol', 's-dave']);
  assert.equal((await A.client.req('GET', api('/events?excludeCohortIds=nope'))).status, 400);
});

test('combines with the other filters and pages on', async () => {
  assert.deepEqual(await list(`cohortIds=${id.team}&distinctId=carol`), ['s-carol']);
  const q = `cohortIds=${id.alice},${id.team}&limit=3`, one = await A.client.req('GET', api(`/sessions?${q}`));
  assert.equal(one.json.items.length, 3);
  assert.deepEqual(await list(`${q}&cursor=${encodeURIComponent(one.json.nextCursor)}`), ['s-carol']);
});

test('a cohort of another project matches nobody; unknown, malformed and too many ids', async () => {
  assert.deepEqual(await list(`cohortIds=${id.foreign}`), []);
  assert.deepEqual(await list(`excludeCohortIds=${id.foreign}`), ALL);
  assert.deepEqual(await list(`cohortIds=${randomUUID()}`), []);
  const many = (n: number) => Array.from({ length: n }, () => randomUUID()).join(',');
  assert.deepEqual(await list(`cohortIds=${many(20)}`), []);
  for (const bad of ['x', `${id.alice},`, `${id.alice};drop`, many(21)]) for (const k of ['cohortIds', 'excludeCohortIds']) assert.equal((await A.client.req('GET', api(`/sessions?${k}=${bad}`))).status, 400, `${k}=${bad}`);
});

test('rights: a viewer may filter, another organization sees nothing, a share link ignores the cohorts', async () => {
  assert.deepEqual(await list(`cohortIds=${id.alice}`, V.client), ['s-anon', 's-alice']);
  assert.equal((await B.client.req('GET', api(`/sessions?cohortIds=${id.alice}`))).status, 404);
  const link = await A.client.req('POST', api('/share-links'), { targetKind: 'project' });
  assert.equal(link.status, 201, link.text);
  const token = link.json.token ?? String(link.json.url).split('/').pop();
  const shared = await new Client(h.base).req('GET', `/api/v1/share/${token}/sessions?cohortIds=${id.alice}`);
  assert.equal(shared.status, 200, shared.text);
  assert.equal(shared.json.items.length, ALL.length, 'who is in a cohort is not for link holders');
});
