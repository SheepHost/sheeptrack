// Organization S3 export against the real stack: settings, SSRF refusals, connection test, daily files in a second bucket of the dev RustFS,
// paging, late events, resume after a failure, erasure, lost module, concurrency and tenant isolation.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js'; // first: it sets the environment the config reads
import { config } from '@sheeptrack/server/config.js';
import { ExternalS3 } from '@sheeptrack/server/core/external-s3.js';
import { addDays, utcDay } from '../s3-export/export-format.js';
import { S3ExportService } from '../s3-export/s3-export.service.js';

const BUCKET = `st-export-e2e-${Date.now().toString(36)}`;
const ENDPOINT = config.s3.endpoint ?? 'http://localhost:9100';
const PAGE_PLUS = 5200; // above the 5000 rows read per page: forces a second page

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let projectId: string;
let svc: S3ExportService;
let ext: ExternalS3;
const denied = new Set<string>();
const url = (orgId: string, path = '') => `/api/v1/organizations/${orgId}/s3-export${path}`;
const today = utcDay(new Date());
const day = (n: number) => addDays(today, -n);
/** Fixed clock: two hours into today (UTC), so yesterday is closed whatever time the test really runs. */
const NOW = new Date(`${today}T02:00:00Z`);
const body = (over: object = {}) => ({ endpoint: ENDPOINT, region: 'us-east-1', bucket: BUCKET, prefix: 'exp/', accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey, ...over });
const lines = async (key: string) => gunzipSync(await ext.get(key)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);

