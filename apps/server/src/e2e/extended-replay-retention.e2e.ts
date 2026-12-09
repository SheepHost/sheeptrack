// Core side of extended_replay: the retention job reads the module through the gate (no ee/ needed), and a gate that cannot answer deletes nothing.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { grantModules, signup, start, type Harness } from './harness.js';
import type { RetentionService } from '../retention/retention.service.js';

let h: Harness;
let retention: RetentionService;
let gateFails = false;
let granted = true;
const DAY = 86_400_000;
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  await grantModules(h, () => { if (gateFails) throw new Error('subscription lookup failed'); return granted; });
  retention = h.app.get((await import('../retention/retention.service.js')).RetentionService, { strict: false });
});
after(() => h?.close());

async function project(label: string, base: number, extended: number | null) {
  const o = await signup(h.base, label);
  const p = (await o.client.req('POST', '/api/v1/projects', { name: `${label}-${randomUUID()}`, timezone: 'UTC' })).json as { id: string };
  await q('UPDATE projects SET retention_replay_days = $2, retention_replay_extended_days = $3, retention_events_days = 30 WHERE id = $1', [p.id, base, extended]);
  return { ...o, pid: p.id };
}
async function seed(P: { pid: string; orgId: string }, sid: string, ageDays: number) {
  const at = new Date(Date.now() - ageDays * DAY);
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,$3,'d',$4,$4,true)`, [P.pid, P.orgId, sid, at]);
  await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot, created_at)
    VALUES ($1,$2,$3,0,'dom',$4,2,$5,$5,'x',true,$5)`, [P.pid, P.orgId, sid, `o/${P.orgId}/p/${P.pid}/s/${sid}/0.json.gz`, at]);
}
const chunks = async (pid: string) => (await q('SELECT session_id FROM replay_chunks WHERE project_id = $1 ORDER BY session_id', [pid])).rows.map((r) => r.session_id as string);
const sessions = async (pid: string) => (await q('SELECT id FROM sessions WHERE project_id = $1 ORDER BY id', [pid])).rows.map((r) => r.id as string);

test('module available: replay and its session row live to the extended duration', async () => {
  granted = true;
  const P = await project('xrc-on', 30, 120);
  await seed(P, 'a-100', 100); await seed(P, 'b-119', 119); await seed(P, 'c-121', 121);
  await retention.purgeReplay(); await retention.purgeEvents();
  assert.deepEqual(await chunks(P.pid), ['a-100', 'b-119']);
  assert.deepEqual(await sessions(P.pid), ['a-100', 'b-119'], 'the session row follows the replay duration');
});

const lostAt = async (pid: string) => (await q('SELECT retention_replay_extended_lost_at AS t FROM projects WHERE id = $1', [pid])).rows[0].t as Date | null;

test('module missing: the loss is recorded, replays are kept for 30 days, then the base duration applies, rows included', async () => {
  granted = false;
  const P = await project('xrc-off', 30, 400);
  await seed(P, 'a-100', 100); await seed(P, 'b-29', 29);
  const t0 = new Date();
  await retention.purgeReplay(t0); await retention.purgeEvents(t0);
  assert.deepEqual(await chunks(P.pid), ['a-100', 'b-29'], 'grace period: nothing deleted at first sight');
  assert.deepEqual(await sessions(P.pid), ['a-100', 'b-29']);
  const first = await lostAt(P.pid);
  assert.ok(first, 'loss recorded');
  await retention.purgeReplay(new Date(t0.getTime() + DAY)); // runs again: the date is not moved
  assert.equal((await lostAt(P.pid))?.getTime(), first.getTime());
  const later = new Date(first.getTime() + 30 * DAY - 1000);
  await retention.purgeReplay(later);
  assert.deepEqual(await chunks(P.pid), ['a-100', 'b-29'], 'just inside the grace period');
  const over = new Date(first.getTime() + 30 * DAY + 1000);
  await retention.purgeReplay(over); await retention.purgeEvents(over);
  assert.deepEqual(await chunks(P.pid), [], 'grace over: base duration (30 days from the later run date) applies');
});

test('module back during the grace period: the loss date is cleared', async () => {
  granted = false;
  const P = await project('xrc-back', 30, 120);
  await seed(P, 'a-100', 100);
  await retention.purgeReplay();
  assert.ok(await lostAt(P.pid));
  granted = true;
  await retention.purgeReplay();
  assert.equal(await lostAt(P.pid), null);
  assert.deepEqual(await chunks(P.pid), ['a-100']);
});

test('no extended value, or one that is not beyond the base: the gate is not even asked and the base applies', async () => {
  gateFails = true;
  try {
    const P = await project('xrc-none', 30, null);
    await seed(P, 'a-31', 31); await seed(P, 'b-29', 29);
    await retention.purgeReplay();
    assert.deepEqual(await chunks(P.pid), ['b-29']);
    const Q = await project('xrc-legacy', 365, 120); // a legacy base longer than the extended value
    await seed(Q, 'a-200', 200); await seed(Q, 'b-366', 366);
    await retention.purgeReplay();
    assert.deepEqual(await chunks(Q.pid), ['a-200']);
  } finally { gateFails = false; }
});

test('gate unavailable: the replay purge skips that project (nothing deleted, retried next run); the events purge keeps the session rows', async () => {
  granted = false;
  const P = await project('xrc-fail', 30, 120);
  await seed(P, 'a-100', 100);
  gateFails = true;
  try {
    await retention.purgeReplay();
    await retention.purgeEvents();
    assert.deepEqual(await chunks(P.pid), ['a-100']);
    assert.deepEqual(await sessions(P.pid), ['a-100']);
  } finally { gateFails = false; }
  await retention.purgeReplay(); // the module is missing: first seen now, so the grace period starts and nothing is deleted yet
  assert.deepEqual(await chunks(P.pid), ['a-100']);
  await retention.purgeReplay(new Date(Date.now() + 31 * DAY));
  assert.deepEqual(await chunks(P.pid), []);
});
