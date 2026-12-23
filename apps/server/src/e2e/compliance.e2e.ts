// GDPR erasure (SEC-05), retention (SEC-06), S3 reconciliation, org export/deletion (FR-ORG-12), metering drift (NFR-20),
// backup (NFR-10), key rotation, flags oracle guard, /metrics access.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Client, signup, start, type Harness } from './harness.js';
import type { RetentionService } from '../retention/retention.service.js';
import type { ReconcileService } from '../gdpr/reconcile.service.js';
import type { MeteringService } from '../retention/metering.service.js';
import type { BackupService } from '../retention/backup.service.js';
import type { S3Service } from '../core/s3.service.js';

let h: Harness;
let s3: S3Service;
let retention: RetentionService;
let reconcile: ReconcileService;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

before(async () => {
  h = await start();
  const get = async <T>(path: string, name: string): Promise<T> => h.app.get((await import(path))[name], { strict: false });
  s3 = await get('../core/s3.service.js', 'S3Service');
  retention = await get('../retention/retention.service.js', 'RetentionService');
  reconcile = await get('../gdpr/reconcile.service.js', 'ReconcileService');
});
after(() => h?.close());

const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const count = async (table: string, where: string, params: unknown[]) => Number((await q(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).rows[0].n);
const blob = (key: string) => s3.get(key).then(() => true, () => false);

async function newOrg(label: string) {
  const o = await signup(h.base, label);
  const project = (await o.client.req('POST', '/api/v1/projects', { name: `${label}-${randomUUID()}` })).json as { id: string; publicKey: string };
  return { ...o, project };
}
type Org = Awaited<ReturnType<typeof newOrg>>;

/** A replay chunk row + its S3 object (rows are written directly: the ingestion path is covered by ingest.e2e). */
async function seedChunk(o: Org, sessionId: string, distinctId: string, createdAt = new Date(), seq = 0) {
  const key = `o/${o.orgId}/p/${o.project.id}/s/${sessionId}/${seq}.json.gz`;
  await s3.put(key, Buffer.from('{}'), 'application/json', 'gzip');
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,$3,$4,now(),now(),true) ON CONFLICT DO NOTHING`,
    [o.project.id, o.orgId, sessionId, distinctId]);
  await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, created_at) VALUES ($1,$2,$3,$4,'dom',$5,2,now(),now(),'x',$6)`,
    [o.project.id, o.orgId, sessionId, seq, key, createdAt]);
  return key;
}
async function seedEvent(o: Org, distinctId: string, ts = new Date(), sessionId: string | null = null) {
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id) VALUES ($1,$2,$3,$4,'$pageview',$5,$6)`,
    [o.project.id, o.orgId, randomUUID(), ts, distinctId, sessionId]);
}

test('GDPR: access then erasure removes every row and blob of the person and of its linked identities, nobody else', async () => {
  const A = await newOrg('gdpr');
  const B = await newOrg('gdpr-other');
  const pid = A.project.id;
  const [anon, user, other] = [`anon_${randomUUID()}`, `user_${randomUUID()}`, `other_${randomUUID()}`];
  for (const id of [anon, user, other]) {
    await q(`INSERT INTO persons (project_id, organization_id, distinct_id, first_seen, last_seen) VALUES ($1,$2,$3,now(),now())`, [pid, A.orgId, id]);
    await seedEvent(A, id);
  }
  await q(`INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1,$2,$3,$4)`, [pid, A.orgId, anon, user]);
  const cohort = (await q(`INSERT INTO cohorts (project_id, organization_id, name, kind) VALUES ($1,$2,'c','static') RETURNING id`, [pid, A.orgId])).rows[0].id;
  for (const id of [user, other]) await q(`INSERT INTO cohort_members (cohort_id, organization_id, distinct_id) VALUES ($1,$2,$3)`, [cohort, A.orgId, id]);
  const keyAnon = await seedChunk(A, `s_${randomUUID()}`, anon);
  const keyUser = await seedChunk(A, `s_${randomUUID()}`, user);
  const keyOther = await seedChunk(A, `s_${randomUUID()}`, other);
  for (const id of [user, other]) await q(`INSERT INTO share_links (organization_id, project_id, token_hash, target_kind, target_id) SELECT $1, $2, gen_random_uuid()::text, 'replay', id FROM sessions WHERE project_id = $2 AND distinct_id = $3`, [A.orgId, pid, id]);

  const base = `/api/v1/projects/${pid}/persons/${encodeURIComponent(user)}`;
  const exp = await A.client.req('GET', `${base}/export`);
  assert.equal(exp.status, 200, exp.text);
  assert.deepEqual([...exp.json.distinctIds].sort(), [anon, user].sort());
  assert.equal(exp.json.events.length, 2);
  assert.equal(exp.json.sessions.length, 2);
  assert.ok(!exp.text.includes(other));

  assert.equal((await B.client.req('DELETE', base)).status, 404, 'foreign organization');
  assert.equal((await new Client(h.base).req('DELETE', base)).status, 401);
  const r = await A.client.req('DELETE', base);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.blobs, 2);

  for (const id of [anon, user]) {
    assert.equal(await count('events', 'project_id=$1 AND distinct_id=$2', [pid, id]), 0);
    assert.equal(await count('sessions', 'project_id=$1 AND distinct_id=$2', [pid, id]), 0);
    assert.equal(await count('persons', 'project_id=$1 AND distinct_id=$2', [pid, id]), 0);
  }
  assert.equal(await count('identity_links', 'project_id=$1', [pid]), 0);
  assert.equal(await count('cohort_members', 'cohort_id=$1 AND distinct_id=$2', [cohort, user]), 0);
  assert.equal(await count('replay_chunks', 'project_id=$1 AND session_id IN (SELECT id FROM sessions WHERE distinct_id=$2)', [pid, other]), 1);
  assert.equal(await count('share_links', 'project_id=$1 AND revoked_at IS NULL', [pid]), 1, 'only the link to the other person is still open');
  assert.equal(await blob(keyAnon), false);
  assert.equal(await blob(keyUser), false);
  assert.equal(await blob(keyOther), true, 'bystander untouched');
  assert.equal(await count('events', 'project_id=$1 AND distinct_id=$2', [pid, other]), 1);
  assert.equal(await count('cohort_members', 'cohort_id=$1 AND distinct_id=$2', [cohort, other]), 1);
  const audit = (await q(`SELECT action, target, metadata FROM audit_log WHERE organization_id=$1 AND action='person.erase'`, [A.orgId])).rows;
  assert.equal(audit.length, 1);
  assert.ok(!JSON.stringify(audit).includes(user), 'the identifier is not kept in the audit log');
  await s3.deleteKeys([keyOther]);
});

test('retention: old partition dropped, shorter retentions deleted per project, replay blobs then rows purged, consent logs purged', async () => {
  const A = await newOrg('retention');
  const pid = A.project.id;
  await q(`CREATE TABLE IF NOT EXISTS events_202001 PARTITION OF events FOR VALUES FROM ('2020-01-01') TO ('2020-02-01')`);
  await q(`REVOKE ALL ON events_202001 FROM sheeptrack_app`);
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) VALUES ($1,$2,$3,'2020-01-15','old','d')`, [pid, A.orgId, randomUUID()]);

  const patch = await A.client.req('PATCH', `/api/v1/projects/${pid}`, { retentionEventsDays: 30, retentionReplayDays: 30 });
  assert.equal(patch.status, 200, patch.text);
  await seedEvent(A, 'd', ago(60));
  await seedEvent(A, 'd', ago(1));
  const oldKey = await seedChunk(A, `s_old_${randomUUID()}`, 'd', ago(40));
  const newKey = await seedChunk(A, `s_new_${randomUUID()}`, 'd', ago(1));
  await q(`INSERT INTO consent_logs (project_id, organization_id, consent_id, ts, policy_version, choices, source) VALUES ($1,$2,'c',$3,1,'{}','banner'), ($1,$2,'c',now(),1,'{}','banner')`, [pid, A.orgId, ago(500)]);

  await retention.runAll();

  assert.equal((await q(`SELECT to_regclass('events_202001') AS t`)).rows[0].t, null, 'partition dropped');
  assert.equal(await count('events', `project_id=$1 AND name='$pageview'`, [pid]), 1, 'only the recent event is left (per-project DELETE)');
  assert.equal(await count('replay_chunks', 'project_id=$1', [pid]), 1);
  assert.equal(await blob(oldKey), false);
  assert.equal(await blob(newKey), true);
  assert.equal(await count('sessions', `project_id=$1 AND has_replay`, [pid]), 1);
  assert.equal(await count('consent_logs', 'project_id=$1', [pid]), 1);
  assert.equal(Number((await q(`SELECT count(*)::int n FROM pg_inherits WHERE inhparent='events'::regclass AND inhrelid::regclass::text = 'events_default'`)).rows[0].n), 1, 'default partition kept');
  await s3.deleteKeys([newKey]);
});