async function insertEvents(d: string, n: number, name = 'e', distinct = 'u') {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, session_id, environment, props)
     SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + (g || ' seconds')::interval, $3::timestamptz + (g || ' seconds')::interval, $4 || g, $5 || (g % 50), NULL, 'prod',
            jsonb_build_object('n', g, 'text', E'a\\nb')
     FROM generate_series(1, $6::int) g`, [projectId, A.orgId, `${d}T01:00:00Z`, name, distinct, n]);
}

before(async () => {
  config.s3Export.allowPrivateEndpoints = true; // the dev RustFS is on localhost
  h = await start();
  await grantModules(h, (orgId) => !denied.has(orgId) && orgId !== B?.orgId);
  A = await signup(h.base, 's3x-a');
  B = await signup(h.base, 's3x-b');
  projectId = (await A.client.req('POST', '/api/v1/projects', { name: 's3x' })).json.id;
  svc = h.app.get(S3ExportService, { strict: false });
  ext = new ExternalS3({ endpoint: ENDPOINT, region: 'us-east-1', bucket: BUCKET, accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey }, { allowPrivate: true });
  await ext.createBucket();
});
after(async () => {
  config.s3Export.allowPrivateEndpoints = false;
  await ext?.deleteBucketWithContents().catch(() => undefined);
  ext?.destroy();
  await h?.close();
});

test('settings are refused when invalid, and private addresses are refused unless the operator allowed them', async () => {
  const put = (b: object) => A.client.req('PUT', url(A.orgId), b);
  assert.equal((await put(body({ accessKeyId: undefined, secretAccessKey: undefined }))).status, 400, 'first save needs the keys');
  assert.equal((await put(body({ secretAccessKey: undefined }))).status, 400, 'key without secret');
  assert.equal((await put(body({ prefix: 'a/../b' }))).json.field, 'prefix');
  assert.equal((await put(body({ bucket: 'UPPER' }))).json.field, 'bucket');
  assert.equal((await put(body({ region: 'EU West' }))).json.field, 'region');
  assert.equal((await put(body({ endpoint: 'https://user:pw@s3.example.com' }))).json.field, 'endpoint');
  assert.equal((await put(body({ backfillDays: 396 }))).status, 400);
  config.s3Export.allowPrivateEndpoints = false;
  try {
    for (const endpoint of [ENDPOINT, 'https://127.0.0.1:9100', 'https://169.254.169.254', 'https://[::1]']) {
      const r = await put(body({ endpoint }));
      assert.equal(r.status, 400, endpoint);
      assert.equal(r.json.field, 'endpoint', endpoint);
    }
    const t = await A.client.req('POST', url(A.orgId, '/test'), body({ endpoint: 'https://10.0.0.1' }));
    assert.deepEqual(t.json, { ok: false, reason: 'endpoint_rejected', field: 'endpoint' });
  } finally { config.s3Export.allowPrivateEndpoints = true; }
  assert.equal((await A.client.req('GET', url(A.orgId))).json.configured, false, 'nothing was saved by the refusals');
});

test('module gate: another organization without the module gets 402 on changes but can read and remove', async () => {
  assert.equal((await B.client.req('PUT', url(B.orgId), body())).status, 402);
  assert.equal((await B.client.req('POST', url(B.orgId, '/test'), body())).status, 402);
  assert.equal((await B.client.req('POST', url(B.orgId, '/run'), {})).status, 402);
  assert.equal((await B.client.req('GET', url(B.orgId))).json.configured, false);
  assert.equal((await B.client.req('DELETE', url(B.orgId))).status, 200);
  const mods = await B.client.req('GET', `/api/v1/organizations/${B.orgId}/modules`);
  assert.equal(mods.json.modules.s3_export, false);
  assert.equal(mods.json.info.s3_export.implemented, true);
});

test('connection test: success, wrong secret, missing bucket, unreachable store; the test object is cleaned up', async () => {
  const t = (b: object) => A.client.req('POST', url(A.orgId, '/test'), b).then((r) => { assert.equal(r.status, 200, r.text); return r.json; });
  assert.deepEqual(await t(body()), { ok: true });
  assert.deepEqual(await ext.list('exp/'), [], 'the probe object is deleted');
  assert.equal((await t(body({ secretAccessKey: 'wrong-secret-value' }))).reason, 'invalid_credentials');
  assert.equal((await t(body({ bucket: 'st-no-such-bucket-xyz' }))).reason, 'no_such_bucket');
  assert.equal((await t(body({ endpoint: 'http://127.0.0.1:1' }))).reason, 'unreachable');
  assert.equal((await t(body({ accessKeyId: undefined, secretAccessKey: undefined }))).reason, 'invalid', 'no keys and nothing stored');
});

test('save stores the keys encrypted and never returns them; another organization cannot read or change it', async () => {
  const r = await A.client.req('PUT', url(A.orgId), body({ includeSessions: true, backfillDays: 5 }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.configured, true);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.prefix, 'exp/');
  assert.equal(r.json.accessKeyHint, config.s3.accessKeyId.slice(-4));
  assert.equal(r.json.startDate, day(5));
  assert.equal(r.json.cursorDate, null);
  assert.ok(!r.text.includes(config.s3.secretAccessKey) && !('secretAccessKey' in r.json) && !('credentialsEnc' in r.json));
  const g = await A.client.req('GET', url(A.orgId));
  assert.match(g.headers.get('cache-control') ?? '', /no-store/);
  const row = (await h.owner.query('SELECT credentials_enc FROM s3_export_configs WHERE organization_id = $1', [A.orgId])).rows[0];
  assert.ok(!row.credentials_enc.includes(config.s3.secretAccessKey) && !row.credentials_enc.includes(config.s3.accessKeyId));
  assert.equal((await h.owner.query('SELECT s3_export_enabled FROM organizations WHERE id = $1', [A.orgId])).rows[0].s3_export_enabled, true);
  assert.ok([403, 404].includes((await B.client.req('GET', url(A.orgId))).status));
  assert.ok([403, 404].includes((await B.client.req('PUT', url(A.orgId), body())).status));
  assert.ok([403, 404].includes((await B.client.req('DELETE', url(A.orgId))).status));
  // Keys left blank keep the stored ones (the test and the next save use them).
  assert.deepEqual((await A.client.req('POST', url(A.orgId, '/test'), body({ accessKeyId: undefined, secretAccessKey: undefined }))).json, { ok: true });
  const audit = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/audit`);
  const entry = audit.json.find((a: { action: string }) => a.action === 's3_export.configure');
  assert.ok(entry && !JSON.stringify(entry).includes(config.s3.secretAccessKey));
});

