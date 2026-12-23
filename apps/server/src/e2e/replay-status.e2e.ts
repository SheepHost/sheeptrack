// Why a session has no replay (or an incomplete one): `replay` on the session detail, from what the SDK reported ($replay), the chunks
// the server refused, the retention purge and the reconciliation; the likely causes for old sessions; the share link gets it too.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';
import type { UsageService } from '../core/usage.service.js';
import type { RetentionService } from '../retention/retention.service.js';
import type { ReconcileService } from '../gdpr/reconcile.service.js';
import type { S3Service } from '../core/s3.service.js';

let h: Harness;
let usage: UsageService;
let retention: RetentionService;
let reconcile: ReconcileService;
let s3: S3Service;
const ORIGIN = 'https://shop.example.com';
const DAY = 86_400_000;

before(async () => {
  h = await start();
  const get = async <T>(path: string, name: string): Promise<T> => h.app.get((await import(path))[name], { strict: false });
  usage = await get('../core/usage.service.js', 'UsageService');
  retention = await get('../retention/retention.service.js', 'RetentionService');
  reconcile = await get('../gdpr/reconcile.service.js', 'ReconcileService');
  s3 = await get('../core/s3.service.js', 'S3Service');
});
after(() => h?.close());

const sdk = () => new Client(h.base, { origin: ORIGIN });
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const iso = (ms: number) => new Date(ms).toISOString();
type T = Awaited<ReturnType<typeof tenant>>;

/** A fresh organization (plan with these limits) and a project created with `patch` (the project context is cached 30 s: set everything here). */
async function tenant(limits: object = {}, patch: object = {}) {
  const o = await signup(h.base, 'rstatus');
  if (Object.keys(limits).length) {
    const plan = (await q(`INSERT INTO plans (name, limits) VALUES ($1, $2::jsonb) RETURNING id`, [`plan-${randomUUID()}`, JSON.stringify(limits)])).rows[0].id;
    await q(`UPDATE organizations SET plan_id = $1 WHERE id = $2`, [plan, o.orgId]);
  }
  const p = (await o.client.req('POST', '/api/v1/projects', { name: `rs-${randomUUID()}`, allowedOrigins: [ORIGIN], timezone: 'UTC', ...patch })).json as { id: string; publicKey: string };
  await dropConsent(h, p.id);
  return { ...o, p };
}
const send = (t: T, batch: object[]) => sdk().req('POST', '/i/v1/events', { api_key: t.p.publicKey, sent_at: new Date().toISOString(), batch });
const pv = (sid: string, at: number, props: object = {}) => ({ id: uuid7(), event: '$pageview', ts: iso(at), distinct_id: 'anon_1', session_id: sid, props: { url: 'https://shop.example.com/', ...props } });
const chunk = (first: number, last: number, replay = true, pad = '') =>
  gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent: { categories: { replay } }, first_ts: first, last_ts: last, events: [{ type: 4 }, { type: 2 }], pad })));