test('reconciliation: blobs without row and rows without blob are removed, in-flight objects are spared', async () => {
  const A = await newOrg('reconcile');
  const sid = `s_${randomUUID()}`;
  const withBoth = await seedChunk(A, sid, 'd', ago(2), 0);
  const rowOnly = await seedChunk(A, sid, 'd', ago(2), 1);
  await s3.deleteKeys([rowOnly]);
  const blobOnly = `o/${A.orgId}/p/${A.project.id}/s/${sid}/9.json.gz`;
  await s3.put(blobOnly, Buffer.from('{}'), 'application/json');
  const ghost = `o/${randomUUID()}/p/${randomUUID()}/s/x/0.json.gz`;
  await s3.put(ghost, Buffer.from('{}'), 'application/json');

  // Fresh objects of an existing project are left alone (ingestion may still be committing the row); a deleted project loses its prefix at once.
  await reconcile.run();
  assert.equal(await blob(blobOnly), true);
  assert.equal(await blob(ghost), false);
  // ...and cleaned once older than a day (clock moved forward).
  const r = await reconcile.run(new Date(Date.now() + 2 * DAY));
  assert.ok(r.orphanBlobs >= 1 && r.orphanRows >= 1, JSON.stringify(r));
  assert.equal(await blob(blobOnly), false);
  assert.equal(await blob(withBoth), true);
  assert.equal(await count('replay_chunks', 'project_id=$1', [A.project.id]), 1);
  await s3.deleteKeys([withBoth]);
});

test('putStream: a 12 MiB body goes up as a real multipart upload and reads back identical (streamed)', async () => {
  const key = `exports/${randomUUID()}/stream.bin`;
  const hash = createHash('sha256');
  async function* body() { for (let i = 0; i < 192; i++) { const c = randomBytes(64 * 1024); hash.update(c); yield c; } }
  assert.equal(await s3.putStream(key, body(), 'application/octet-stream', 5 * 1024 * 1024), 12 * 1024 * 1024);
  const { body: back, size } = await s3.getStream(key);
  const check = createHash('sha256');
  for await (const c of back) check.update(c);
  assert.equal(size, 12 * 1024 * 1024);
  assert.equal(check.digest('hex'), hash.digest('hex'));
  await s3.deleteKeys([key]);
});