test('daily files: one per closed day, paged, late events in the day they arrived, empty day kept, today never exported, idempotent', async () => {
  await insertEvents(day(5), PAGE_PLUS, 'big');
  await insertEvents(day(3), 3, 'mid');
  // Late event: happened four days earlier, received on day(3): it belongs to that day's file.
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), $3, $4, 'late', 'u-late', 'prod', '{}')`,
    [projectId, A.orgId, `${day(7)}T10:00:00Z`, `${day(3)}T23:59:59.999999Z`]);
  await insertEvents(day(1), 2, 'last');
  await insertEvents(today, 4, 'open');
  await h.owner.query(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at) VALUES ($1, $2, 's-1', 'u1', $3, $3), ($1, $2, 's-open', 'u1', $4, $4)`,
    [projectId, A.orgId, `${day(3)}T08:00:00Z`, `${today}T00:30:00Z`]);

  assert.equal(await svc.exportOrg(A.orgId, NOW), 'done');
  const keys = await ext.list('exp/');
  assert.deepEqual(keys.filter((k) => k.includes('/events/')).sort(), [5, 4, 3, 2, 1].map((n) => `exp/events/dt=${day(n)}/events.ndjson.gz`));
  const big = await lines(`exp/events/dt=${day(5)}/events.ndjson.gz`);
  assert.equal(big.length, PAGE_PLUS);
  assert.equal(new Set(big.map((e) => e.id)).size, PAGE_PLUS, 'no row repeated across pages');
  assert.deepEqual(big.map((e) => e.props.n), Array.from({ length: PAGE_PLUS }, (_, i) => i + 1), 'ordered by arrival');
  assert.equal(big[0].props.text, 'a\nb');
  assert.match(big[0].received_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
  assert.equal((await lines(`exp/events/dt=${day(4)}/events.ndjson.gz`)).length, 0, 'an empty day still has its (empty) file');
  const mid = await lines(`exp/events/dt=${day(3)}/events.ndjson.gz`);
  assert.equal(mid.length, 4);
  assert.ok(mid.some((e) => e.name === 'late' && e.ts.startsWith(day(7))));
  assert.equal((await lines(`exp/events/dt=${day(1)}/events.ndjson.gz`)).length, 2);
  const sess = await lines(`exp/sessions/dt=${day(3)}/sessions.ndjson.gz`);
  assert.deepEqual(sess.map((s) => s.id), ['s-1']);
  assert.equal(sess[0].bytes, '0');
  assert.ok(!keys.some((k) => k.includes(`dt=${today}`)), 'the open day is not exported');

  const v = (await A.client.req('GET', url(A.orgId))).json;
  assert.equal(v.cursorDate, day(1));
  assert.equal(v.lastError, null);
  assert.ok(v.lastSuccessAt);
  // Nothing left: a second run neither lists nor rewrites anything.
  const before = await ext.get(`exp/events/dt=${day(5)}/events.ndjson.gz`);
  assert.equal(await svc.exportOrg(A.orgId, NOW), 'nothing');
  assert.deepEqual(await ext.get(`exp/events/dt=${day(5)}/events.ndjson.gz`), before);
  // The day after (exactly 10 minutes past midnight) becomes exportable, one minute earlier it is not.
  assert.equal(await svc.exportOrg(A.orgId, new Date(`${addDays(today, 1)}T00:09:59Z`)), 'nothing');
});