const upload = (t: T, sid: string, seq: number, body: Buffer) => sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${t.p.publicKey}&seq=${seq}`, body, { 'content-type': 'text/plain' });
async function replayOf(t: T, sid: string) {
  const r = await t.client.req('GET', `/api/v1/projects/${t.p.id}/sessions/${sid}`);
  assert.equal(r.status, 200, r.text);
  return r.json.replay as { status: string; reason: string | null; possible: string[] };
}

test('SDK state: the newest $replay wins, a late retry of an older batch does not bring it back, unknown values are ignored', async () => {
  const t = await tenant();
  const sid = uuid7();
  const t0 = Date.now() - 60_000;
  assert.equal((await send(t, [pv(sid, t0, { $replay: 'not_sampled' })])).status, 202);
  assert.deepEqual(await replayOf(t, sid), { status: 'not_recorded', reason: 'not_sampled', possible: [] });
  assert.equal((await send(t, [pv(sid, t0 + 20_000, { $replay: 'paused' })])).status, 202);
  assert.equal((await send(t, [pv(sid, t0 + 10_000, { $replay: 'script_blocked' })])).status, 202); // older event, arriving late
  assert.deepEqual(await replayOf(t, sid), { status: 'not_recorded', reason: 'paused', possible: [] });
  assert.equal((await send(t, [pv(sid, t0 + 30_000, { $replay: 'bogus' })])).status, 202);
  assert.equal((await q('SELECT replay_state FROM sessions WHERE project_id=$1 AND id=$2', [t.p.id, sid])).rows[0].replay_state, 'paused', 'a value outside the protocol is not stored');
  // In one batch, the newest event's value is the one kept, whatever the order in the batch.
  const sid2 = uuid7();
  await send(t, [pv(sid2, t0 + 5000, { $replay: 'no_banner' }), pv(sid2, t0, { $replay: 'on' })]);
  assert.deepEqual(await replayOf(t, sid2), { status: 'not_recorded', reason: 'no_banner', possible: [] });
  const sid3 = uuid7();
  await send(t, [pv(sid3, t0, { $replay: 'out_of_region' })]); // the banner is not shown where the visitor is
  assert.deepEqual(await replayOf(t, sid3), { status: 'not_recorded', reason: 'out_of_region', possible: [] });
});

test("an old session (nothing recorded) is unknown, with the causes the project's current settings make likely", async () => {
  const plain = await tenant();
  const sid = uuid7();
  await send(plain, [pv(sid, Date.now() - 1000)]);
  assert.deepEqual(await replayOf(plain, sid), { status: 'unknown', reason: null, possible: ['no_banner', 'script_blocked'] });
  // 'on' without any chunk is not a reason either
  const on = uuid7();
  await send(plain, [pv(on, Date.now() - 1000, { $replay: 'on' })]);
  assert.equal((await replayOf(plain, on)).status, 'unknown');

  const tuned = await tenant({}, { replaySampleRate: 0.25, settings: { replay: { enabled: false, triggers: { events: ['buy'] } } } });
  const sid2 = uuid7();
  await send(tuned, [pv(sid2, Date.now() - 1000)]);
  assert.deepEqual((await replayOf(tuned, sid2)).possible, ['disabled', 'no_banner', 'trigger_not_met', 'not_sampled', 'script_blocked']);
});

test('quota: a refusal mid-session gives partial (quota), a session refused from its first chunk gives not_recorded (quota), and "possible" sees the full month', async () => {
  const t = await tenant({ replay_bytes_per_month: 100_000 });
  const sid = uuid7();
  const t0 = Date.now() - 120_000;
  await send(t, [pv(sid, t0), pv(sid, t0 + 100_000)]);
  assert.equal((await upload(t, sid, 0, chunk(t0, t0 + 20_000))).status, 202);
  assert.deepEqual(await replayOf(t, sid), { status: 'partial', reason: null, possible: [] }, 'the end of the visit is not covered yet');
  usage.add(t.orgId, 'replay_bytes', 100_000);
  const refused = await upload(t, sid, 1, chunk(t0 + 20_000, t0 + 100_000));
  assert.equal(refused.status, 429, refused.text);
  assert.deepEqual(await replayOf(t, sid), { status: 'partial', reason: 'quota', possible: [] });

  const fresh = uuid7();
  await send(t, [pv(fresh, Date.now() - 1000)]);
  assert.equal((await upload(t, fresh, 0, chunk(Date.now() - 1000, Date.now()))).status, 429);
  assert.deepEqual(await replayOf(t, fresh), { status: 'not_recorded', reason: 'quota', possible: [] });

  // A refused chunk never creates a session row (it would let a public key fill the table).
  const ghost = uuid7();
  assert.equal((await upload(t, ghost, 0, chunk(Date.now() - 1000, Date.now()))).status, 429);
  assert.equal((await q('SELECT count(*)::int n FROM sessions WHERE project_id=$1 AND id=$2', [t.p.id, ghost])).rows[0].n, 0);

  // An old session of the month: no reason recorded, but the quota is full now.
  const old = uuid7();
  await send(t, [pv(old, Date.now() - 1000)]);
  await usage.flush();
  assert.ok((await replayOf(t, old)).possible.includes('quota'));
});

test('session quotas: a new session refused by the plan or the project quota is not_recorded (quota)', async () => {
  for (const [limits, patch] of [[{ replay_sessions_per_month: 1 }, {}], [{}, { replayQuotaMonth: 1 }]] as const) {
    const t = await tenant(limits, patch);
    const first = uuid7();
    await send(t, [pv(first, Date.now() - 1000)]);
    assert.equal((await upload(t, first, 0, chunk(Date.now() - 1000, Date.now()))).status, 202);
    const second = uuid7();
    await send(t, [pv(second, Date.now() - 1000)]);
    const r = await upload(t, second, 0, chunk(Date.now() - 1000, Date.now()));
    assert.equal(r.status, 429, r.text);
    assert.deepEqual(await replayOf(t, second), { status: 'not_recorded', reason: 'quota', possible: [] }, JSON.stringify({ limits, patch }));
    assert.deepEqual(await replayOf(t, first), { status: 'available', reason: null, possible: [] }, 'the session that got in is untouched');
  }
});

test('a covering, contiguous replay is available; a hole in the sequence is partial', async () => {
  const t = await tenant();
  const sid = uuid7();
  const t0 = Date.now() - 60_000;
  await send(t, [pv(sid, t0), pv(sid, t0 + 40_000)]);
  assert.equal((await upload(t, sid, 0, chunk(t0 + 1000, t0 + 20_000))).status, 202);
  assert.equal((await upload(t, sid, 1, chunk(t0 + 20_000, t0 + 41_000))).status, 202);
  assert.deepEqual(await replayOf(t, sid), { status: 'available', reason: null, possible: [] });
  assert.equal((await upload(t, sid, 3, chunk(t0 + 41_000, t0 + 42_000))).status, 202);
  assert.deepEqual(await replayOf(t, sid), { status: 'partial', reason: null, possible: [] });
});

test('refusals: replay switched off, consent missing and a chunk too large are written on the session', async () => {
  const off = await tenant({}, { settings: { replay: { enabled: false } } });
  const s1 = uuid7();
  await send(off, [pv(s1, Date.now() - 1000)]);
  assert.equal((await upload(off, s1, 0, chunk(Date.now() - 1000, Date.now()))).status, 403);
  assert.deepEqual(await replayOf(off, s1), { status: 'not_recorded', reason: 'disabled', possible: [] });

  const t = await tenant();
  const s2 = uuid7();
  await send(t, [pv(s2, Date.now() - 1000)]);
  assert.equal((await upload(t, s2, 0, chunk(Date.now() - 1000, Date.now(), false))).status, 403);
  assert.deepEqual(await replayOf(t, s2), { status: 'not_recorded', reason: 'no_consent', possible: [] });

  // Under the request size limit compressed, past the inflated limit once decompressed.
  const s3id = uuid7();
  await send(t, [pv(s3id, Date.now() - 1000)]);
  const big = await upload(t, s3id, 0, chunk(Date.now() - 1000, Date.now(), true, '0'.repeat(9 * 1024 * 1024)));
  assert.equal(big.status, 413, big.text);
  assert.deepEqual(await replayOf(t, s3id), { status: 'not_recorded', reason: 'too_large', possible: [] });

  // The column keeps the latest refusal: too_large, then no_consent, then too_large again ends on too_large.
  assert.equal((await upload(t, s3id, 0, chunk(Date.now() - 1000, Date.now(), false))).status, 403);
  assert.equal((await replayOf(t, s3id)).reason, 'no_consent');
  assert.equal((await upload(t, s3id, 0, chunk(Date.now() - 1000, Date.now(), true, '0'.repeat(9 * 1024 * 1024)))).status, 413);
  assert.equal((await replayOf(t, s3id)).reason, 'too_large');

  // A refusal for a session the server does not know yet is written once its events arrive and the next chunk is refused.
  const early = uuid7();
  assert.equal((await upload(t, early, 0, chunk(Date.now() - 1000, Date.now(), false))).status, 403);
  await send(t, [pv(early, Date.now() - 1000)]);
  assert.equal((await replayOf(t, early)).status, 'unknown');
  assert.equal((await upload(t, early, 1, chunk(Date.now() - 1000, Date.now(), false))).status, 403);
  assert.equal((await replayOf(t, early)).reason, 'no_consent');
});

test('retention purge gives expired; a blob lost from storage gives storage_missing (partial while chunks remain)', async () => {
  const t = await tenant({}, { retentionReplayDays: 30 });
  const sid = uuid7();
  const t0 = Date.now() - 60_000;
  await send(t, [pv(sid, t0, { $replay: 'on' })]);
  assert.equal((await upload(t, sid, 0, chunk(t0, t0 + 1000))).status, 202);
  await q(`UPDATE replay_chunks SET created_at = now() - interval '31 days' WHERE project_id=$1 AND session_id=$2`, [t.p.id, sid]);
  await retention.purgeReplay();
  assert.deepEqual(await replayOf(t, sid), { status: 'expired', reason: 'expired', possible: [] });

  const lost = uuid7();
  await send(t, [pv(lost, t0)]);
  assert.equal((await upload(t, lost, 0, chunk(t0, t0 + 1000))).status, 202);
  assert.equal((await upload(t, lost, 1, chunk(t0 + 1000, t0 + 2000))).status, 202);
  const [{ s3_key: key }] = (await q(`SELECT s3_key FROM replay_chunks WHERE project_id=$1 AND session_id=$2 AND seq=1`, [t.p.id, lost])).rows;
  await s3.deleteKeys([key]);
  await reconcile.run(new Date(Date.now() + 2 * DAY)); // rows are only judged once older than a day
  assert.deepEqual(await replayOf(t, lost), { status: 'partial', reason: 'storage_missing', possible: [] });
});

test('the share link detail carries the replay status only, never the reason or the causes from settings and quota; another organization sees nothing', async () => {
  const t = await tenant();
  const sid = uuid7();
  await send(t, [pv(sid, Date.now() - 1000, { $replay: 'no_consent' })]);
  const link = await t.client.req('POST', `/api/v1/projects/${t.p.id}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const shared = await new Client(h.base).req('GET', `/api/v1/share/${link.json.token}`);
  assert.equal(shared.status, 200, shared.text);
  assert.deepEqual(shared.json.replay, { status: 'not_recorded', reason: null, possible: [] });
  // An old session in a project switched off with a sample rate: members see the causes, the link holder does not.
  const tuned = await tenant({}, { replaySampleRate: 0.25, settings: { replay: { enabled: false } } });
  const old = uuid7();
  await send(tuned, [pv(old, Date.now() - 1000)]);
  assert.ok((await replayOf(tuned, old)).possible.includes('disabled'));
  const projectLink = await tuned.client.req('POST', `/api/v1/projects/${tuned.p.id}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  assert.equal(projectLink.status, 201, projectLink.text);
  const viaProject = await new Client(h.base).req('GET', `/api/v1/share/${projectLink.json.token}/sessions/${old}`);
  assert.equal(viaProject.status, 200, viaProject.text);
  assert.deepEqual(viaProject.json.replay, { status: 'unknown', reason: null, possible: [] });
  const other = await signup(h.base, 'rstatus-other');
  assert.ok([403, 404].includes((await other.client.req('GET', `/api/v1/projects/${t.p.id}/sessions/${sid}`)).status));
});

test('live: a visit whose recording still arrives is live on the list and the detail; not once silent for two minutes, refused, or switched off; never on a share link', async () => {
  const t = await tenant();
  const base = `/api/v1/projects/${t.p.id}`;
  const list = async (query = '') => (await t.client.req('GET', `${base}/sessions?${query}`)).json.items as { id: string; live?: boolean }[];
  const liveOf = async (sid: string) => (await t.client.req('GET', `${base}/sessions/${sid}`)).json.session.live as boolean;
  const age = (sid: string, seconds: number) => q(`UPDATE replay_chunks SET created_at = now() - $3::int * interval '1 second' WHERE project_id=$1 AND session_id=$2`, [t.p.id, sid, seconds]);
  const on = uuid7(), gone = uuid7(), eventsOnly = uuid7();
  for (const sid of [on, gone, eventsOnly]) await send(t, [pv(sid, Date.now() - 1000)]);
  for (const sid of [on, gone]) assert.equal((await upload(t, sid, 0, chunk(Date.now() - 1000, Date.now()))).status, 202);
  await age(gone, 121); // just past the window
  await age(on, 118); // just inside
  assert.deepEqual(Object.fromEntries((await list()).map((s) => [s.id, s.live])), { [on]: true, [gone]: false, [eventsOnly]: false });
  assert.deepEqual((await list('live=true')).map((s) => s.id), [on]);
  assert.deepEqual((await list('live=false')).map((s) => s.id).sort(), [gone, eventsOnly].sort());
  assert.equal((await t.client.req('GET', `${base}/sessions?live=maybe`)).status, 400);
  assert.equal(await liveOf(on), true);
  assert.equal(await liveOf(gone), false);

  // A refused chunk (consent withdrawn) ends it within seconds; a chunk too large does not.
  assert.equal((await upload(t, on, 1, chunk(Date.now() - 1000, Date.now(), false))).status, 403);
  assert.equal(await liveOf(on), false);
  await age(on, 15);
  assert.equal(await liveOf(on), true, 'the last accepted chunk is still recent');
  await age(on, 25);
  assert.equal(await liveOf(on), false);
  await q(`UPDATE sessions SET replay_refused = 'too_large' WHERE project_id=$1 AND id=$2`, [t.p.id, on]);
  assert.equal(await liveOf(on), true);

  const link = await t.client.req('POST', `${base}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  const guest = new Client(h.base), share = `/api/v1/share/${link.json.token}`;
  const shared = (await guest.req('GET', `${share}/sessions?live=true`)).json.items as object[];
  assert.equal(shared.length, 3, 'the filter is ignored: it would tell who is on the site');
  assert.ok(shared.every((s) => !('live' in s)));
  assert.ok(!('live' in (await guest.req('GET', `${share}/sessions/${on}`)).json.session));

  // The switch of the project settings; the SDK configuration never mentions it.
  assert.equal((await t.client.req('PATCH', base, { settings: { replay: { live: false } } })).status, 200);
  assert.equal(await liveOf(on), false);
  assert.deepEqual(await list('live=true'), []);
  assert.equal((await list('live=false')).length, 3);
  const cfg = await sdk().req('GET', `/i/v1/config?key=${t.p.publicKey}`);
  assert.equal(cfg.status, 200, cfg.text);
  assert.ok(!('live' in cfg.json.replay));
});