test('reconciliation over several pages and key orders (seq 2 sorts after 10 as a string, pages of 50): only the real orphans go', async () => {
  const A = await newOrg('reconcile-pages');
  const sid = `s_${randomUUID()}`;
  const N = 130;
  reconcile.batch = 50; // several pages without thousands of (slow) S3 deletions
  const key = (i: number) => `o/${A.orgId}/p/${A.project.id}/s/${sid}/${i}.json.gz`;
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1,$2,$3,'d',now(),now(),true)`, [A.project.id, A.orgId, sid]);
  await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, created_at)
    SELECT $1::uuid, $2::uuid, $3, i, 'dom', 'o/' || $2 || '/p/' || $1 || '/s/' || $3 || '/' || i || '.json.gz', 2, now(), now(), 'x', now() - interval '3 days' FROM generate_series(0, $4::int - 1) i`,
    [A.project.id, A.orgId, sid, N]);
  const rowOnly = new Set([3, 70, 129]);
  const blobOnly = [N + 1, N + 2, N + 20];
  const toPut = [...Array.from({ length: N }, (_v, i) => i).filter((i) => !rowOnly.has(i)), ...blobOnly];
  for (let i = 0; i < toPut.length; i += 50) await Promise.all(toPut.slice(i, i + 50).map((n) => s3.put(key(n), Buffer.from('{}'), 'application/json')));

  const r = await reconcile.run(new Date(Date.now() + 2 * DAY)).finally(() => { reconcile.batch = 1000; });
  assert.ok(r.orphanBlobs >= 3 && r.orphanRows >= 3, JSON.stringify(r));
  assert.equal(await count('replay_chunks', 'project_id=$1', [A.project.id]), N - rowOnly.size);
  const left: string[] = [];
  for await (const o of s3.list(`o/${A.orgId}/p/${A.project.id}/`)) left.push(o.key);
  assert.equal(left.length, N - rowOnly.size);
  assert.ok(!blobOnly.some((n) => left.includes(key(n))) && !rowOnly.has(-1));
  const rows = (await q(`SELECT s3_key FROM replay_chunks WHERE project_id=$1`, [A.project.id])).rows.map((x) => x.s3_key).sort();
  assert.deepEqual(rows, [...left].sort());
  await s3.deleteKeys(left);
});

test('organization export with more events than one batch: complete archive, same layout', async () => {
  const A = await newOrg('exportbatch');
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - (i || ' seconds')::interval, '$pageview', 'd' || i FROM generate_series(1, 1300) i`, [A.project.id, A.orgId]);
  const exp = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/export`);
  assert.equal(exp.status, 201, exp.text);
  assert.equal(exp.json.tables.events, 1300);
  assert.equal(exp.json.eventsTruncated, false);
  const dl = await fetch(`${h.base}/api/v1/organizations/${A.orgId}/exports/${exp.json.id}`, { headers: { cookie: [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(dl.status, 200);
  assert.equal(Number(dl.headers.get('content-length')), exp.json.bytes);
  const archive = JSON.parse(gunzipSync(Buffer.from(await dl.arrayBuffer())).toString());
  assert.deepEqual(Object.keys(archive), ['exportedAt', 'format', 'organization', 'members', 'projects', 'apiKeys', 'tables', 'eventsTruncated', 'blobs']);
  assert.equal(archive.tables.events.length, 1300);
  assert.equal(new Set(archive.tables.events.map((e: { id: string }) => e.id)).size, 1300);
  const ts = archive.tables.events.map((e: { ts: string }) => Date.parse(e.ts));
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b), 'events ordered by ts');
});

const cookie = (c: Client) => [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
async function downloadArchive(o: Org, id: string) {
  const dl = await fetch(`${h.base}/api/v1/organizations/${o.orgId}/exports/${id}`, { headers: { cookie: cookie(o.client) } });
  assert.equal(dl.status, 200);
  return JSON.parse(gunzipSync(Buffer.from(await dl.arrayBuffer())).toString());
}

test('organization export: rows past their project retention are left out, across several projects and pages, nothing twice or lost', async () => {
  const A = await newOrg('exportret');
  const other = (await A.client.req('POST', '/api/v1/projects', { name: `second-${randomUUID()}` })).json as { id: string };
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${A.project.id}`, { retentionEventsDays: 30, retentionReplayDays: 10 })).status, 200);
  const both = [A.project.id, other.id];
  // 700 events per project: 500 recent (one page is 500), 200 past the retention of the first project only (the second keeps 395 days).
  for (const pid of both) {
    await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - (i || ' minutes')::interval, 'recent', 'd' FROM generate_series(1, 500) i`, [pid, A.orgId]);
    await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - interval '60 days' - (i || ' minutes')::interval, 'old', 'd' FROM generate_series(1, 200) i`, [pid, A.orgId]);
  }
  // Sessions: one old (past events AND replay retention), one only past the replay retention, one recent; each with a summary and a comment.
  const sess = async (id: string, endedDaysAgo: number, chunkDaysAgo: number[]) => {
    await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at) VALUES ($1,$2,$3,'d',$4,$4)`, [A.project.id, A.orgId, id, ago(endedDaysAgo)]);
    await q(`INSERT INTO replay_ai_summaries (project_id, organization_id, session_id, summary, intent, outcome, model) VALUES ($1,$2,$3,'s','i','unclear','m')`, [A.project.id, A.orgId, id]);
    await q(`INSERT INTO session_comments (project_id, organization_id, session_id, offset_ms, text) VALUES ($1,$2,$3,0,'c')`, [A.project.id, A.orgId, id]);
    for (const [seq, d] of chunkDaysAgo.entries()) {
      await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, created_at) VALUES ($1,$2,$3,$4,'dom','k',1,now(),now(),'x',$5)`, [A.project.id, A.orgId, id, seq, ago(d)]);
    }
  };
  await sess('s_old', 100, [100]);
  await sess('s_replay_only', 20, [20]);
  await sess('s_recent', 1, [1]);
  await sess('s_straddle', 1, [20, 1]); // a session is kept whole while one chunk is inside the retention, as the purge does
  await q(`INSERT INTO heatmap_aggregates (project_id, organization_id, url_pattern, day, kind, x, y, count) VALUES ($1,$2,'/a',$3,'click',1,1,1), ($1,$2,'/a',$4,'click',2,2,1)`, [A.project.id, A.orgId, ago(100), ago(1)]);
  await q(`INSERT INTO consent_logs (project_id, organization_id, consent_id, ts, policy_version, choices, source) VALUES ($1,$2,'c',$3,1,'{}','banner'), ($1,$2,'c',now(),1,'{}','banner')`, [A.project.id, A.orgId, ago(500)]);

  const exp = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/export`);
  assert.equal(exp.status, 201, exp.text);
  const archive = await downloadArchive(A, exp.json.id);
  const ev = archive.tables.events as { id: string; project_id: string; name: string }[];
  const by = (pid: string, name: string) => ev.filter((e) => e.project_id === pid && e.name === name).length;
  assert.equal(by(A.project.id, 'recent'), 500);
  assert.equal(by(A.project.id, 'old'), 0, 'past the 30 day retention');
  assert.equal(by(other.id, 'recent'), 500);
  assert.equal(by(other.id, 'old'), 200, 'the other project keeps 395 days');
  assert.equal(new Set(ev.map((e) => e.id)).size, ev.length, 'no row twice across pages');
  assert.equal(exp.json.tables.events, ev.length);
  const ids = (name: string) => archive.tables[name].map((r: { id?: string; session_id?: string }) => r.id ?? r.session_id).sort();
  assert.deepEqual(archive.tables.sessions.map((s: { id: string }) => s.id).sort(), ['s_recent', 's_replay_only', 's_straddle']);
  assert.deepEqual(ids('replay_ai_summaries'), ['s_recent', 's_replay_only', 's_straddle']);
  assert.equal(archive.tables.session_comments.length, 3);
  assert.deepEqual(archive.tables.replay_chunks.map((c: { session_id: string; seq: number }) => `${c.session_id}/${c.seq}`).sort(), ['s_recent/0', 's_straddle/0', 's_straddle/1']);
  assert.equal(archive.tables.heatmap_aggregates.length, 1);
  assert.equal(archive.tables.consent_logs.length, 1);
});

