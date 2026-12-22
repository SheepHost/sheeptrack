// Flag schedules (off date, both dates) and rollbacks, against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';
import type { FlagsService } from '../flags/flags.service.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let p: { id: string; publicKey: string };
let svc: FlagsService;
const base = () => `/api/v1/projects/${p.id}`;
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

before(async () => {
  h = await start();
  A = await signup(h.base, 'flags-audit');
  p = (await A.client.req('POST', '/api/v1/projects', { name: `flags-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  svc = h.app.get((await import('../flags/flags.service.js')).FlagsService);
});
after(() => h?.close());

const make = async (over: object = {}) => (await A.client.req('POST', `${base()}/flags`, { key: `f-${randomUUID().slice(0, 8)}`, active: true, rolloutPercent: 100, ...over })).json;
const get = async (id: string) => (await A.client.req('GET', `${base()}/flags/${id}`)).json;
/** Sets the dates directly: the API only takes future ones, and a due schedule is exactly what the minute job reads. */
const setDates = (id: string, on: string | null, off: string | null) => h.owner.query(`UPDATE feature_flags SET schedule_on = $2, schedule_off = $3 WHERE id = $1`, [id, on, off]);
const versions = async (id: string) => (await h.owner.query(`SELECT version FROM feature_flag_history WHERE flag_id = $1 ORDER BY version`, [id])).rows.map((r) => r.version as number);

test('schedule off: an active flag goes off at its date and the date is cleared; before that nothing moves', async () => {
  const f = await make({ scheduleOff: at(HOUR) });
  assert.equal(f.active, true);
  const v0 = (await get(f.id)).version;
  await svc.applySchedule(A.orgId, f.id, new Date());
  assert.deepEqual([(await get(f.id)).active, (await get(f.id)).version], [true, v0], 'not due: untouched, no new version');
  await svc.applySchedule(A.orgId, f.id, new Date(Date.now() + 2 * HOUR));
  const after = await get(f.id);
  assert.equal(after.active, false);
  assert.equal(after.scheduleOff, null);
  assert.equal(after.version, v0 + 1);
  assert.deepEqual((await versions(f.id)).slice(-1), [v0 + 1], 'one history entry');
  // The SDK sees it at once (definitions cache invalidated).
  const defs = await new Client(h.base, { origin: 'https://shop.example.com' }).req('GET', `/i/v1/flags/definitions?key=${p.publicKey}&env=prod`);
  assert.equal(defs.json.flags.find((x: { key: string }) => x.key === f.key).active, false);
  // Applying again does nothing (idempotent: the date is gone).
  await svc.applySchedule(A.orgId, f.id, new Date(Date.now() + 3 * HOUR));
  assert.equal((await get(f.id)).version, v0 + 1);
  const audit = (await h.owner.query(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = 'flag.schedule' AND target = $2`, [A.orgId, f.id])).rows;
  assert.deepEqual(audit.map((r) => r.metadata.active), [false]);
});

test('both dates: both due, the later one wins; only one due, only that one is applied and the other stays', async () => {
  // on later than off: the flag ends up on
  const a = await make({ active: false });
  await setDates(a.id, at(-HOUR), at(-2 * HOUR));
  await svc.applySchedule(A.orgId, a.id);
  let s = await get(a.id);
  assert.deepEqual([s.active, s.scheduleOn, s.scheduleOff], [true, null, null]);
  // off later than on: the flag ends up off
  const b = await make({ active: true });
  await setDates(b.id, at(-2 * HOUR), at(-HOUR));
  await svc.applySchedule(A.orgId, b.id);
  s = await get(b.id);
  assert.deepEqual([s.active, s.scheduleOn, s.scheduleOff], [false, null, null]);
  // a window [on, off]: before it nothing, inside it on (off still pending), after it off
  const w = await make({ active: false });
  const on = at(-HOUR), off = at(HOUR);
  await setDates(w.id, on, off);
  await svc.applySchedule(A.orgId, w.id);
  s = await get(w.id);
  assert.deepEqual([s.active, s.scheduleOn, new Date(s.scheduleOff).toISOString()], [true, null, new Date(off).toISOString()], 'on applied, off kept for later');
  await svc.applySchedule(A.orgId, w.id, new Date(Date.now() + 2 * HOUR));
  s = await get(w.id);
  assert.deepEqual([s.active, s.scheduleOn, s.scheduleOff], [false, null, null]);
  // on and off at the same moment cannot be saved (the API refuses it)
  const same = at(5 * HOUR);
  assert.equal((await A.client.req('POST', `${base()}/flags`, { key: `same-${randomUUID().slice(0, 6)}`, scheduleOn: same, scheduleOff: same })).status, 400);
  // a deleted flag: the job skips it
  await svc.applySchedule(A.orgId, randomUUID());
});

test('the minute job finds due flags of every organization and applies them', async () => {
  const f = await make({ active: true });
  await setDates(f.id, null, at(-1000));
  await (svc as unknown as { runSchedules(): Promise<unknown> }).runSchedules();
  assert.equal((await get(f.id)).active, false);
});

test('rollback: restores the state of a version as a NEW version, drops past schedule dates, refuses unknown versions, no-op when already there', async () => {
  const f = await make({ active: false, rolloutPercent: 10 });          // v1
  await A.client.req('PATCH', `${base()}/flags/${f.id}`, { active: true, rolloutPercent: 80 }); // v2
  await A.client.req('PATCH', `${base()}/flags/${f.id}`, { rolloutPercent: 100, scheduleOff: at(HOUR) }); // v3
  const rb1 = await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 1 });
  assert.equal(rb1.status, 200, rb1.text);
  assert.deepEqual([rb1.json.active, rb1.json.rolloutPercent, rb1.json.version], [false, 10, 4], 'v1 restored as v4');
  assert.equal(rb1.json.scheduleOff, null, 'v1 had no date');
  assert.deepEqual(await versions(f.id), [1, 2, 3, 4], 'history only grows');
  // v3 carries a FUTURE off date: restored. Then it passes, and restoring v3 again must not fire at once.
  const rb3 = await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 3 });
  assert.equal(rb3.status, 200, rb3.text);
  assert.ok(new Date(rb3.json.scheduleOff) > new Date(), 'a future date comes back');
  assert.equal(rb3.json.rolloutPercent, 100);
  await h.owner.query(`UPDATE feature_flag_history SET after = jsonb_set(after, '{scheduleOff}', to_jsonb($2::text)) WHERE flag_id = $1 AND version = 3`, [f.id, at(-HOUR)]);
  const rbPast = await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 3 });
  assert.equal(rbPast.json.scheduleOff, null, 'a past date would fire again at once: dropped');
  assert.equal(rbPast.json.active, true);
  // Restoring what is already there changes nothing (no version, no history).
  const before = (await get(f.id)).version;
  const noop = await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 3 });
  assert.equal(noop.status, 200);
  assert.equal(noop.json.version, before);
  assert.equal((await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 99 })).status, 404);
  assert.equal((await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 0 })).status, 400);
  // The history of another flag is not reachable through this one.
  const other = await make();
  assert.equal((await A.client.req('POST', `${base()}/flags/${other.id}/rollback`, { version: 3 })).status, 404, 'version 3 does not exist for that flag');
  const audit = (await h.owner.query(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = 'flag.rollback' AND target = $2 ORDER BY ts`, [A.orgId, f.id])).rows;
  assert.deepEqual(audit.map((r) => r.metadata.restoredVersion), [1, 3, 3]);
});

test('rollback to a version whose dependency was deleted is refused, nothing changes', async () => {
  const parent = await make({ active: true });
  const child = await make({ active: true, dependsOn: parent.key });
  await A.client.req('PATCH', `${base()}/flags/${child.id}`, { dependsOn: null }); // v2: independent
  await A.client.req('DELETE', `${base()}/flags/${parent.id}`);
  const r = await A.client.req('POST', `${base()}/flags/${child.id}/rollback`, { version: 1 });
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /not found/);
  assert.equal((await get(child.id)).version, 2);
});

test('an update that changes nothing (rules sent in another key order than they are stored) adds no version and no audit entry', async () => {
  const f = await make({ filters: [{ rollout_percent: 30, conditions: [] }] });
  const v = (await get(f.id)).version;
  const audit = async () => (await h.owner.query(`SELECT 1 FROM audit_log WHERE organization_id = $1 AND action = 'flag.update' AND target = $2`, [A.orgId, f.id])).rows.length;
  const same = await A.client.req('PATCH', `${base()}/flags/${f.id}`, { filters: [{ rollout_percent: 30, conditions: [] }], name: f.name, rolloutPercent: 100 });
  assert.equal(same.status, 200, same.text);
  assert.equal(same.json.version, v);
  assert.equal(await audit(), 0);
  assert.equal((await A.client.req('POST', `${base()}/flags/${f.id}/toggle`, { active: true })).json.version, v, 'toggle to the current state');
  const real = await A.client.req('PATCH', `${base()}/flags/${f.id}`, { filters: [{ rollout_percent: 31, conditions: [] }] });
  assert.equal(real.json.version, v + 1);
  assert.equal(await audit(), 1);
});

test('update with expectedVersion: a flag that changed since is a 409 and keeps that change; without it the last write wins, as before', async () => {
  const f = await make({ rolloutPercent: 10 });
  const patch = (body: object) => A.client.req('PATCH', `${base()}/flags/${f.id}`, body);
  const first = await patch({ rolloutPercent: 20, expectedVersion: f.version });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.version, f.version + 1);
  assert.ok(!('expectedVersion' in first.json));
  const stale = await patch({ rolloutPercent: 10, name: 'mine', expectedVersion: f.version });
  assert.equal(stale.status, 409, stale.text);
  assert.deepEqual([(await get(f.id)).rolloutPercent, (await get(f.id)).name], [20, '']);
  assert.equal((await patch({ rolloutPercent: 20, expectedVersion: f.version })).status, 409, 'also when the stale save would change nothing');
  assert.equal((await patch({ rolloutPercent: 30, expectedVersion: 0 })).status, 400);
  assert.equal((await patch({ rolloutPercent: 30 })).status, 200);
});
