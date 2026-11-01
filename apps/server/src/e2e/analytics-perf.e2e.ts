// NFR-05 pre-aggregates: pageview_facts must stay exactly what a scan of events gives (insert, erase, rebuild), and the fast paths
// (facts, bit masks) must return what the raw queries return.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
const D0 = Math.floor((Date.now() - 20 * DAY) / DAY) * DAY;
const at = (days: number, hh = 0, mm = 0) => new Date(D0 + days * DAY + (hh * 60 + mm) * 60_000);
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;
const range = (from: Date, to: Date, extra: object = {}) => ({ dateFrom: from.toISOString(), dateTo: to.toISOString(), ...extra });
/** Matches every event but cannot be answered by pageview_facts: forces the raw-events path. */
const RAW = { properties: [{ key: 'no_such_property', op: 'not_set' }] };

before(async () => {
  h = await start();
  A = await signup(h.base, 'perf-a');
  B = await signup(h.base, 'perf-b');
});
after(() => h?.close());

async function project(who: typeof A, tz = 'Europe/Paris') {
  const r = await who.client.req('POST', '/api/v1/projects', { name: `perf-${randomUUID()}`, timezone: tz });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
}
async function insert(orgId: string, pid: string, rows: { name: string; did: string; at: Date; session?: string; props?: object }[]) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), x.ts, x.name, x.did, x.sid, 'prod', x.props::jsonb
     FROM unnest($3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::text[]) AS x(ts, name, did, sid, props)`,
    [pid, orgId, rows.map((r) => r.at.toISOString()), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => r.session ?? null), rows.map((r) => JSON.stringify(r.props ?? {}))]);
}
const post = async (who: typeof A, pid: string, path: string, body: unknown) => {
  const r = await who.client.req('POST', api(`/analytics/${path}`, pid), body);
  assert.equal(r.status, 201, r.text);
  return r.json;
};
const facts = async (pid: string) => (await h.owner.query('SELECT * FROM pageview_facts WHERE project_id = $1 ORDER BY ts, id', [pid])).rows;

const pageviews = () => {
  const urls = ['https://a.test/', 'https://a.test/pricing?x=1', 'https://a.test/pricing#top', 'https://a.test', 'http://b.test:8080/p/1', '/relative', '', 'https://a.test/docs/x/y'];
  const refs = [undefined, 'https://google.com/q', 'https://a.test/pricing', 'android-app://app'];
  return Array.from({ length: 60 }, (_, i) => ({
    name: i % 7 === 0 ? '$screen' : '$pageview', did: `u${i % 9}`, at: at(i % 10, 8 + (i % 5), i % 50), session: i % 11 ? `s${i % 13}` : undefined,
    props: { ...(i % 7 === 0 ? { screen: ['Home', 'Cart'][i % 2] } : { url: urls[i % urls.length] }), ...(refs[i % 4] ? { referrer: refs[i % 4] } : {}), ...(i % 3 ? { utm_source: ['google', 'news', ''][i % 3] } : {}),
      ...(i % 4 ? { country: ['FR', 'DE', ''][i % 3] } : {}), ...(i % 2 ? { browser: 'chrome' } : {}), ...(i % 5 ? { os: 'linux', platform: 'web' } : {}), ...(i % 6 ? { app_version: '1.2.0' } : {}) },
  }));
};

test('pageview_facts follows events: insert, rebuild gives the same rows, erase and retention deletes remove them', async () => {
  const pid = await project(A);
  await insert(A.orgId, pid, [...pageviews(), { name: 'click', did: 'u1', at: at(1), props: { url: 'https://a.test/' } }]);
  const before = await facts(pid);
  assert.equal(before.length, 60, 'only $pageview / $screen are projected');
  assert.ok(before.some((r) => r.path === '/pricing') && before.some((r) => r.path === '/'), 'path is the URL path without origin, query or fragment');
  assert.ok(before.some((r) => r.source === 'google.com') && before.some((r) => r.source === '(direct)'), 'source falls back to the referrer host, then (direct)');
  assert.ok(before.every((r) => r.source !== '' && r.path !== ''));
  // the trigger and the repair function produce identical rows
  await h.owner.query('SELECT rebuild_pageview_facts($1)', [pid]);
  assert.deepEqual(await facts(pid), before);
  // erase of a person (DELETE by distinct_id) and a retention-style DELETE take their facts with them
  const del = await h.owner.query(`DELETE FROM events WHERE project_id = $1 AND distinct_id = 'u3'`, [pid]);
  assert.ok(del.rowCount! > 0);
  assert.equal((await facts(pid)).filter((r) => r.distinct_id === 'u3').length, 0);
  await h.owner.query(`DELETE FROM events WHERE project_id = $1 AND ts < $2`, [pid, at(4).toISOString()]);
  const left = await facts(pid);
  assert.ok(left.length > 0 && left.every((r) => r.ts >= at(4)));
  assert.equal(Number((await h.owner.query(`SELECT count(*) FROM events WHERE project_id = $1 AND name IN ('$pageview', '$screen')`, [pid])).rows[0].count), left.length);
});

test('web analytics and paths: pageview_facts and raw events answer the same', async () => {
  const pid = await project(A);
  await insert(A.orgId, pid, pageviews());
  await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, $3, $4)', [pid, A.orgId, 'u2', 'u1']);
  const filters = range(at(0), at(11));
  for (const interval of ['day', 'week', 'hour']) {
    const fast = await post(A, pid, 'web', { filters, interval });
    const raw = await post(A, pid, 'web', { filters: { ...filters, ...RAW }, interval });
    assert.deepEqual(fast, raw, `web ${interval}`);
    assert.equal(fast.pageviews, 60);
  }
  const norm = (p: any) => ({ ...p, transitions: p.transitions.sort((x: any, y: any) => `${x.source}>${x.target}`.localeCompare(`${y.source}>${y.target}`)), links: p.links.sort((x: any, y: any) => `${x.source}>${x.target}`.localeCompare(`${y.source}>${y.target}`)), nodes: p.nodes.sort((x: any, y: any) => x.id.localeCompare(y.id)) });
  for (const extra of [{}, { startPath: '/pricing' }, { endPath: '/', groupPatterns: ['/docs/**'] }]) {
    const fast = await post(A, pid, 'paths', { filters, steps: 4, limit: 200, ...extra });
    const raw = await post(A, pid, 'paths', { filters: { ...filters, ...RAW }, steps: 4, limit: 200, ...extra });
    assert.deepEqual(norm(fast), norm(raw), `paths ${JSON.stringify(extra)}`);
  }
  // environment and app version are columns of the facts table
  const env = await post(A, pid, 'web', { filters: { ...filters, appVersion: '1.2.0' } });
  const envRaw = await post(A, pid, 'web', { filters: { ...filters, appVersion: '1.2.0', ...RAW } });
  assert.deepEqual(env, envRaw);
  assert.ok(env.pageviews > 0 && env.pageviews < 60);
});

test('lifecycle, stickiness and unique trends: bit-mask paths equal the long-period (window) paths', async () => {
  const pid = await project(A, 'UTC');
  const act = (did: string, ...days: number[]) => days.map((d) => ({ name: 'act', did, at: at(d, 12) }));
  await insert(A.orgId, pid, [...act('a', 0, 1, 2), ...act('b', 1, 3), ...act('c', 2), ...act('d', -3, 2), ...act('e', 0, 4)]);
  const short = range(at(0), at(5)), long = range(at(-90), at(5)); // 6 buckets (mask) vs 96 (windows)
  const l1 = await post(A, pid, 'lifecycle', { filters: short, interval: 'day' });
  const l2 = await post(A, pid, 'lifecycle', { filters: long, interval: 'day' });
  const tail = (xs: number[]) => xs.slice(-l1.buckets.length);
  for (const k of ['new', 'returning', 'resurrecting', 'dormant']) assert.deepEqual(tail(l2[k]), l1[k], k);
  assert.deepEqual(l1.new, [2, 1, 1, 0, 0]);
  const w1 = await post(A, pid, 'lifecycle', { filters: short, interval: 'week' });
  const w2 = await post(A, pid, 'lifecycle', { filters: long, interval: 'week' });
  for (const k of ['new', 'returning', 'resurrecting', 'dormant']) assert.deepEqual(w2[k].slice(-w1.buckets.length), w1[k], `week ${k}`);
  const s1 = await post(A, pid, 'stickiness', { filters: short, interval: 'day' });
  const s2 = await post(A, pid, 'stickiness', { filters: { ...short, dateFrom: at(-60).toISOString() }, interval: 'day' }); // 65 buckets: windows path
  assert.deepEqual(s1.buckets.map((b: any) => b.users), [2, 2, 1, 0, 0]);
  assert.deepEqual(s2.buckets.slice(0, 5).map((b: any) => b.users), [1, 3, 1, 0, 0]); // d's day -3 now counts
  // unique users per day: masks (day) against the hash path (hourly buckets summed back to the same users per day)
  const tr = await post(A, pid, 'trends', { filters: short, interval: 'day', series: [{ id: 'U', event: 'act', math: 'unique' }] });
  assert.deepEqual(tr.series[0].data.slice(0, 5), [2, 2, 3, 1, 1]);
  assert.equal(tr.series[0].total, 5);
});

test('pageview_facts is tenant-scoped: another organization neither sees the project nor its facts', async () => {
  const pid = await project(A);
  await insert(A.orgId, pid, pageviews());
  const r = await B.client.req('POST', api('/analytics/web', pid), { filters: range(at(0), at(11)) });
  assert.equal(r.status, 404);
  // through the application role, with org B's context, the facts of org A do not exist
  const { PrismaService } = await import('../core/prisma.service.js');
  const prisma = h.app.get(PrismaService);
  const seen = await prisma.withOrg(B.orgId, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pageview_facts WHERE project_id = ${pid}::uuid`);
  assert.equal(Number(seen[0].n), 0);
  const own = await prisma.withOrg(A.orgId, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pageview_facts WHERE project_id = ${pid}::uuid`);
  assert.equal(Number(own[0].n), 60);
});