test('exports: page boundaries (exactly one page, exactly two, one over) lose and repeat nothing', async () => {
  for (const n of [500, 1000, 501]) {
    const A = await newOrg(`boundary${n}`);
    await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) SELECT $1::uuid, $2::uuid, gen_random_uuid(), '2026-01-01'::timestamptz, 'tie', 'd' FROM generate_series(1, $3::int) i`, [A.project.id, A.orgId, n]); // same ts: the id breaks the ties
    const org = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/export`);
    assert.equal(org.status, 201, org.text);
    const archive = await downloadArchive(A, org.json.id);
    assert.equal(archive.tables.events.length, n);
    assert.equal(new Set(archive.tables.events.map((e: { id: string }) => e.id)).size, n);
    const person = await A.client.req('GET', `/api/v1/projects/${A.project.id}/persons/d/export`);
    assert.equal(person.json.events.length, n);
    assert.equal(new Set(person.json.events.map((e: { id: string }) => e.id)).size, n);
  }
});

test('organization export: an organization without data, and another organization\'s rows never leak in', async () => {
  const A = await newOrg('exportempty');
  const B = await newOrg('exportother');
  await seedEvent(B, 'someone-else');
  const exp = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/export`);
  assert.equal(exp.status, 201, exp.text);
  const archive = await downloadArchive(A, exp.json.id);
  assert.equal(archive.tables.events.length, 0);
  assert.ok(!JSON.stringify(archive).includes('someone-else'));
});

test('person export: streamed in pages, complete (sessions, chunks, summaries, comments, events) and erasure removes all of it', async () => {
  const A = await newOrg('personexp');
  const pid = A.project.id;
  const [anon, user] = [`anon_${randomUUID()}`, `user_${randomUUID()}`];
  await q(`INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1,$2,$3,$4)`, [pid, A.orgId, anon, user]);
  // 1100 events (three pages), 520 sessions (two pages), spread over both identities.
  await q(`INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id) SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - (i || ' seconds')::interval, 'e', CASE WHEN i % 2 = 0 THEN $3 ELSE $4 END FROM generate_series(1, 1100) i`, [pid, A.orgId, anon, user]);
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at) SELECT $1::uuid, $2::uuid, 's' || i, CASE WHEN i % 2 = 0 THEN $3 ELSE $4 END, now() - (i || ' seconds')::interval, now() FROM generate_series(1, 520) i`, [pid, A.orgId, anon, user]);
  await q(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256) SELECT $1::uuid, $2::uuid, 's' || i, 0, 'dom', 'none/' || i, 1, now(), now(), 'x' FROM generate_series(1, 520) i`, [pid, A.orgId]);
  await q(`INSERT INTO replay_ai_summaries (project_id, organization_id, session_id, summary, intent, outcome, model) VALUES ($1,$2,'s1','sum','i','unclear','m')`, [pid, A.orgId]);
  await q(`INSERT INTO session_comments (project_id, organization_id, session_id, offset_ms, text) VALUES ($1,$2,'s2','5','a comment')`, [pid, A.orgId]);
  await seedEvent(A, `bystander_${randomUUID()}`);

  const base = `/api/v1/projects/${pid}/persons/${encodeURIComponent(user)}`;
  const exp = await A.client.req('GET', `${base}/export`);
  assert.equal(exp.status, 200, exp.text);
  assert.match(exp.headers.get('content-type') ?? '', /json/);
  const d = exp.json;
  assert.equal(d.events.length, 1100);
  assert.equal(new Set(d.events.map((e: { id: string }) => e.id)).size, 1100);
  const ts = d.events.map((e: { ts: string }) => Date.parse(e.ts));
  assert.deepEqual(ts, [...ts].sort((a: number, b: number) => a - b), 'events ordered by time');
  assert.equal(d.sessions.length, 520);
  assert.equal(d.replayChunks.length, 520);
  assert.equal(d.replayAiSummaries.length, 1);
  assert.equal(d.sessionComments.length, 1);
  assert.equal(d.sessionComments[0].text, 'a comment');
  assert.equal(d.eventsTruncated, false);
  assert.deepEqual([...d.distinctIds].sort(), [anon, user].sort());
  assert.ok(!exp.text.includes('bystander_'));

  const r = await A.client.req('DELETE', base);
  assert.equal(r.status, 200, r.text);
  for (const table of ['sessions', 'replay_chunks', 'replay_ai_summaries', 'session_comments']) assert.equal(await count(table, 'project_id=$1', [pid]), 0, table);
  assert.equal(await count('events', 'project_id=$1', [pid]), 1, 'only the bystander is left');
  const again = await A.client.req('GET', `${base}/export`);
  assert.equal(again.json.events.length, 0);
  assert.equal(again.json.sessions.length, 0);
});

test('project deletion removes its S3 prefix', async () => {
  const A = await newOrg('projdel');
  const key = await seedChunk(A, `s_${randomUUID()}`, 'd');
  const r = await A.client.req('DELETE', `/api/v1/projects/${A.project.id}`);
  assert.equal(r.status, 204);
  assert.equal(await blob(key), false);
});

test('organization export, then deletion only after the grace period (rows and blobs)', async () => {
  const A = await newOrg('orgdel');
  const key = await seedChunk(A, `s_${randomUUID()}`, 'd');
  await seedEvent(A, 'd');
  const orgPath = `/api/v1/organizations/${A.orgId}`;

  const exp = await A.client.req('POST', `${orgPath}/export`);
  assert.equal(exp.status, 201, exp.text);
  assert.equal(exp.json.blobs, 1);
  const dl = await fetch(`${h.base}${orgPath}/exports/${exp.json.id}`, { headers: { cookie: [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(dl.status, 200);
  const archive = JSON.parse(gunzipSync(Buffer.from(await dl.arrayBuffer())).toString());
  assert.deepEqual(archive.blobs.map((b: { key: string }) => b.key), [key]);
  assert.equal(archive.tables.events.length, 1);
  assert.equal(archive.projects[0].id, A.project.id);
  assert.ok(!JSON.stringify(archive).includes('key_hash'), 'no secrets in the archive');

  const listed = await A.client.req('GET', `${orgPath}/exports`);
  assert.deepEqual(listed.json.map((x: { id: string; bytes: number }) => [x.id, x.bytes]), [[exp.json.id, exp.json.bytes]]);
  assert.ok(Math.abs(Date.now() - Date.parse(listed.json[0].createdAt)) < 300_000);
  const stranger = await newOrg('orgdel-stranger');
  assert.deepEqual((await stranger.client.req('GET', `/api/v1/organizations/${stranger.orgId}/exports`)).json, [], 'only its own archives');
  assert.ok([403, 404].includes((await stranger.client.req('GET', `${orgPath}/exports`)).status));
  const status = (await A.client.req('GET', `${orgPath}/deletion`)).json;
  assert.deepEqual([status.pending, typeof status.graceDays], [false, 'number']);

  const req = await A.client.req('POST', `${orgPath}/deletion`, { graceDays: 1 });
  assert.equal(req.status, 200, req.text);
  assert.equal((await A.client.req('GET', `${orgPath}/deletion`)).json.pending, true);
  assert.equal(await retention.deleteDueOrganizations(), 0, 'grace period running');
  assert.equal(await count('organizations', 'id=$1', [A.orgId]), 1);

  const cancel = await A.client.req('DELETE', `${orgPath}/deletion`);
  assert.equal(cancel.status, 204);
  await A.client.req('POST', `${orgPath}/deletion`, { graceDays: 1 });
  await q(`UPDATE organizations SET deletion_scheduled_at = now() - interval '1 minute' WHERE id=$1`, [A.orgId]);
  assert.equal(await retention.deleteDueOrganizations(), 1);

  assert.equal(await count('organizations', 'id=$1', [A.orgId]), 0);
  assert.equal(await count('projects', 'organization_id=$1', [A.orgId]), 0);
  assert.equal(await count('events', 'organization_id=$1', [A.orgId]), 0);
  assert.equal(await count('replay_chunks', 'organization_id=$1', [A.orgId]), 0);
  assert.equal(await blob(key), false);
  assert.equal(await blob(`exports/${A.orgId}/${exp.json.id}.json.gz`), false);
});

test('metering reconciliation flags a counter that drifts more than 1%', async () => {
  const A = await newOrg('metering');
  await seedEvent(A, 'd');
  await seedEvent(A, 'd');
  const period = new Date().toISOString().slice(0, 7);
  await q(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1,$2,'events',2), ($1,$2,'replay_bytes',999)`, [A.orgId, period]);
  const metering: MeteringService = h.app.get((await import('../retention/metering.service.js')).MeteringService, { strict: false });
  const drifts = (await metering.run()).filter((d) => d.org === A.orgId);
  assert.deepEqual(drifts.map((d) => d.metric), ['replay_bytes'], 'events match, replay_bytes does not');
  const prom = await (await fetch(`${h.base}/metrics`)).text();
  assert.match(prom, /sheeptrack_usage_drift_organizations [1-9]/);
});

