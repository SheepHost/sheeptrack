// Ingestion against the real stack: idempotent events and replay chunks, server-side consent, origin, config/flags.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string; publicKey: string };
const sdk = () => new Client(h.base, { origin: 'https://shop.example.com' });

before(async () => {
  h = await start();
  A = await signup(h.base, 'ingest');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'shop', allowedOrigins: ['https://shop.example.com'] })).json;
  // Published consent config (before any ingestion: it is cached 30 s), so the server verifies consent logs.
  await dropConsent(h, project.id); // replaces the default banner of a new project with this restricted one
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at)
    VALUES ($1, $2, 1, '[{"key":"replay","required":false}]', '{"validity_days":180}', now())`, [project.id, A.orgId]);
});
after(() => h?.close());

test('events: 202, gzip by magic bytes, idempotent on retry, side tables counted once', async () => {
  const sid = `ses_${randomUUID()}`;
  const batch = {
    api_key: project.publicKey, sent_at: new Date().toISOString(),
    batch: [
      { id: uuid7(), event: '$pageview', ts: new Date(Date.now() - 1000).toISOString(), distinct_id: 'anon_1', session_id: sid, props: { url: '/menu', platform: 'web' } },
      { id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'anon_1', session_id: sid, props: { type: 'TypeError', message: 'x is undefined' } },
      { id: 'bad', event: 'x', ts: 'nope', distinct_id: 'a' },
    ],
  };
  const body = gzipSync(Buffer.from(JSON.stringify(batch)));
  const r1 = await sdk().req('POST', '/i/v1/events', body, { 'content-type': 'text/plain' });
  assert.equal(r1.status, 202, r1.text);
  assert.deepEqual(r1.json, { accepted: 2, duplicates: 0, rejected: 1 });
  const r2 = await sdk().req('POST', '/i/v1/events', body, { 'content-type': 'text/plain' });
  assert.deepEqual(r2.json, { accepted: 0, duplicates: 2, rejected: 1 });

  const ids = batch.batch.slice(0, 2).map((e) => e.id);
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE id = ANY($1::uuid[])', [ids])).rows[0].n, 2);
  const s = (await h.owner.query('SELECT error_count, entry_url, duration_ms, os FROM sessions WHERE project_id = $1 AND id = $2', [project.id, sid])).rows[0];
  assert.equal(s.error_count, 1);
  assert.equal(s.entry_url, '/menu');
  assert.ok(s.duration_ms >= 900);
  const issue = (await h.owner.query('SELECT count, title FROM issues WHERE project_id = $1', [project.id])).rows[0];
  assert.equal(Number(issue.count), 1);
  assert.equal(issue.title, 'TypeError: x is undefined');
});

test('events: unknown key 401, foreign origin 403, oversize 413', async () => {
  const one = (key: string) => ({ api_key: key, sent_at: '', batch: [{ id: uuid7(), event: 'e', ts: new Date().toISOString(), distinct_id: 'a' }] });
  assert.equal((await sdk().req('POST', '/i/v1/events', one('pk_nope'))).status, 401);
  assert.equal((await new Client(h.base, { origin: 'https://evil.example' }).req('POST', '/i/v1/events', one(project.publicKey))).status, 403);
  assert.equal((await sdk().req('POST', '/i/v1/events', Buffer.alloc(1_100_000, 32), { 'content-type': 'text/plain' })).status, 413);
});

test('identified events need personalization consent (FR-CMP-08)', async () => {
  const ev = () => ({ id: uuid7(), event: '$identify', ts: new Date().toISOString(), distinct_id: 'user-42', anonymous_id: 'anon_9', identified: true, traits: { plan: 'pro' } });
  const no = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: '', consent: { categories: { analytics: true } }, batch: [ev()] });
  assert.deepEqual(no.json, { accepted: 0, duplicates: 0, rejected: 1 });
  const claimOnly = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: '', consent: { id: 'c_none', categories: { personalization: true } }, batch: [ev()] });
  assert.equal(claimOnly.json.rejected, 1, 'claim without consent log');
  const id = `c_${randomUUID()}`;
  await sdk().req('POST', '/i/v1/consent', { api_key: project.publicKey, consent_id: id, policy_version: 1, choices: { personalization: true }, source: 'banner' });
  const yes = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: '', consent: { id, version: 1, categories: { personalization: true } }, batch: [ev()] });
  assert.equal(yes.json.accepted, 1);
  const person = (await h.owner.query('SELECT traits FROM persons WHERE project_id = $1 AND distinct_id = $2', [project.id, 'user-42'])).rows[0];
  assert.equal(person.traits.plan, 'pro');
  assert.equal((await h.owner.query('SELECT distinct_id FROM identity_links WHERE project_id = $1 AND anonymous_id = $2', [project.id, 'anon_9'])).rows[0].distinct_id, 'user-42');
});

test('replay chunk: consent checked against consent_logs, idempotent on (session, seq), S3 + sessions.bytes', async () => {
  const sid = uuid7();
  const consent = { id: `c_${randomUUID()}`, version: 1, categories: { analytics: true, replay: true } };
  const chunk = gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent, first_ts: Date.now() - 5000, last_ts: Date.now(), events: [{ type: 4 }] })));
  const url = `/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=0`;

  const denied = await sdk().req('POST', url, chunk, { 'content-type': 'text/plain' });
  assert.equal(denied.status, 403, 'claimed consent without a matching consent log');

  const c = await sdk().req('POST', '/i/v1/consent', { api_key: project.publicKey, consent_id: consent.id, policy_version: 1, choices: { analytics: true, replay: true }, source: 'banner' });
  assert.equal(c.status, 202, c.text);
  const r1 = await sdk().req('POST', url, chunk, { 'content-type': 'text/plain' });
  assert.equal(r1.status, 202, r1.text);
  assert.deepEqual(r1.json, { stored: true });
  const r2 = await sdk().req('POST', url, chunk, { 'content-type': 'text/plain' });
  assert.deepEqual(r2.json, { duplicate: true });

  const rows = (await h.owner.query('SELECT s3_key, bytes FROM replay_chunks WHERE project_id = $1 AND session_id = $2', [project.id, sid])).rows;
  assert.equal(rows.length, 1);
  // Content-addressed key: an identical retry rewrites the same object, a concurrent upload of other bytes cannot replace it.
  assert.equal(rows[0].s3_key, `o/${A.orgId}/p/${project.id}/s/${sid}/0-${createHash('sha256').update(chunk).digest('hex').slice(0, 16)}.json.gz`);
  const s = (await h.owner.query('SELECT has_replay, bytes FROM sessions WHERE project_id = $1 AND id = $2', [project.id, sid])).rows[0];
  assert.equal(s.has_replay, true);
  assert.equal(Number(s.bytes), chunk.length);
  const { S3Service } = await import('../core/s3.service.js');
  const s3 = h.app.get(S3Service);
  const head = await s3.client.send(new HeadObjectCommand({ Bucket: s3.bucket, Key: rows[0].s3_key }));
  assert.equal(head.ContentLength, chunk.length);

  // Checkpoints: a later chunk holding an rrweb full snapshot is flagged, one without is not; both listed by the read API.
  const at = (events: unknown[]) => gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent, first_ts: Date.now() - 1000, last_ts: Date.now(), events })));
  for (const [seq, events] of [[1, [{ type: 3 }]], [2, [{ type: 4 }, { type: 2 }]]] as const) {
    const r = await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=${seq}`, at([...events]), { 'content-type': 'text/plain' });
    assert.equal(r.status, 202, r.text);
  }
  const flags = (await h.owner.query('SELECT seq, has_full_snapshot FROM replay_chunks WHERE project_id = $1 AND session_id = $2 ORDER BY seq', [project.id, sid])).rows;
  assert.deepEqual(flags.map((f) => f.has_full_snapshot), [true, false, true]);
  const index = await A.client.req('GET', `/api/v1/projects/${project.id}/sessions/${sid}/replay`);
  assert.equal(index.status, 200, index.text);
  assert.deepEqual(index.json.map((c: { seq: number; hasFullSnapshot: boolean }) => [c.seq, c.hasFullSnapshot]), [[0, true], [1, false], [2, true]]);

  // A losing concurrent upload for an existing seq (other bytes): duplicate, and the winner's object is untouched.
  const loser = at([{ type: 3 }, { type: 3 }]);
  const dup = await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=2`, loser, { 'content-type': 'text/plain' });
  assert.deepEqual(dup.json, { duplicate: true });
  const objects = await s3.client.send(new ListObjectsV2Command({ Bucket: s3.bucket, Prefix: `o/${A.orgId}/p/${project.id}/s/${sid}/2-` }));
  assert.deepEqual(objects.Contents?.map((o) => o.Key), [(await h.owner.query('SELECT s3_key FROM replay_chunks WHERE project_id = $1 AND session_id = $2 AND seq = 2', [project.id, sid])).rows[0].s3_key],
    'the losing object is removed, the winning one kept');

  // Withdrawal: the latest log wins.
  await sdk().req('POST', '/i/v1/consent', { api_key: project.publicKey, consent_id: consent.id, policy_version: 1, choices: { replay: false }, source: 'withdraw' });
  const after = await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${project.publicKey}`, chunk, { 'content-type': 'text/plain', 'x-seq': '3' });
  assert.equal(after.status, 403);
  const log = (await h.owner.query('SELECT count(*)::int n FROM consent_logs WHERE consent_id = $1', [consent.id])).rows[0];
  assert.equal(log.n, 2, 'consent log is append-only');
});

