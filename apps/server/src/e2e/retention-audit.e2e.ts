// Server audit regressions of the retention jobs against the real stack: consent receipts, whole-partition drops, pageview_facts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dropConsent, signup, start, type Harness } from './harness.js';
import type { RetentionService } from '../retention/retention.service.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let retention: RetentionService;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

before(async () => {
  h = await start();
  A = await signup(h.base, 'ret-audit');
  retention = h.app.get((await import('../retention/retention.service.js')).RetentionService, { strict: false });
});
after(() => h?.close());

const project = async (name: string) => (await A.client.req('POST', '/api/v1/projects', { name: `${name}-${randomUUID()}`, timezone: 'UTC' })).json.id as string;
const logAt = (pid: string, days: number) => h.owner.query(
  `INSERT INTO consent_logs (project_id, organization_id, consent_id, ts, policy_version, choices, source) VALUES ($1, $2, $3, $4, 1, '{"analytics":true}', 'banner')`,
  [pid, A.orgId, `c-${randomUUID()}`, ago(days)]);
const logAges = async (pid: string) => (await h.owner.query(`SELECT round(extract(epoch FROM now() - ts) / 86400)::int AS age FROM consent_logs WHERE project_id = $1 ORDER BY ts`, [pid])).rows.map((r) => r.age as number).reverse();
const config_ = async (pid: string, settings: object) => {
  await dropConsent(h, pid); // replaces the default banner of a new project
  return h.owner.query(
    `INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at) VALUES ($1, $2, 1, '[]', $3::jsonb, now())`, [pid, A.orgId, JSON.stringify(settings)]);
};

test('consent logs: a receipt is kept as long as the consent it proves is valid, even past CONSENT_LOG_RETENTION_DAYS', async () => {
  const { config } = await import('../config.js'); // after start(): the harness sets the environment before the first import
  const R = config.consentLogRetentionDays;
  const longValidity = R + 100;
  const [x, y, z, w] = await Promise.all([project('cl-long'), project('cl-none'), project('cl-short'), project('cl-default')]);
  await config_(x, { validity_days: longValidity });
  await config_(z, { validity_days: 90 });
  await config_(w, {}); // no validity_days: the ingestion front door reads 180
  for (const [pid, ages] of [[x, [R + 50, longValidity + 50]], [y, [R + 50, 100]], [z, [R + 50, R - 50]], [w, [R + 50, 100]]] as const) for (const a of ages) await logAt(pid, a);
  await retention.purgeConsentLogs();
  assert.deepEqual(await logAges(x), [R + 50], `valid for ${longValidity} days: the ${R + 50}-day receipt stays, the older one goes`);
  assert.deepEqual(await logAges(y), [100], 'no consent config: the plain retention applies');
  assert.deepEqual(await logAges(z), [R - 50], 'validity shorter than the retention: the retention applies');
  assert.deepEqual(await logAges(w), [100]);
});

/** Fixed statements (no string built from a variable): the two monthly partitions this test needs, created like ensure_event_partitions() does. */
const PARTITIONS: Record<string, { from: string; to: string; ddl: string[] }> = {
  events_201501: { from: '2015-01-01T00:00:00Z', to: '2015-02-01T00:00:00Z', ddl: [
    `CREATE TABLE IF NOT EXISTS events_201501 PARTITION OF events FOR VALUES FROM ('2015-01-01T00:00:00Z') TO ('2015-02-01T00:00:00Z')`, 'REVOKE ALL ON events_201501 FROM sheeptrack_app'] },
  events_202001: { from: '2020-01-01T00:00:00Z', to: '2020-02-01T00:00:00Z', ddl: [
    `CREATE TABLE IF NOT EXISTS events_202001 PARTITION OF events FOR VALUES FROM ('2020-01-01T00:00:00Z') TO ('2020-02-01T00:00:00Z')`, 'REVOKE ALL ON events_202001 FROM sheeptrack_app'] },
};
async function partition(name: keyof typeof PARTITIONS) {
  const p = PARTITIONS[name];
  await h.owner.query(`DELETE FROM events_default WHERE ts >= $1 AND ts < $2`, [p.from, p.to]); // a range holding rows in the default partition cannot become a partition
  for (const sql of p.ddl) await h.owner.query(sql);
}
const exists = async (name: string) => (await h.owner.query(`SELECT to_regclass($1) IS NOT NULL AS e`, [name])).rows[0].e as boolean;
const view = (pid: string, ts: string) => h.owner.query(
  `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), $3, '$pageview', 'u', 'prod', '{"url":"https://example.com/old"}')`, [pid, A.orgId, ts]);
