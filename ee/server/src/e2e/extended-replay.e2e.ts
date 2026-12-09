// Extended replay retention: the per-project route (402 without the module, bounds, roles, tenancy, audit) and the daily purge
// that honours the setting only while the organization has the module.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js';
import { randomToken, sha256 } from '@sheeptrack/server/core/crypto.js';
import type { RetentionService } from '@sheeptrack/server/retention/retention.service.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let C: Awaited<ReturnType<typeof signup>>; // an organization without the module
let retention: RetentionService;
const DAY = 86_400_000;
const url = (pid: string) => `/api/v1/projects/${pid}/extended-replay`;
const newProject = async (o: typeof A, label: string) => (await o.client.req('POST', '/api/v1/projects', { name: `${label}-${randomUUID()}`, timezone: 'UTC' })).json as { id: string };
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  A = await signup(h.base, 'xr-a'); B = await signup(h.base, 'xr-b'); C = await signup(h.base, 'xr-c');
  await grantModules(h, (orgId) => orgId !== C.orgId);
  const { RetentionService } = await import('@sheeptrack/server/retention/retention.service.js');
  retention = h.app.get(RetentionService, { strict: false });
});
after(() => h?.close());

async function member(role: 'viewer' | 'member'): Promise<Client> {
  const inv = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `xr-${role}-${randomUUID()}@e2e.test`, role });
  assert.equal(inv.status, 201, inv.text);
  const token = randomToken();
  await q('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);
  const c = new Client(h.base);
  assert.equal((await c.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' })).status, 200);
  return c;
}

test('GET /modules and the project: the module is listed as implemented, the new field starts null', async () => {
  const m = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(m.json.info.extended_replay.implemented, true);
  const p = await newProject(A, 'xr-null');
  assert.equal((await A.client.req('GET', `/api/v1/projects/${p.id}`)).json.retentionReplayExtendedDays, null);
});

test('PUT: bounds 91..730 just inside and just outside, then DELETE clears it; every change is audited', async () => {
  const p = await newProject(A, 'xr-bounds');
  for (const days of [90, 0, -1, 731, 1.5, '200', null, undefined]) {
    const r = await A.client.req('PUT', url(p.id), { days });
    assert.equal(r.status, 400, `days=${String(days)} ${r.text}`);
  }
  assert.equal((await A.client.req('PUT', url(p.id), {})).status, 400);
  for (const days of [91, 730, 365]) {
    const r = await A.client.req('PUT', url(p.id), { days });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.retentionReplayExtendedDays, days);
    assert.equal((await A.client.req('GET', `/api/v1/projects/${p.id}`)).json.retentionReplayExtendedDays, days);
  }
  const del = await A.client.req('DELETE', url(p.id));
  assert.equal(del.status, 200, del.text);
  assert.equal(del.json.retentionReplayExtendedDays, null);
  assert.equal((await A.client.req('DELETE', url(p.id))).status, 200, 'clearing twice is fine');
  const audit = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/audit`)).json as { action: string; target: string }[];
  assert.ok(audit.some((a) => a.action === 'project.extended_replay.set' && a.target === p.id));
  assert.ok(audit.some((a) => a.action === 'project.extended_replay.clear' && a.target === p.id));
});

test('the base setting stops at 90 days, and PATCH cannot write the extended one', async () => {
  const p = await newProject(A, 'xr-base');
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { retentionReplayDays: 90 })).status, 200);
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { retentionReplayDays: 91 })).status, 400);
  const r = await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { retentionReplayExtendedDays: 400 });
  assert.equal(r.status, 400, 'unknown property refused');
  assert.equal((await A.client.req('GET', `/api/v1/projects/${p.id}`)).json.retentionReplayExtendedDays, null);
});

test('without the module: PUT is a 402 with the stable body and writes nothing; DELETE stays open', async () => {
  const p = await newProject(C, 'xr-c');
  const r = await C.client.req('PUT', url(p.id), { days: 200 });
  assert.equal(r.status, 402, r.text);
  assert.equal(r.json.error, 'module_required');
  assert.equal(r.json.module, 'extended_replay');
  assert.equal((await C.client.req('GET', `/api/v1/projects/${p.id}`)).json.retentionReplayExtendedDays, null);
  await q('UPDATE projects SET retention_replay_extended_days = 200 WHERE id = $1', [p.id]); // set while the module was there
  const del = await C.client.req('DELETE', url(p.id));
  assert.equal(del.status, 200, del.text);
  assert.equal(del.json.retentionReplayExtendedDays, null);
});

test('roles and tenancy: viewer and member get 403, a foreign organization 404, no session 401', async () => {
  const p = await newProject(A, 'xr-roles');
  for (const role of ['viewer', 'member'] as const) {
    const c = await member(role);
    assert.equal((await c.req('PUT', url(p.id), { days: 200 })).status, 403, `${role} PUT`);
    assert.equal((await c.req('DELETE', url(p.id))).status, 403, `${role} DELETE`);
  }
  assert.ok([403, 404].includes((await B.client.req('PUT', url(p.id), { days: 200 })).status));
  assert.ok([403, 404].includes((await B.client.req('DELETE', url(p.id))).status));
  assert.equal((await new Client(h.base).req('PUT', url(p.id), { days: 200 })).status, 401);
  assert.equal((await A.client.req('GET', `/api/v1/projects/${p.id}`)).json.retentionReplayExtendedDays, null, 'nothing was written');
  assert.equal((await A.client.req('PUT', url(randomUUID()), { days: 200 })).status, 404, 'unknown project');
});

test('the daily purge keeps replay up to the extended duration only while the module is there', async () => {
  const seed = async (o: typeof A, pid: string, sid: string, ageDays: number) => {
    await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,$3,'d',now(),now(),true)`, [pid, o.orgId, sid]);
    await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot, created_at)
      VALUES ($1,$2,$3,0,'dom',$4,2,now(),now(),'x',true,$5)`, [pid, o.orgId, sid, `o/${o.orgId}/p/${pid}/s/${sid}/0.json.gz`, new Date(Date.now() - ageDays * DAY)]);
  };
  const left = async (pid: string) => (await q('SELECT session_id FROM replay_chunks WHERE project_id = $1 ORDER BY session_id', [pid])).rows.map((r) => r.session_id as string);
  // With the module: base 30, extended 200 set through the route.
  const p = await newProject(A, 'xr-purge');
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { retentionReplayDays: 30 })).status, 200);
  assert.equal((await A.client.req('PUT', url(p.id), { days: 200 })).status, 200);
  await seed(A, p.id, 'age-100', 100); await seed(A, p.id, 'age-199', 199); await seed(A, p.id, 'age-201', 201); await seed(A, p.id, 'age-5', 5);
  await retention.purgeReplay();
  assert.deepEqual(await left(p.id), ['age-100', 'age-199', 'age-5'], 'just below 200 days stays, just above goes');
  // Without the module (organization C): the same setting is ignored, the base duration applies.
  const c = await newProject(C, 'xr-purge-c');
  assert.equal((await C.client.req('PATCH', `/api/v1/projects/${c.id}`, { retentionReplayDays: 30 })).status, 200);
  await q('UPDATE projects SET retention_replay_extended_days = 200 WHERE id = $1', [c.id]);
  await seed(C, c.id, 'age-100', 100); await seed(C, c.id, 'age-29', 29);
  await retention.purgeReplay();
  assert.deepEqual(await left(c.id), ['age-100', 'age-29'], 'loss seen for the first time: 30-day grace period, nothing deleted yet');
  await q(`UPDATE projects SET retention_replay_extended_lost_at = now() - interval '31 days' WHERE id = $1`, [c.id]);
  await retention.purgeReplay();
  assert.deepEqual(await left(c.id), ['age-29'], 'grace period over: the base duration applies');
});
