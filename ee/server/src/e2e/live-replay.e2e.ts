// Live session view (module live_replay): what a visit received since the last call, the end of the visit, the project switch, access.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, dropConsent, grantModules, signup, start, uuid7, type Harness } from '@sheeptrack/server/e2e/harness.js';
import { MAX_EVENTS } from '../live-replay/live-replay.service.js';

type Org = Awaited<ReturnType<typeof signup>>;
interface Updates { enabled: boolean; live: boolean; asOf: string; silentMs: number | null; overflow: boolean; session: { id: string; distinctId: string | null; entryUrl: string | null; live: boolean }; chunks: { seq: number; hasFullSnapshot: boolean }[]; events: { id: string; name: string; distinctId: string | null; props: Record<string, unknown> }[] }
let h: Harness;
let A: Org, B: Org, C: Org; // C: without the module
let p: { id: string; publicKey: string };
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const url = (sid: string, since?: string, pid = p.id) => `/api/v1/projects/${pid}/sessions/${sid}/live${since === undefined ? '' : `?since=${encodeURIComponent(since)}`}`;
const newProject = async (o: Org) => {
  const r = (await o.client.req('POST', '/api/v1/projects', { name: `live-${randomUUID()}`, timezone: 'UTC' })).json as typeof p;
  await dropConsent(h, r.id);
  return r;
};
const ev = (sid: string, event: string, props: object = {}) => ({ id: uuid7(), event, ts: new Date().toISOString(), distinct_id: 'jane@example.com', session_id: sid, props });
const send = async (batch: object[], project = p) => assert.equal((await new Client(h.base).req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: '', batch })).status, 202);
async function upload(sid: string, seq: number, project = p) {
  const body = { distinct_id: 'jane@example.com', consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }, ...(seq === 0 ? [{ type: 2 }] : [])] };
  const r = await new Client(h.base).req('POST', `/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=${seq}`, gzipSync(Buffer.from(JSON.stringify(body))), { 'content-type': 'text/plain' });
  assert.equal(r.status, 202, r.text);
}
async function get(sid: string, since?: string, c: Client = A.client): Promise<Updates> {
  const r = await c.req('GET', url(sid, since));
  assert.equal(r.status, 200, r.text);
  return r.json as Updates;
}
/** Moves everything a session received back in time. */
async function age(sid: string, seconds: number) {
  await q(`UPDATE replay_chunks SET created_at = created_at - $3::int * interval '1 second' WHERE project_id=$1 AND session_id=$2`, [p.id, sid, seconds]);
  await q(`UPDATE events SET received_at = received_at - $3::int * interval '1 second' WHERE project_id=$1 AND session_id=$2`, [p.id, sid, seconds]);
}

before(async () => {
  h = await start();
  A = await signup(h.base, 'live-a'); B = await signup(h.base, 'live-b'); C = await signup(h.base, 'live-c');
  await grantModules(h, (orgId) => orgId !== C.orgId);
  p = await newProject(A);
});
after(() => h?.close());

test('follows a visit: the first call returns what just arrived, the next ones only what is recent, with an overlap', async () => {
  const sid = uuid7();
  await send([ev(sid, '$pageview', { url: 'https://shop.test/' })]);
  await upload(sid, 0);
  const one = await get(sid);
  assert.equal(one.live, true); assert.equal(one.enabled, true); assert.equal(one.overflow, false); assert.equal(one.session.live, true);
  assert.deepEqual(one.chunks.map((c) => [c.seq, c.hasFullSnapshot]), [[0, true]]);
  assert.deepEqual(one.events.map((e) => e.name), ['$pageview']);
  assert.ok(one.silentMs! >= 0 && one.silentMs! < 30_000);

  await age(sid, 60);
  const click = ev(sid, '$autocapture', { selector: 'button' });
  await send([click]);
  await upload(sid, 1);
  const two = await get(sid, one.asOf);
  assert.deepEqual(two.chunks.map((c) => c.seq), [1]);
  assert.deepEqual(two.events.map((e) => e.id), [click.id]);
  // The same chunk again on the next call: the answers overlap, so that a row committed late is never missed.
  assert.deepEqual((await get(sid, two.asOf)).chunks.map((c) => c.seq), [1]);
  // A chunk whose seq is lower than the last one (its upload was retried) comes through as well.
  const late = uuid7();
  await upload(late, 0); await upload(late, 2);
  await age(late, 60);
  const before = await get(late, new Date().toISOString());
  assert.deepEqual(before.chunks, []);
  await upload(late, 1);
  assert.deepEqual((await get(late, before.asOf)).chunks.map((c) => c.seq), [1]);
});