/** Day 1 of the current UTC month, and a run date for which day 1 is a closed day (the real "now", or tomorrow when today is day 1). */
const monthDay1 = () => { const n = new Date(); return { day1: new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1, 1)), runAt: n.getUTCDate() === 1 ? new Date(n.getTime() + DAY) : n }; };
const seedEventAt = (o: Org, at: Date) => q(`INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id) VALUES ($1,$2,$3,$4,$4,'$pageview','d')`, [o.project.id, o.orgId, randomUUID(), at]);
const dailyOf = async (o: Org) => ((await o.client.req('GET', `/api/v1/organizations/${o.orgId}/usage`)).json.daily as Array<Record<string, number | string>>);

test('metering is incremental: closed days are rolled up once, the daily series reads the rollup', async () => {
  const A = await newOrg('metering-inc');
  const { day1, runAt } = monthDay1();
  await seedEventAt(A, day1); await seedEventAt(A, new Date(day1.getTime() + 60_000));
  const metering: MeteringService = h.app.get((await import('../retention/metering.service.js')).MeteringService, { strict: false });
  assert.equal((await dailyOf(A))[0].events, 2, 'before any run the series is computed live');
  assert.equal((await q(`SELECT count(*)::int AS n FROM org_metering_state WHERE organization_id=$1`, [A.orgId])).rows[0].n, 0);

  await metering.run(runAt);
  const rolled = await q(`SELECT metric, value::int AS value FROM org_usage_daily WHERE organization_id=$1 AND day=$2::date`, [A.orgId, day1.toISOString().slice(0, 10)]);
  assert.deepEqual(rolled.rows, [{ metric: 'events', value: 2 }]);
  const state = (await q(`SELECT rolled_through::text AS d FROM org_metering_state WHERE organization_id=$1`, [A.orgId])).rows[0].d;
  assert.equal(state, new Date(Date.UTC(runAt.getUTCFullYear(), runAt.getUTCMonth(), runAt.getUTCDate() - 1)).toISOString().slice(0, 10));

  // A row that shows up for a rolled day is not read again: the second run starts after the watermark.
  await seedEventAt(A, new Date(day1.getTime() + 120_000));
  await metering.run(runAt);
  assert.equal((await q(`SELECT value::int AS value FROM org_usage_daily WHERE organization_id=$1 AND metric='events' AND day=$2::date`, [A.orgId, day1.toISOString().slice(0, 10)])).rows[0].value, 2);
  assert.equal((await dailyOf(A))[0].events, 2, 'closed day served from the rollup');
});

