// Event explorer filters by person and by session: same answers as the unified identity (identity_links) gives, with and without a merge.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let c: Client;
let projectA: string;

const insert = (id: string, distinct: string, session: string | null, minutesAgo: number) =>
  h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props) VALUES ($1, $2, $3, now() - $4 * interval '1 minute', 'click', $5, $6, 'prod', '{}')`,
    [projectA, A.orgId, id, minutesAgo, distinct, session],
  );

before(async () => {
  h = await start();
  A = await signup(h.base, 'explorerfilters');
  projectA = (await A.client.req('POST', '/api/v1/projects', { name: 'explorer-filters' })).json.id;
  c = new Client(h.base, { authorization: `Bearer ${(await A.client.req('POST', `/api/v1/projects/${projectA}/api-keys`, { name: 'r', scopes: ['read'] })).json.secret}` });
  // anon-1 and anon-2 are merged into alice; bob is alone; carol was an anonymous id merged into dave (her own events count for dave).
  await h.owner.query(
    `INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, 'anon-1', 'alice'), ($1, $2, 'anon-2', 'alice'), ($1, $2, 'carol', 'dave')`,
    [projectA, A.orgId],
  );
  await insert(uuid7(), 'anon-1', 'ses-a', 5);
  await insert(uuid7(), 'anon-2', 'ses-a', 4);
  await insert(uuid7(), 'alice', 'ses-b', 3);
  await insert(uuid7(), 'bob', null, 2);
  await insert(uuid7(), 'carol', 'ses-c', 1);
  await insert(uuid7(), 'dave', 'ses-c', 1);
});
after(() => h?.close());

const list = async (q: string) => {
  const r = await c.req('GET', `/api/v1/projects/${projectA}/events?${q}`);
  assert.equal(r.status, 200, r.text);
  return r.json.events as { distinctId: string; personId: string; sessionId: string | null }[];
};

test('person filter: merged anonymous ids and the person own id', async () => {
  const alice = await list('distinctId=alice');
  assert.deepEqual(alice.map((e) => e.distinctId).sort(), ['alice', 'anon-1', 'anon-2']);
  assert.ok(alice.every((e) => e.personId === 'alice'));
  assert.deepEqual((await list('distinctId=bob')).map((e) => e.distinctId), ['bob']);
});

test('person filter: an id merged into someone else only matches through its person', async () => {
  assert.deepEqual((await list('distinctId=anon-1')).length, 0, 'the unified id of anon-1 events is alice');
  assert.deepEqual((await list('distinctId=carol')).length, 0);
  assert.deepEqual((await list('distinctId=dave')).map((e) => e.distinctId).sort(), ['carol', 'dave']);
  assert.deepEqual(await list('distinctId=nobody'), []);
});

test('person filter: a value with quotes or SQL characters is just an unknown person', async () => {
  assert.deepEqual(await list(`distinctId=${encodeURIComponent("x' OR '1'='1")}`), []);
});

test('session filter, alone and with the person filter', async () => {
  assert.equal((await list('sessionId=ses-a')).length, 2);
  assert.equal((await list('sessionId=ses-c')).length, 2);
  assert.deepEqual(await list('sessionId=ses-none'), []);
  assert.deepEqual((await list('sessionId=ses-a&distinctId=alice')).map((e) => e.distinctId).sort(), ['anon-1', 'anon-2']);
  assert.deepEqual(await list('sessionId=ses-c&distinctId=alice'), []);
});
