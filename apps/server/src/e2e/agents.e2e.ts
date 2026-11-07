// Agent-friendly installation: /llms.txt and the /i/v1/doctor check (key, origin, consent, first event).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string; publicKey: string };
const SITE = 'https://agent-site.example.com';

before(async () => {
  h = await start();
  A = await signup(h.base, 'agents');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'agent-site' })).json;
});
after(() => h?.close());

type Check = { id: string; ok: boolean; fix?: string };
const doctor = async (q: string) => (await new Client(h.base).req('GET', `/i/v1/doctor?${q}`)).json as { ok: boolean; checks: Check[] };
const check = (r: { checks: Check[] }, id: string) => r.checks.find((c) => c.id === id)!;

test('/llms.txt is plain text with this instance filled in (not the dashboard SPA)', async () => {
  const r = await new Client(h.base).req('GET', '/llms.txt', undefined, { accept: 'text/html,*/*' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /^text\/plain/);
  assert.match(r.text, /^# SheepTrack/);
  assert.ok(r.text.includes('/i/v1/doctor?key=pk_xxx'));
});

test('doctor: unknown key, then each failing check carries its fix until events arrive', async () => {
  const bad = await doctor('key=pk_nope');
  assert.equal(bad.ok, false);
  assert.ok(check(bad, 'key').fix);

  const fresh = await doctor(`key=${project.publicKey}`);
  assert.equal(check(fresh, 'key').ok, true);
  assert.equal(check(fresh, 'origin').ok, false, 'no allowed origin = browsers refused');
  assert.equal(check(fresh, 'events').ok, false);
  assert.ok(check(fresh, 'events').fix);

  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${project.id}`, { allowedOrigins: [SITE] })).status, 200);
  const refused = await doctor(`key=${project.publicKey}&origin=https://other.example.com`);
  assert.equal(check(refused, 'origin').ok, false);

  // Direct insert: the ingest cache still holds the project without origins for 30 s.
  await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id) VALUES ($1, $2, $3, '$pageview', now(), 'anon_1')`, [uuid7(), project.id, A.orgId]);
  const ok = await doctor(`key=${project.publicKey}`);
  assert.equal(check(ok, 'events').ok, true);
});