test('metering: one failing organization does not stop the others and is retried by the next run', async () => {
  const A = await newOrg('metering-fail');
  const B = await newOrg('metering-ok');
  const { day1, runAt } = monthDay1();
  await seedEventAt(A, day1); await seedEventAt(B, day1);
  const metering: MeteringService = h.app.get((await import('../retention/metering.service.js')).MeteringService, { strict: false });
  const prisma = h.app.get((await import('../core/prisma.service.js')).PrismaService, { strict: false });
  const real = prisma.withOrg.bind(prisma);
  (prisma as { withOrg: unknown }).withOrg = (orgId: string, fn: never) => orgId === A.orgId ? Promise.reject(new Error('boom')) : real(orgId, fn);
  try { await metering.run(runAt); } finally { (prisma as { withOrg: unknown }).withOrg = real; }
  const states = async (o: Org) => (await q(`SELECT 1 FROM org_metering_state WHERE organization_id=$1`, [o.orgId])).rowCount;
  assert.equal(await states(B), 1, 'the healthy organization was processed');
  assert.equal(await states(A), 0, 'the failing one keeps no watermark');
  assert.match(await (await fetch(`${h.base}/metrics`)).text(), /sheeptrack_metering_failed_organizations [1-9]/);
  await metering.run(runAt);
  assert.equal(await states(A), 1, 'retried by the next run');
  assert.equal((await q(`SELECT value::int AS value FROM org_usage_daily WHERE organization_id=$1 AND metric='events'`, [A.orgId])).rows[0].value, 1);
});

test('daily usage: flag evaluations are counted per day', async () => {
  const A = await newOrg('daily-flags');
  const usage = h.app.get((await import('../core/usage.service.js')).UsageService, { strict: false });
  usage.add(A.orgId, 'flag_evaluations', 3); usage.add(A.orgId, 'flag_evaluations', 2);
  await usage.flush();
  const daily = await dailyOf(A);
  assert.equal(daily.at(-1)!.flag_evaluations, 5);
  assert.equal(daily.reduce((n, d) => n + Number(d.flag_evaluations), 0), 5);
  await usage.flush(); // nothing pending: no double count
  assert.equal((await dailyOf(A)).at(-1)!.flag_evaluations, 5);
});

test('backup: pg_dump lands in S3 backups/ and old dumps are pruned', async () => {
  const backup: BackupService = h.app.get((await import('../retention/backup.service.js')).BackupService, { strict: false });
  const r = await backup.run();
  assert.ok(r && r.bytes > 1000, JSON.stringify(r));
  assert.equal((await s3.get(r.key)).subarray(0, 5).toString(), 'PGDMP');
  assert.equal(await backup.prune(new Date(Date.now() + 15 * DAY)) >= 1, true);
  assert.equal(await blob(r.key), false);
});

test('backup: with a separate store the dump and the pruning stay in that bucket, the live bucket is untouched', async () => {
  const { S3Store } = await import('../core/s3.service.js');
  const { BackupService } = await import('../retention/backup.service.js');
  const { MetricsService } = await import('../core/metrics.service.js');
  const { CreateBucketCommand } = await import('@aws-sdk/client-s3');
  const dumps = new S3Store({ ...(await import('../config.js')).config.s3, bucket: `${s3.bucket}-dumps-${randomUUID().slice(0, 8)}` });
  await dumps.client.send(new CreateBucketCommand({ Bucket: dumps.bucket }));
  const backup = new BackupService(s3, new MetricsService());
  (backup as unknown as { store: unknown }).store = dumps; // what BACKUP_S3_BUCKET sets up at construction
  const r = await backup.run();
  assert.ok(r && r.bytes > 1000, JSON.stringify(r));
  assert.equal((await dumps.get(r.key)).subarray(0, 5).toString(), 'PGDMP');
  assert.equal(await blob(r.key), false, 'the dump must not be in the live bucket');
  assert.equal(await backup.prune(new Date(Date.now() + 15 * DAY)) >= 1, true);
  assert.equal(await dumps.get(r.key).then(() => true, () => false), false);
});

test('public key rotation: old key works during the overlap only', async () => {
  const A = await newOrg('rotate');
  const sdk = new Client(h.base);
  const probe = (key: string) => sdk.req('POST', '/i/v1/flags', { api_key: key, distinct_id: `d_${randomUUID()}` });

  const oldKey = A.project.publicKey;
  const rot = await A.client.req('POST', `/api/v1/projects/${A.project.id}/rotate-public-key`, { overlapDays: 7 });
  assert.equal(rot.status, 200, rot.text);
  assert.notEqual(rot.json.publicKey, oldKey);
  assert.equal((await probe(rot.json.publicKey)).status, 200);
  assert.equal((await probe(oldKey)).status, 200, 'overlap');

  const B = await newOrg('rotate-expired');
  const rot2 = await B.client.req('POST', `/api/v1/projects/${B.project.id}/rotate-public-key`, { overlapDays: 7 });
  await q(`UPDATE projects SET previous_key_expires_at = now() - interval '1 second' WHERE id=$1`, [B.project.id]);
  assert.equal((await probe(B.project.publicKey)).status, 401, 'overlap over');
  assert.equal((await probe(rot2.json.publicKey)).status, 200);

  const C = await newOrg('rotate-now');
  await C.client.req('POST', `/api/v1/projects/${C.project.id}/rotate-public-key`, { overlapDays: 0 });
  assert.equal((await probe(C.project.publicKey)).status, 401);
});