const facts = async (pid: string) => (await h.owner.query(`SELECT count(*)::int n FROM pageview_facts WHERE project_id = $1`, [pid])).rows[0].n as number;

test('partitions: one still inside another project\'s retention is kept, an older one is dropped with its pageview_facts', async () => {
  const short = await project('part-short');
  const long = await project('part-long');
  await h.owner.query(`UPDATE projects SET retention_events_days = 30 WHERE id = $1`, [short]);
  await h.owner.query(`UPDATE projects SET retention_events_days = 3650 WHERE id = $1`, [long]);
  try {
    await partition('events_201501');
    await partition('events_202001');
    await view(short, '2015-01-15T12:00:00Z');
    await view(short, '2020-01-15T12:00:00Z');
    await view(short, new Date().toISOString());
    assert.equal(await facts(short), 3, 'the insert trigger fills pageview_facts');
    // 3650 days is the longest retention of the instance: 2020 is still inside it (the 30-day project does not decide), 2015 is not.
    await retention.dropOldPartitions();
    assert.deepEqual([await exists('events_201501'), await exists('events_202001')], [false, true]);
    assert.equal(await facts(short), 2, 'the 2015 fact went with its partition, the 2020 one stays with its events');
    // The long project goes back to the default: the 2020 partition is now beyond every retention.
    await h.owner.query(`UPDATE projects SET retention_events_days = 395 WHERE id = $1`, [long]);
    await retention.dropOldPartitions();
    assert.equal(await exists('events_202001'), false);
    assert.equal((await h.owner.query(`SELECT count(*)::int n FROM pageview_facts WHERE project_id = $1 AND ts < '2021-01-01'`, [short])).rows[0].n, 0, 'drop_old_event_partitions empties pageview_facts of the dropped months');
    assert.equal(await facts(short), 1, 'the recent view is untouched');
    assert.equal((await h.owner.query(`SELECT count(*)::int n FROM events WHERE project_id = $1`, [short])).rows[0].n, 1);
  } finally {
    await h.owner.query(`UPDATE projects SET retention_events_days = 395 WHERE id = $1`, [long]);
  }
});

test('deleteOrganization: the events of the organization are removed (in batches) with the organization', async () => {
  const o = await signup(h.base, 'ret-org-del');
  const pid = (await o.client.req('POST', '/api/v1/projects', { name: `del-${randomUUID()}` })).json.id as string;
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), now() - (g || ' seconds')::interval, 'e', 'u', 'prod', '{}' FROM generate_series(1, 3000) g`, [pid, o.orgId]);
  const { PurgeService } = await import('../retention/purge.service.js');
  await h.app.get(PurgeService, { strict: false }).deleteOrganization(o.orgId);
  assert.equal((await h.owner.query(`SELECT count(*)::int n FROM events WHERE organization_id = $1`, [o.orgId])).rows[0].n, 0);
  assert.equal((await h.owner.query(`SELECT count(*)::int n FROM organizations WHERE id = $1`, [o.orgId])).rows[0].n, 0);
});

test('heatmaps: re-aggregating a day whose events retention already purged part of must not replace complete counts by partial ones', async () => {
  const pid = await project('heat-ret');
  const { HeatmapsService } = await import('../heatmaps/heatmaps.service.js');
  const heat = h.app.get(HeatmapsService, { strict: false });
  const day = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
  const click = (hhmm: string) => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), $3, '$autocapture', 'u', 'prod',
     '{"url":"https://example.com/p","x":500,"y":500,"doc_w":1000,"doc_h":1000}')`, [pid, A.orgId, `${day}T${hhmm}:00Z`]);
  const total = async () => Number((await h.owner.query(`SELECT COALESCE(sum(count), 0) n FROM heatmap_aggregates WHERE project_id = $1 AND day = $2`, [pid, day])).rows[0].n);
  await click('00:30'); await click('01:30'); await click('12:00'); await click('23:00');
  await heat.aggregateDay(A.orgId, pid, day);
  assert.equal(await total(), 4);
  // Retention of 2 days: the events before now - 2 days are purged. The day starts at midnight, always before now - 2 days, so whatever
  // the time of the test the early part of the day is what the purge takes (removed here by hand, so the test does not depend on the clock).
  await h.owner.query(`UPDATE projects SET retention_events_days = 2 WHERE id = $1`, [pid]);
  await h.owner.query(`DELETE FROM events WHERE project_id = $1 AND ts < $2`, [pid, `${day}T02:00:00Z`]);
  const left = 2;
  // The day starts before now - 2 days: it may be partial. Existing aggregates stay.
  await heat.aggregateDay(A.orgId, pid, day);
  assert.equal(await total(), 4, 'complete counts kept');
  // A day never aggregated is still computed from what is left (better than nothing).
  await h.owner.query(`DELETE FROM heatmap_aggregates WHERE project_id = $1`, [pid]);
  await heat.aggregateDay(A.orgId, pid, day);
  assert.equal(await total(), left);
  // A day fully inside the retention is rebuilt as before (late events are picked up).
  await h.owner.query(`UPDATE projects SET retention_events_days = 395 WHERE id = $1`, [pid]);
  await click('13:00');
  await heat.aggregateDay(A.orgId, pid, day);
  assert.equal(await total(), left + 1);
});