test('a failure keeps the cursor on the last good day, reports a short code, and the next run resumes', async () => {
  await h.owner.query('UPDATE s3_export_configs SET cursor_date = $2, bucket = $3 WHERE organization_id = $1', [A.orgId, day(3), 'st-missing-bucket-xyz']);
  assert.equal(await svc.exportOrg(A.orgId, NOW), 'done');
  let v = (await A.client.req('GET', url(A.orgId))).json;
  assert.equal(v.lastError, 'no_such_bucket');
  assert.equal(v.cursorDate, day(3), 'cursor did not move');
  assert.ok(!JSON.stringify(v).includes('ECONN'));
  await h.owner.query('UPDATE s3_export_configs SET bucket = $2 WHERE organization_id = $1', [A.orgId, BUCKET]);
  await ext.remove(`exp/events/dt=${day(1)}/events.ndjson.gz`);
  await svc.exportOrg(A.orgId, NOW);
  v = (await A.client.req('GET', url(A.orgId))).json;
  assert.equal(v.lastError, null);
  assert.equal(v.cursorDate, day(1));
  assert.equal((await lines(`exp/events/dt=${day(1)}/events.ndjson.gz`)).length, 2, 'the missing day was rewritten');
});

test('person erasure: not exported afterwards, and a note with hashed identifiers is left in the bucket', async () => {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props)
     VALUES ($1, $2, gen_random_uuid(), $3, $3, 'secret-event', 'gone@example.com', 'prod', '{}')`, [projectId, A.orgId, `${day(1)}T12:00:00Z`]);
  const r = await A.client.req('DELETE', `/api/v1/projects/${projectId}/persons/${encodeURIComponent('gone@example.com')}`);
  assert.equal(r.status, 200, r.text);
  const notes = (await ext.list('exp/erasures/'));
  assert.equal(notes.length, 1);
  const note = JSON.parse((await ext.get(notes[0])).toString('utf8'));
  assert.equal(note.project_id, projectId);
  assert.equal(note.distinct_id_sha256.length, 1);
  assert.match(note.distinct_id_sha256[0], /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(note).includes('gone@example.com'));
  await h.owner.query('UPDATE s3_export_configs SET cursor_date = $2 WHERE organization_id = $1', [A.orgId, day(2)]);
  await svc.exportOrg(A.orgId, NOW);
  assert.ok(!(await lines(`exp/events/dt=${day(1)}/events.ndjson.gz`)).some((e) => e.name === 'secret-event'));
});

test('a lost module pauses the export with its own code; concurrent runs write once; manual run answers 202', async () => {
  await h.owner.query('UPDATE s3_export_configs SET cursor_date = $2 WHERE organization_id = $1', [A.orgId, day(2)]);
  denied.add(A.orgId);
  assert.equal(await svc.exportOrg(A.orgId, NOW), 'nothing');
  assert.equal((await A.client.req('GET', url(A.orgId))).json.lastError, 'module_required');
  assert.equal((await A.client.req('PUT', url(A.orgId), body())).status, 402);
  assert.equal((await A.client.req('GET', url(A.orgId))).status, 200, 'reading stays open');
  denied.delete(A.orgId);

  // Another replica holding the organization's lock: this one does nothing (the in-process guard is not what stops it).
  await h.owner.query("SELECT pg_advisory_lock(hashtext($1))", [`sheeptrack.s3-export.${A.orgId}`]);
  try { assert.equal(await svc.exportOrg(A.orgId, NOW), 'busy'); }
  finally { await h.owner.query("SELECT pg_advisory_unlock(hashtext($1))", [`sheeptrack.s3-export.${A.orgId}`]); }

  const results = await Promise.all([svc.exportOrg(A.orgId, NOW), svc.exportOrg(A.orgId, NOW), svc.exportOrg(A.orgId, NOW)]);
  assert.equal(results.filter((x) => x === 'busy').length, 2);
  assert.equal(results.filter((x) => x === 'done').length, 1);
  assert.equal((await A.client.req('GET', url(A.orgId))).json.lastError, null);

  const run = await A.client.req('POST', url(A.orgId, '/run'), {});
  assert.equal(run.status, 202);
  for (let i = 0; i < 50 && (await A.client.req('GET', url(A.orgId))).json.running; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await A.client.req('GET', url(A.orgId))).json.running, false);
});

test('the stored keys follow their destination: endpoint, region or bucket changed without keys is refused, with keys or unchanged it is accepted', async () => {
  const noKeys = { accessKeyId: undefined, secretAccessKey: undefined };
  const stored = async () => (await h.owner.query('SELECT endpoint, region, bucket, prefix, credentials_enc FROM s3_export_configs WHERE organization_id = $1', [A.orgId])).rows[0];
  const before = await stored();
  for (const [what, over] of [['endpoint', { endpoint: 'http://localhost:9199' }], ['endpoint to Amazon', { endpoint: '' }], ['region', { region: 'eu-west-3' }], ['bucket', { bucket: 'st-other-bucket' }]] as const) {
    const put = await A.client.req('PUT', url(A.orgId), body({ ...noKeys, ...over }));
    assert.equal(put.status, 400, `save with ${what} changed: ${put.text}`);
    assert.equal(put.json.reason, 'credentials_required');
    assert.equal(put.json.field, 'accessKeyId');
    const t = await A.client.req('POST', url(A.orgId, '/test'), body({ ...noKeys, ...over }));
    assert.deepEqual(t.json, { ok: false, reason: 'credentials_required', field: 'accessKeyId' }, `test with ${what} changed`);
  }
  // A key without its secret stays the usual validation error, not the new one.
  assert.equal((await A.client.req('PUT', url(A.orgId), body({ secretAccessKey: undefined, region: 'eu-west-3' }))).json.reason, 'invalid');
  const after = await stored();
  assert.equal(after.credentials_enc, before.credentials_enc, 'a refused save changes nothing');
  assert.equal(after.region, before.region);
  assert.equal(after.bucket, before.bucket);
  assert.equal(after.endpoint, before.endpoint);
  // Same destination, no keys: accepted and the stored keys are kept (a different folder is not a different store).
  const same = await A.client.req('PUT', url(A.orgId), body({ ...noKeys }));
  assert.equal(same.status, 200, same.text);
  assert.equal((await stored()).credentials_enc, before.credentials_enc);
  // Changed destination with keys: accepted and the keys are replaced.
  const moved = await A.client.req('PUT', url(A.orgId), body({ region: 'eu-west-3' }));
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.json.region, 'eu-west-3');
  assert.notEqual((await stored()).credentials_enc, before.credentials_enc);
  const back = await A.client.req('PUT', url(A.orgId), body({ ...noKeys }));
  assert.equal(back.status, 400, 'region back to the first one is a change again');
  assert.equal((await A.client.req('PUT', url(A.orgId), body({ backfillDays: 2 }))).status, 200);
});

test('changing the destination starts a new history; pausing and removing clear the scheduler flag', async () => {
  const r = await A.client.req('PUT', url(A.orgId), body({ prefix: 'other', backfillDays: 2, accessKeyId: undefined, secretAccessKey: undefined }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.prefix, 'other/');
  assert.equal(r.json.cursorDate, null);
  assert.equal(r.json.startDate, day(2));
  assert.equal(r.json.accessKeyHint, config.s3.accessKeyId.slice(-4), 'stored keys kept');
  await svc.exportOrg(A.orgId, NOW);
  assert.deepEqual((await ext.list('other/')).sort(), [`other/events/dt=${day(2)}/events.ndjson.gz`, `other/events/dt=${day(1)}/events.ndjson.gz`, `other/sessions/dt=${day(2)}/sessions.ndjson.gz`, `other/sessions/dt=${day(1)}/sessions.ndjson.gz`].sort());

  const paused = await A.client.req('PUT', url(A.orgId), body({ prefix: 'other', enabled: false, accessKeyId: undefined, secretAccessKey: undefined }));
  assert.equal(paused.json.enabled, false);
  assert.equal(paused.json.cursorDate, day(1), 'same destination: the cursor is kept');
  assert.equal((await h.owner.query('SELECT s3_export_enabled FROM organizations WHERE id = $1', [A.orgId])).rows[0].s3_export_enabled, false);

  const del = await A.client.req('DELETE', url(A.orgId));
  assert.equal(del.status, 200);
  assert.equal(del.json.configured, false);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM s3_export_configs WHERE organization_id = $1', [A.orgId])).rows[0].n, 0);
  assert.equal(await svc.exportOrg(A.orgId, NOW), 'nothing');
  assert.ok((await ext.list('exp/')).length > 0, 'files already written stay in the customer bucket');
});