test('config and flag definitions: server_only flags hidden, ETag, server evaluation with cohorts', async () => {
  const cohort = (await h.owner.query(`INSERT INTO cohorts (project_id, organization_id, name, kind) VALUES ($1, $2, 'vip', 'static') RETURNING id`, [project.id, A.orgId])).rows[0].id;
  await h.owner.query(`INSERT INTO cohort_members (cohort_id, organization_id, distinct_id) VALUES ($1, $2, 'vip-user')`, [cohort, A.orgId]);
  await h.owner.query(`INSERT INTO feature_flags (project_id, organization_id, key, active, rollout_percent, filters) VALUES
    ($1, $2, 'public-flag', true, 100, '[]'),
    ($1, $2, 'vip-flag', true, 100, $3::jsonb)`, [project.id, A.orgId, JSON.stringify([{ conditions: [{ property: '$cohort', operator: 'in', value: [cohort] }] }])]);

  const cfg = await sdk().req('GET', `/i/v1/config?key=${project.publicKey}`);
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.project_id, project.id);
  const defs = await sdk().req('GET', `/i/v1/flags/definitions?key=${project.publicKey}&env=prod`);
  assert.deepEqual(defs.json.flags.map((f: { key: string }) => f.key), ['public-flag']);
  assert.equal(defs.headers.get('etag'), defs.json.etag);
  assert.equal((await sdk().req('GET', `/i/v1/flags/definitions?key=${project.publicKey}&env=prod`, undefined, { 'if-none-match': defs.json.etag })).status, 304);

  const ev = async (distinct_id: string) => (await sdk().req('POST', '/i/v1/flags', { api_key: project.publicKey, distinct_id })).json.flags;
  assert.deepEqual(await ev('vip-user'), { 'public-flag': { enabled: true }, 'vip-flag': { enabled: true } });
  assert.deepEqual((await ev('someone'))['vip-flag'], { enabled: false });
});