test('silence: still live with the time since the last chunk, over after two minutes, live again when the visitor comes back', async () => {
  const sid = uuid7();
  await upload(sid, 0);
  await age(sid, 60);
  const idle = await get(sid);
  assert.equal(idle.live, true);
  assert.ok(idle.silentMs! >= 60_000 && idle.silentMs! < 90_000);
  await age(sid, 61);
  const over = await get(sid, idle.asOf);
  assert.equal(over.live, false);
  await upload(sid, 1);
  const back = await get(sid, over.asOf);
  assert.equal(back.live, true);
  assert.deepEqual(back.chunks.map((c) => c.seq), [1]);
});

test('a session without any chunk is not live and has no silence to report; an unknown one is 404; a bad since is 400', async () => {
  const sid = uuid7();
  await send([ev(sid, '$pageview')]);
  const u = await get(sid);
  assert.equal(u.live, false); assert.equal(u.silentMs, null); assert.equal(u.events.length, 1);
  assert.equal((await A.client.req('GET', url(uuid7()))).status, 404);
  for (const since of ['yesterday', '1', '', '2026-02-31T00:00:00Z']) assert.equal((await A.client.req('GET', url(sid, since))).status, 400, since);
  assert.deepEqual((await get(sid, '2999-01-01T00:00:00.000Z')).events, [], 'a date in the future matches nothing');
});

test('too many events since the last call: overflow and no events, exactly at the limit they all come', async () => {
  const sid = uuid7();
  const fill = (n: number) => q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id) SELECT $1, $2, gen_random_uuid(), now(), 'x', 'a', $3 FROM generate_series(1, $4::int)`, [p.id, A.orgId, sid, n]);
  await upload(sid, 0);
  await fill(MAX_EVENTS);
  const full = await get(sid);
  assert.equal(full.overflow, false); assert.equal(full.events.length, MAX_EVENTS);
  await fill(1);
  const over = await get(sid);
  assert.equal(over.overflow, true); assert.deepEqual(over.events, []); assert.equal(over.chunks.length, 1);
});

test('the switch of the project settings ends the live view at once and hands nothing out', async () => {
  const mine = await newProject(A);
  const sid = uuid7();
  await upload(sid, 0, mine);
  assert.equal((await A.client.req('GET', url(sid, undefined, mine.id))).json.live, true);
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${mine.id}`, { settings: { replay: { live: false } } })).status, 200);
  const off = (await A.client.req('GET', url(sid, undefined, mine.id))).json as Updates;
  assert.equal(off.enabled, false); assert.equal(off.live, false); assert.deepEqual([off.chunks, off.events], [[], []]);
});

test('access: 402 without the module, nothing across organizations, 401 signed out; a role without replays is refused, one without personal data sees no identifier', async () => {
  const sid = uuid7();
  await send([ev(sid, '$pageview', { url: 'https://shop.test/u?email=jane@example.com', title: 'Jane' })]);
  await upload(sid, 0);
  assert.ok([403, 404].includes((await B.client.req('GET', url(sid))).status));
  assert.equal((await new Client(h.base).req('GET', url(sid))).status, 401);
  const theirs = await newProject(C);
  await upload(sid, 0, theirs);
  const locked = await C.client.req('GET', url(sid, undefined, theirs.id));
  assert.equal(locked.status, 402, locked.text);
  assert.deepEqual([locked.json.error, locked.json.module], ['module_required', 'live_replay']);
  assert.equal((await C.client.req('GET', `/api/v1/projects/${theirs.id}/sessions/${sid}`)).json.session.live, true, 'the badge stays visible without the module');

  const member = async (without: string) => {
    const role = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/custom-roles`, { name: `no ${without} ${randomUUID().slice(0, 6)}`, baseRole: 'member', removed: [without] });
    assert.equal(role.status, 201, role.text);
    const u = await signup(h.base, 'live-m');
    await q('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [u.userId, A.orgId, 'member']);
    assert.equal((await u.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status, 200);
    const put = await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/members/${u.userId}/custom-role`, { customRoleId: role.json.id });
    assert.equal(put.status, 200, put.text);
    return u.client;
  };
  assert.equal((await (await member('view_replays')).req('GET', url(sid))).status, 403);
  const blind = await get(sid, undefined, await member('view_personal_data'));
  assert.equal(blind.session.distinctId, null); assert.equal(blind.session.entryUrl, 'https://shop.test/u');
  assert.equal(blind.events[0].distinctId, null); assert.deepEqual(blind.events[0].props, { url: 'https://shop.test/u' });
});
