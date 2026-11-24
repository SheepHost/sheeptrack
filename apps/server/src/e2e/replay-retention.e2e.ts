// Replay retention by whole session, heatmap aggregates retention, and the session detail of a very long session.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';
import type { RetentionService } from '../retention/retention.service.js';
import type { S3Service } from '../core/s3.service.js';

let h: Harness;
let s3: S3Service;
let retention: RetentionService;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

before(async () => {
  h = await start();
  const get = async <T>(path: string, name: string): Promise<T> => h.app.get((await import(path))[name], { strict: false });
  s3 = await get('../core/s3.service.js', 'S3Service');
  retention = await get('../retention/retention.service.js', 'RetentionService');
});
after(() => h?.close());

const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const blob = (key: string) => s3.get(key).then(() => true, () => false);

async function newProject(label: string, patch: object) {
  const o = await signup(h.base, label);
  const p = (await o.client.req('POST', '/api/v1/projects', { name: `${label}-${randomUUID()}`, timezone: 'UTC' })).json as { id: string };
  const r = await o.client.req('PATCH', `/api/v1/projects/${p.id}`, patch);
  assert.equal(r.status, 200, r.text);
  return { ...o, pid: p.id };
}
/** A session with one chunk per entry of `ages` (days since the chunk was received), a row and a blob each. */
async function seedSession(P: Awaited<ReturnType<typeof newProject>>, sid: string, ages: number[]) {
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,$3,'d',$4,$4,true)`, [P.pid, P.orgId, sid, ago(Math.max(...ages))]);
  const keys: string[] = [];
  for (const [seq, age] of ages.entries()) {
    const key = `o/${P.orgId}/p/${P.pid}/s/${sid}/${seq}.json.gz`;
    await s3.put(key, Buffer.from('{}'), 'application/json', 'gzip');
    await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot, created_at) VALUES ($1,$2,$3,$4,'dom',$5,2,$6,$6,'x',$7,$6)`,
      [P.pid, P.orgId, sid, seq, key, ago(age).toISOString(), seq === 0]);
    keys.push(key);
  }
  return keys;
}
const chunkSeqs = async (P: { pid: string }, sid: string) => (await q(`SELECT seq FROM replay_chunks WHERE project_id=$1 AND session_id=$2 ORDER BY seq`, [P.pid, sid])).rows.map((r) => r.seq as number);
const hasReplay = async (P: { pid: string }, sid: string) => (await q(`SELECT has_replay FROM sessions WHERE project_id=$1 AND id=$2`, [P.pid, sid])).rows[0].has_replay as boolean;

test('replay retention: a session goes whole once its LAST chunk is past the cutoff; one that straddles it keeps every chunk', async () => {
  const P = await newProject('ret-replay', { retentionReplayDays: 30 });
  const old = await seedSession(P, 'old', [40, 39, 35]);
  const straddle = await seedSession(P, 'straddle', [31, 29]);   // its first chunk (the FullSnapshot) is past the cutoff, its last one is not
  const fresh = await seedSession(P, 'fresh', [1]);
  const single = await seedSession(P, 'single', [100]);
  await retention.purgeReplay();
  assert.deepEqual(await chunkSeqs(P, 'old'), []);
  assert.deepEqual(await chunkSeqs(P, 'single'), []);
  for (const k of [...old, ...single]) assert.equal(await blob(k), false, k);
  assert.equal(await hasReplay(P, 'old'), false);
  assert.equal(await hasReplay(P, 'single'), false);
  assert.deepEqual(await chunkSeqs(P, 'straddle'), [0, 1], 'no hole at the start of a replay that can still be played');
  assert.equal(await hasReplay(P, 'straddle'), true);
  for (const k of [...straddle, ...fresh]) assert.equal(await blob(k), true, k);
  assert.deepEqual(await chunkSeqs(P, 'fresh'), [0]);
  assert.equal(await retention.purgeReplay(), 0, 'nothing left to do');
  // once its last chunk is past the cutoff too, the straddling session goes
  await q(`UPDATE replay_chunks SET created_at = now() - interval '31 days' WHERE project_id=$1 AND session_id='straddle'`, [P.pid]);
  await retention.purgeReplay();
  assert.deepEqual(await chunkSeqs(P, 'straddle'), []);
  assert.equal(await hasReplay(P, 'straddle'), false);
  for (const k of straddle) assert.equal(await blob(k), false);
  await s3.deleteKeys(fresh);
});

test('replay retention: more sessions than one batch, and a project with another retention', async () => {
  const P = await newProject('ret-replay-bulk', { retentionReplayDays: 30 });
  const B = await newProject('ret-replay-short', { retentionReplayDays: 7 });
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay)
    SELECT $1::uuid, $2::uuid, 'b' || i, 'd', now(), now(), true FROM generate_series(1, 230) i`, [P.pid, P.orgId]);
  await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot, created_at)
    SELECT $1::uuid, $2::uuid, 'b' || i, s, 'dom', 'o/' || $2 || '/p/' || $1 || '/s/b' || i || '/' || s || '.json.gz', 2, now(), now(), 'x', s = 0, now() - interval '60 days'
    FROM generate_series(1, 230) i, generate_series(0, 1) s`, [P.pid, P.orgId]);
  const shortKeys = await seedSession(B, 'short-old', [10, 9]);
  const shortNew = await seedSession(B, 'short-new', [3]);
  await retention.purgeReplay();
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM replay_chunks WHERE project_id=$1`, [P.pid])).rows[0].n), 0);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM sessions WHERE project_id=$1 AND has_replay`, [P.pid])).rows[0].n), 0);
  assert.deepEqual(await chunkSeqs(B, 'short-old'), []);
  assert.deepEqual(await chunkSeqs(B, 'short-new'), [0]);
  for (const k of shortKeys) assert.equal(await blob(k), false);
  await s3.deleteKeys(shortNew);
});