test('GDPR person search: by distinct_id or email-like trait, literal wildcards, limit, admin only, tenant isolated', async () => {
  const A = await newOrg('gdpr-search');
  const B = await newOrg('gdpr-search-other');
  const pid = A.project.id;
  const add = (id: string, traits: object, lastSeenDaysAgo: number) =>
    q(`INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen) VALUES ($1,$2,$3,$4::jsonb,now(),$5)`, [pid, A.orgId, id, JSON.stringify(traits), ago(lastSeenDaysAgo)]);
  await add('ada_1', { email: 'Ada@Example.com' }, 1);
  await add('bob_2', { work_email: 'bob@corp.test', plan: 'ada' }, 2);
  await add('100%_user', {}, 3);
  await add('100xuser', {}, 4);
  await add('weird', { traits_list: [1] }, 5);
  await q(`INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen) VALUES ($1,$2,'foreign_ada',$3::jsonb,now(),now())`, [B.project.id, B.orgId, JSON.stringify({ email: 'ada@other.test' })]);
  const base = `/api/v1/projects/${pid}/persons`;
  const find = async (text: string) => (await A.client.req('GET', `${base}?q=${encodeURIComponent(text)}`)).json;

  const byEmail = await find('ada@example');
  assert.deepEqual(byEmail.items.map((i: { distinctId: string }) => i.distinctId), ['ada_1']);
  assert.equal(byEmail.items[0].email, 'Ada@Example.com');
  assert.equal(byEmail.truncated, false);
  assert.deepEqual((await find('BOB')).items.map((i: { distinctId: string }) => i.distinctId), ['bob_2'], 'case-insensitive; a non-email trait named plan is not searched');
  assert.deepEqual((await find('bob@corp')).items.map((i: { distinctId: string }) => i.distinctId), ['bob_2'], 'any trait whose name contains mail');
  assert.deepEqual((await find('0%')).items.map((i: { distinctId: string }) => i.distinctId), ['100%_user'], 'percent is literal');
  assert.deepEqual((await find('0_u')).items.map((i: { distinctId: string }) => i.distinctId), [], 'underscore is literal: 100xuser does not match 0_u');
  assert.deepEqual((await find('ada')).items.map((i: { distinctId: string }) => i.distinctId), ['ada_1'], 'other project is not searched');
  assert.deepEqual((await find('nobody')).items, []);

  assert.equal((await A.client.req('GET', base)).status, 400, 'q is required');
  assert.equal((await A.client.req('GET', `${base}?q=a`)).status, 400, 'one character is too short');
  assert.equal((await A.client.req('GET', `${base}?q=${'a'.repeat(200)}`)).status, 200, '200 characters');
  assert.equal((await A.client.req('GET', `${base}?q=${'a'.repeat(201)}`)).status, 400, '201 characters');
  assert.equal((await B.client.req('GET', `${base}?q=ada`)).status, 404, 'foreign organization');
  assert.equal((await new Client(h.base).req('GET', `${base}?q=ada`)).status, 401);

  const many = `many_${randomUUID().slice(0, 6)}`;
  for (let i = 0; i < 21; i++) await add(`${many}_${String(i).padStart(2, '0')}`, {}, 10 + i);
  const r = await find(many);
  assert.equal(r.items.length, 20, '20 is the cap');
  assert.equal(r.truncated, true);
  assert.equal(r.items[0].distinctId, `${many}_00`, 'most recently seen first');
  assert.equal((await find(`${many}_0`)).truncated, false, '10 matches, not truncated');
});

test('public key: ending the overlap now revokes the previous key at once; no overlap running is a no-op; admin only', async () => {
  const A = await newOrg('drop-prev');
  const B = await newOrg('drop-prev-other');
  const sdk = new Client(h.base);
  const probe = (key: string) => sdk.req('POST', '/i/v1/flags', { api_key: key, distinct_id: `d_${randomUUID()}` });
  const url = `/api/v1/projects/${A.project.id}/previous-public-key`;

  assert.equal((await A.client.req('DELETE', url)).status, 204, 'nothing to drop: still fine');
  const oldKey = A.project.publicKey;
  const rot = await A.client.req('POST', `/api/v1/projects/${A.project.id}/rotate-public-key`, { overlapDays: 30 });
  assert.equal(rot.status, 200, rot.text);
  assert.equal((await probe(oldKey)).status, 200, 'warms the key cache: the drop must clear it');

  assert.equal((await B.client.req('DELETE', url)).status, 404, 'foreign organization');
  assert.equal((await new Client(h.base).req('DELETE', url)).status, 401);
  assert.equal((await A.client.req('DELETE', url)).status, 204);
  assert.equal((await probe(oldKey)).status, 401, 'previous key revoked at once');
  assert.equal((await probe(rot.json.publicKey)).status, 200, 'current key untouched');
  const row = (await q('SELECT previous_public_key, previous_key_expires_at FROM projects WHERE id=$1', [A.project.id])).rows[0];
  assert.equal(row.previous_public_key, null);
  assert.equal(row.previous_key_expires_at, null);
  assert.equal(await count('audit_log', `organization_id=$1 AND action='project.public_key.drop_previous'`, [A.orgId]), 1);
  assert.equal((await A.client.req('DELETE', url)).status, 204, 'a second call is a no-op');
  assert.equal(await count('audit_log', `organization_id=$1 AND action='project.public_key.drop_previous'`, [A.orgId]), 1, 'and is not audited again');
});

test('POST /i/v1/flags: only active flags, dedicated throttle on probing', async () => {
  const A = await newOrg('flags');
  const mk = (key: string, active: boolean) => q(`INSERT INTO feature_flags (project_id, organization_id, key, environment, active, rollout_percent, filters) VALUES ($1,$2,$3,'prod',$4,100,'[]')`, [A.project.id, A.orgId, key, active]);
  await mk('on', true);
  await mk('off', false);
  const ghostCohort = randomUUID();
  await q(`INSERT INTO feature_flags (project_id, organization_id, key, environment, active, rollout_percent, filters) VALUES ($1,$2,'ghost','prod',true,100,$3)`,
    [A.project.id, A.orgId, JSON.stringify([{ conditions: [{ property: '$cohort', operator: 'in', value: ghostCohort }] }])]);
  const sdk = new Client(h.base);
  const call = (d: string) => sdk.req('POST', '/i/v1/flags', { api_key: A.project.publicKey, distinct_id: d });
  const r = await call('someone');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.flags).sort(), ['ghost', 'on']);
  assert.ok(!('off' in r.json.flags));
  assert.ok(!r.text.includes(ghostCohort));
  // A cohort that does not exist answers like an empty one.
  assert.equal(JSON.stringify(r.json.flags.ghost), JSON.stringify((await call('someone-else')).json.flags.ghost));

  const codes: number[] = [];
  for (let i = 0; i < 15; i++) codes.push((await call('victim')).status);
  assert.ok(codes.includes(429), `probing one id is throttled: ${codes}`);
});

