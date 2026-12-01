// Server audit regressions of the retention jobs against the real stack: consent receipts, whole-partition drops, pageview_facts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';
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
const config_ = (pid: string, settings: object) => h.owner.query(
  `INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at) VALUES ($1, $2, 1, '[]', $3::jsonb, now())`, [pid, A.orgId, JSON.stringify(settings)]);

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
  // A validity of 400 days is not a reason to keep receipts for ever: the longest validity wins, no more.
  await retention.purgeConsentLogs(new Date(Date.now() + 1000 * DAY));
  assert.deepEqual(await logAges(x), []);
});

async function partition(ym: string, from: string, to: string) {
  await h.owner.query(`DELETE FROM events_default WHERE ts >= $1 AND ts < $2`, [from, to]);
  await h.owner.query(`CREATE TABLE IF NOT EXISTS events_${ym} PARTITION OF events FOR VALUES FROM ('${from}') TO ('${to}')`);
  await h.owner.query(`REVOKE ALL ON events_${ym} FROM sheeptrack_app`);
}
const exists = async (ym: string) => (await h.owner.query(`SELECT to_regclass('events_${ym}') IS NOT NULL AS e`)).rows[0].e as boolean;
const view = (pid: string, ts: string) => h.owner.query(
  `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), $3, '$pageview', 'u', 'prod', '{"url":"https://example.com/old"}')`, [pid, A.orgId, ts]);
const facts = async (pid: string) => (await h.owner.query(`SELECT count(*)::int n FROM pageview_facts WHERE project_id = $1`, [pid])).rows[0].n as number;

test('partitions: one still inside another project\'s retention is kept, an older one is dropped with its pageview_facts', async () => {
  const short = await project('part-short');
  const long = await project('part-long');
  await h.owner.query(`UPDATE projects SET retention_events_days = 30 WHERE id = $1`, [short]);
  await h.owner.query(`UPDATE projects SET retention_events_days = 3650 WHERE id = $1`, [long]);
  try {
    await partition('201501', '2015-01-01T00:00:00Z', '2015-02-01T00:00:00Z');
    await partition('202001', '2020-01-01T00:00:00Z', '2020-02-01T00:00:00Z');
    await view(short, '2015-01-15T12:00:00Z');
    await view(short, '2020-01-15T12:00:00Z');
    await view(short, new Date().toISOString());
    assert.equal(await facts(short), 3, 'the insert trigger fills pageview_facts');
    // 3650 days is the longest retention of the instance: 2020 is still inside it (the 30-day project does not decide), 2015 is not.
    assert.equal(await retention.dropOldPartitions(), 1);
    assert.deepEqual([await exists('201501'), await exists('202001')], [false, true]);
    assert.equal(await facts(short), 2, 'the 2015 fact went with its partition, the 2020 one stays with its events');
    // The long project goes back to the default: the 2020 partition is now beyond every retention.
    await h.owner.query(`UPDATE projects SET retention_events_days = 395 WHERE id = $1`, [long]);
    assert.equal(await retention.dropOldPartitions(), 1);
    assert.equal(await exists('202001'), false);
    assert.equal((await h.owner.query(`SELECT count(*)::int n FROM pageview_facts WHERE project_id = $1 AND ts < '2021-01-01'`, [short])).rows[0].n, 0, 'drop_old_event_partitions empties pageview_facts of the dropped months');
    assert.equal(await facts(short), 1, 'the recent view is untouched');
    assert.equal((await h.owner.query(`SELECT count(*)::int n FROM events WHERE project_id = $1`, [short])).rows[0].n, 1);
  } finally {
    await h.owner.query(`UPDATE projects SET retention_events_days = 395 WHERE id = $1`, [long]);
  }
});