test('replay purge: when the blob store fails, no row is removed (the next run retries), and the other projects are still purged', async () => {
  const { S3Service } = await import('../core/s3.service.js');
  const s3 = h.app.get(S3Service);
  const mk = async (label: string) => {
    const pid = await project(`purge-${label}`);
    await h.owner.query(`UPDATE projects SET retention_replay_days = 30 WHERE id = $1`, [pid]);
    const sid = `s-${label}-${randomUUID()}`;
    const key = `o/${A.orgId}/p/${pid}/s/${sid}/0.json.gz`;
    await s3.put(key, Buffer.from('{}'), 'application/json', 'gzip');
    await h.owner.query(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, has_replay) VALUES ($1, $2, $3, 'd', $4, $4, true)`, [pid, A.orgId, sid, ago(60)]);
    await h.owner.query(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot, created_at)
      VALUES ($1, $2, $3, 0, 'dom', $4, 2, $5, $5, 'x', true, $5)`, [pid, A.orgId, sid, key, ago(60)]);
    return { pid, sid, key, rows: async () => (await h.owner.query(`SELECT count(*)::int n FROM replay_chunks WHERE project_id = $1`, [pid])).rows[0].n as number, hasReplay: async () => (await h.owner.query(`SELECT has_replay FROM sessions WHERE project_id = $1 AND id = $2`, [pid, sid])).rows[0].has_replay as boolean, blob: () => s3.get(key).then(() => true, () => false) };
  };
  const broken = await mk('broken');
  const fine = await mk('fine');
  const real = s3.deleteKeys.bind(s3);
  s3.deleteKeys = async (keys: string[]) => { if (keys.some((k) => k === broken.key)) throw new Error('S3 unavailable'); return real(keys); };
  try {
    await retention.purgeReplay();
  } finally { s3.deleteKeys = real; }
  assert.equal(await broken.rows(), 1, 'the row stays while its blob could not be deleted');
  assert.equal(await broken.hasReplay(), true);
  assert.equal(await broken.blob(), true);
  assert.equal(await fine.rows(), 0, 'the project after the failing one is purged anyway');
  assert.equal(await fine.blob(), false);
  await retention.purgeReplay(); // the store is back
  assert.equal(await broken.rows(), 0);
  assert.equal(await broken.hasReplay(), false);
  assert.equal(await broken.blob(), false);
});