test('/metrics: internal network only (no token), Bearer when METRICS_TOKEN is set', async () => {
  assert.equal((await fetch(`${h.base}/metrics`)).status, 200, 'direct loopback');
  assert.equal((await fetch(`${h.base}/metrics`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 404, 'came through the proxy');
});

test('exempt measurement keeps events 760 days at most: turning it on above that is refused, a longer change too, a longer saved one is kept as it is', async () => {
  const A = await newOrg('exempt-retention');
  const pid = A.project.id, patch = (days: number) => A.client.req('PATCH', `/api/v1/projects/${pid}`, { retentionEventsDays: days });
  const saved = async () => (await q('SELECT retention_events_days d FROM projects WHERE id = $1', [pid])).rows[0].d;
  // The longest retention of the instance decides which partitions go: the project must not keep 3650 days for the next tests.
  try {
    // Exempt measurement off (the default banner): any duration up to 3650.
    assert.equal((await patch(3650)).status, 200);
    // Turned on while the project keeps more than 760 days: refused, and nothing is shortened behind the owner's back.
    const publish = () => A.client.req('POST', `/api/v1/projects/${pid}/consent/publish`, {});
    assert.equal((await A.client.req('PUT', `/api/v1/projects/${pid}/consent`, { settings: { exempt_analytics: true } })).status, 200);
    const early = await publish();
    assert.equal(early.status, 400);
    assert.match(early.json.message, /3650 days.*760 at most/);
    assert.equal((await patch(761)).status, 200);
    assert.equal((await publish()).status, 400, 'just above the limit');
    assert.equal((await patch(760)).status, 200);
    assert.equal((await publish()).status, 200, 'at the limit');
    // A longer duration saved before the rule existed: kept, and the banner can still be edited.
    await q('UPDATE projects SET retention_events_days = 3650 WHERE id = $1', [pid]);
    assert.equal((await A.client.req('PUT', `/api/v1/projects/${pid}/consent`, { settings: { validity_days: 200 } })).status, 200);
    assert.equal((await publish()).status, 200, 'already on');
    assert.equal(await saved(), 3650);
    assert.equal((await patch(3650)).status, 200, 'the same value sent again (a form saving every field) goes through');
    assert.equal((await patch(1000)).status, 200, 'shorter, even if still above the limit');
    const refused = await patch(1001);
    assert.equal(refused.status, 400);
    assert.match(refused.json.message, /exempt measurement is on/);
    assert.equal(await saved(), 1000);
    assert.equal((await patch(760)).status, 200);
    assert.equal((await patch(761)).status, 400, 'just above the limit');
    assert.equal((await patch(760)).status, 200);
    assert.equal((await patch(1)).status, 200);
    assert.equal((await patch(760)).status, 200, 'back up to the limit');
    // Switched off again: the limit goes with it.
    assert.equal((await A.client.req('PUT', `/api/v1/projects/${pid}/consent`, { settings: { exempt_analytics: false } })).status, 200);
    assert.equal((await A.client.req('POST', `/api/v1/projects/${pid}/consent/publish`, {})).status, 200);
    assert.equal((await patch(3650)).status, 200);
  } finally {
    await q('UPDATE projects SET retention_events_days = 395 WHERE id = $1', [pid]);
  }
});

test('retention: invitations go 30 days after they expired, operator audit entries after a year (and the app role cannot cut it shorter)', async () => {
  const A = await newOrg('purge-invites');
  const inv = async (expiredDaysAgo: number, accepted = false) => (await q(`INSERT INTO invitations (organization_id, email, role, token_hash, expires_at, accepted_at)
    VALUES ($1, $2, 'member', $3, $4, $5) RETURNING id`, [A.orgId, `x-${randomUUID()}@example.com`, randomUUID(), ago(expiredDaysAgo), accepted ? ago(expiredDaysAgo + 5) : null])).rows[0].id as string;
  const old = await inv(31), oldAccepted = await inv(40, true), recent = await inv(29), pending = await inv(-5);
  await retention.purgeInvitations();
  const left = (await q('SELECT id FROM invitations WHERE id = ANY($1::uuid[])', [[old, oldAccepted, recent, pending]])).rows.map((r) => r.id);
  assert.deepEqual(left.sort(), [recent, pending].sort());

  const op = async (daysAgo: number) => (await q(`INSERT INTO operator_audit_log (actor, action, ts) VALUES ('user:x', 'test.purge', $1) RETURNING id`, [ago(daysAgo)])).rows[0].id as string;
  const opOld = await op(366), opRecent = await op(364);
  assert.ok((await retention.purgeOperatorAudit()) >= 1);
  assert.deepEqual((await q('SELECT id FROM operator_audit_log WHERE id = ANY($1::uuid[])', [[opOld, opRecent]])).rows.map((r) => r.id), [opRecent]);
  // The app role: no DELETE on the journal, and the function refuses a cutoff less than 365 days ago.
  const { PrismaService } = await import('../core/prisma.service.js');
  const prisma = h.app.get(PrismaService);
  await assert.rejects(prisma.$executeRawUnsafe('DELETE FROM operator_audit_log WHERE id = $1::uuid', opRecent), /permission denied/);
  await assert.rejects(prisma.$queryRawUnsafe('SELECT purge_operator_audit_log($1::timestamptz, 10)', ago(364)), /kept at least 365 days/);
  assert.equal(await count('operator_audit_log', 'id = $1', [opRecent]), 1);
});