test('replay retention: a session that resumes after the old chunks were listed, before they are deleted, loses nothing', async () => {
  const P = await newProject('ret-replay-race', { retentionReplayDays: 30 });
  const keys = await seedSession(P, 'race', [40, 39]);   // both chunks past the cutoff when the page of old chunks is read
  const other = await seedSession(P, 'race-done', [50]);  // same page, no new chunk: goes
  // The writer: a chunk received now arrives right after the page of old chunks was read (the alive check used to be a separate transaction).
  const prisma = (retention as unknown as { prisma: { withOrg: (...a: unknown[]) => Promise<unknown> } }).prisma;
  const original = prisma.withOrg.bind(prisma);
  let injected = 0;
  prisma.withOrg = async (...args: unknown[]) => {
    const rows = await original(...args);
    if (!injected && Array.isArray(rows) && rows.some((r) => r?.session_id === 'race')) {
      injected++;
      const key = `o/${P.orgId}/p/${P.pid}/s/race/2.json.gz`;
      await s3.put(key, Buffer.from('{}'), 'application/json', 'gzip');
      await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot) VALUES ($1,$2,'race',2,'dom',$3,2,now(),now(),'x',false)`, [P.pid, P.orgId, key]);
      keys.push(key);
    }
    return rows;
  };
  try {
    await retention.purgeReplay();
  } finally {
    prisma.withOrg = original;
  }
  assert.equal(injected, 1, 'the new chunk arrived between the listing and the deletion');
  assert.deepEqual(await chunkSeqs(P, 'race'), [0, 1, 2], 'the resumed session is kept whole');
  assert.equal(await hasReplay(P, 'race'), true);
  for (const k of keys) assert.equal(await blob(k), true, k);
  assert.deepEqual(await chunkSeqs(P, 'race-done'), [], 'the other session of the page is purged');
  for (const k of other) assert.equal(await blob(k), false, k);
  // once the whole session is past the cutoff it goes at the next run
  await q(`UPDATE replay_chunks SET created_at = now() - interval '31 days' WHERE project_id=$1 AND session_id='race'`, [P.pid]);
  await retention.purgeReplay();
  assert.deepEqual(await chunkSeqs(P, 'race'), []);
  for (const k of keys) assert.equal(await blob(k), false, k);
});

test('heatmap aggregates are purged with the project events retention (their url_pattern is a raw path)', async () => {
  const P = await newProject('ret-heat', { retentionEventsDays: 30, retentionReplayDays: 30 });
  const O = await newProject('ret-heat-other', { retentionEventsDays: 365 });
  const day = (d: number) => ago(d).toISOString().slice(0, 10);
  const put = (X: { pid: string; orgId: string }, d: number, url: string) => q(`INSERT INTO heatmap_aggregates (project_id, organization_id, url_pattern, day, kind, device, x, y, count) VALUES ($1,$2,$3,$4::date,'click','desktop',1,1,1)`, [X.pid, X.orgId, url, day(d)]);
  await put(P, 60, '/patients/jean.dupont'); await put(P, 31, '/a'); await put(P, 29, '/b'); await put(P, 1, '/c');
  await put(O, 60, '/kept'); await put(O, 400, '/gone');
  await retention.purgeHeatmaps();
  const urls = async (X: { pid: string }) => (await q(`SELECT url_pattern FROM heatmap_aggregates WHERE project_id=$1 ORDER BY 1`, [X.pid])).rows.map((r) => r.url_pattern as string);
  assert.deepEqual(await urls(P), ['/b', '/c']);
  assert.deepEqual(await urls(O), ['/kept']);
  assert.equal(await retention.purgeHeatmaps(), 0);
});

test('session detail: a session of more than 5000 events keeps its first and last events and says so', async () => {
  const P = await newProject('detail-long', {});
  const t0 = ago(1).getTime();
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, duration_ms, has_replay) VALUES ($1,$2,'long','d',$3,$4,6000000,false)`, [P.pid, P.orgId, new Date(t0).toISOString(), new Date(t0 + 6_000_000).toISOString()]);
  const N = 6000;
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id)
    SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + i * interval '1 second', 'step_' || i, 'd', 'long' FROM generate_series(0, $4::int - 1) i`, [P.pid, P.orgId, new Date(t0).toISOString(), N]);
  const r = await P.client.req('GET', `/api/v1/projects/${P.pid}/sessions/long`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.events.length, 5000);
  assert.equal(r.json.events[0].name, 'step_0');
  assert.equal(r.json.events[4999].name, `step_${N - 1}`, 'the end of the session is returned');
  assert.deepEqual([r.json.truncated, r.json.totalEvents, r.json.omitted.count, r.json.omitted.afterIndex], [true, N, N - 5000, 2499]);
  assert.equal(r.json.events[2499].name, 'step_2499');
  assert.equal(r.json.events[2500].name, `step_${N - 2500}`);
  // a short session is untouched
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,'short','d',$3,$3,false)`, [P.pid, P.orgId, new Date(t0).toISOString()]);
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id) VALUES ($1,$2,gen_random_uuid(),$3,'one','d','short')`, [P.pid, P.orgId, new Date(t0).toISOString()]);
  const s = await P.client.req('GET', `/api/v1/projects/${P.pid}/sessions/short`);
  assert.deepEqual([s.json.events.length, s.json.truncated, s.json.totalEvents, s.json.omitted], [1, false, 1, null]);
});