test('personal data: persons, their links and cohort memberships, stale issues and replay summaries go with the retention; active ones stay', async () => {
  const pid = await project('pd');
  await h.owner.query(`UPDATE projects SET retention_events_days = 30, retention_replay_days = 10 WHERE id = $1`, [pid]);
  const person = (id: string, days: number) => h.owner.query(
    `INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen) VALUES ($1, $2, $3, '{"email":"a@b.c"}', $4, $4)`, [pid, A.orgId, id, ago(days)]);
  const link = (anon: string, id: string, days: number) => h.owner.query(
    `INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id, linked_at) VALUES ($1, $2, $3, $4, $5)`, [pid, A.orgId, anon, id, ago(days)]);
  await person('old', 31); await person('fresh', 29); await person('long-lived', 1);
  await person('anon-old', 40);
  await link('anon-old', 'old', 40);          // both sides gone: removed with the person
  await link('anon-x', 'old', 5);             // recent link to a purged person: removed with it
  await link('anon-y', 'ghost', 45);          // old link, unified id without any person: orphan, removed
  await link('anon-z', 'long-lived', 100);    // old link of an active person: kept
  await link('anon-f', 'fresh', 2);           // kept
  const cohort = (await h.owner.query(`INSERT INTO cohorts (project_id, organization_id, name, kind) VALUES ($1, $2, 'vip', 'static') RETURNING id`, [pid, A.orgId])).rows[0].id as string;
  for (const d of ['old', 'fresh', 'never-seen']) await h.owner.query(`INSERT INTO cohort_members (cohort_id, organization_id, distinct_id) VALUES ($1, $2, $3)`, [cohort, A.orgId, d]);
  const issue = (fp: string, days: number) => h.owner.query(
    `INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen) VALUES ($1, $2, $3, 'Error for jean@x.fr', $4, $4)`, [pid, A.orgId, fp, ago(days)]);
  await issue('old', 31); await issue('fresh', 29);
  const summary = async (sid: string, days: number) => {
    await h.owner.query(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at) VALUES ($1, $2, $3, 'u', now(), now())`, [pid, A.orgId, sid]);
    await h.owner.query(`INSERT INTO replay_ai_summaries (project_id, organization_id, session_id, summary, intent, outcome, model, created_at) VALUES ($1, $2, $3, 's', 'i', 'unclear', 'm', $4)`, [pid, A.orgId, sid, ago(days)]);
  };
  await summary('s-old', 11); await summary('s-new', 9);

  await retention.purgePersonalData();
  const col = async (sql: string) => (await h.owner.query(sql, [pid])).rows.map((r) => Object.values(r)[0] as string).sort();
  assert.deepEqual(await col(`SELECT distinct_id FROM persons WHERE project_id = $1`), ['fresh', 'long-lived']);
  assert.deepEqual(await col(`SELECT anonymous_id FROM identity_links WHERE project_id = $1`), ['anon-f', 'anon-z']);
  assert.deepEqual((await h.owner.query(`SELECT distinct_id FROM cohort_members WHERE cohort_id = $1 ORDER BY 1`, [cohort])).rows.map((r) => r.distinct_id), ['fresh', 'never-seen'], 'a member that was never a person is not a purged person: it stays');
  assert.deepEqual(await col(`SELECT fingerprint FROM issues WHERE project_id = $1`), ['fresh']);
  assert.deepEqual(await col(`SELECT session_id FROM replay_ai_summaries WHERE project_id = $1`), ['s-new']);
  await retention.purgePersonalData(); // second run: nothing left to do, nothing breaks
  assert.deepEqual(await col(`SELECT distinct_id FROM persons WHERE project_id = $1`), ['fresh', 'long-lived']);
});

test('personal data: more rows than one batch are all purged, and another project is left alone', async () => {
  const [a, b] = await Promise.all([project('pd-big'), project('pd-other')]);
  for (const pid of [a, b]) await h.owner.query(`UPDATE projects SET retention_events_days = 30 WHERE id = $1`, [pid]);
  for (const pid of [a, b]) {
    await h.owner.query(
      `INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen)
       SELECT $1, $2, 'p' || g, '{}', now() - interval '60 days', now() - interval '60 days' FROM generate_series(1, $3::int) g`, [pid, A.orgId, pid === a ? 10_001 : 3]);
  }
  await h.owner.query(`UPDATE projects SET retention_events_days = 90 WHERE id = $1`, [b]); // 60 days old is inside its retention
  await retention.purgePersonalData();
  const n = async (pid: string) => (await h.owner.query(`SELECT count(*)::int n FROM persons WHERE project_id = $1`, [pid])).rows[0].n as number;
  assert.equal(await n(a), 0, '10 001 rows: one full batch and one more');
  assert.equal(await n(b), 3, 'its own retention (90 days) applies');
});
