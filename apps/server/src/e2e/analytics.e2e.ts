// Synthetic datasets with hand-computed results (CDC acceptance: funnels, retention, paths, lifecycle, stickiness,
// correlation, experiments, heatmaps). Each dataset lives in its own project so counts never mix.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
const now = Date.now();
/** Midnight UTC, 10 days ago: all datasets are relative to it (projects use timezone UTC). */
const D0 = Math.floor((now - 10 * DAY) / DAY) * DAY;
const at = (days: number, hh = 0, mm = 0, ss = 0) => new Date(D0 + days * DAY + ((hh * 60 + mm) * 60 + ss) * 1000);
const day = (days: number) => at(days).toISOString().slice(0, 10);

interface Row { name: string; did: string; at: Date; session?: string; props?: Record<string, unknown> }
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;

async function project(name: string, timezone = 'UTC'): Promise<string> {
  const r = await A.client.req('POST', '/api/v1/projects', { name: `${name}-${randomUUID()}`, timezone });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
async function insert(pid: string, rows: Row[]) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), x.ts, x.name, x.did, x.sid, 'prod', x.props::jsonb
     FROM unnest($3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::text[]) AS x(ts, name, did, sid, props)`,
    [pid, A.orgId, rows.map((r) => r.at.toISOString()), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => r.session ?? null), rows.map((r) => JSON.stringify(r.props ?? {}))]);
}
const post = async (pid: string, path: string, body: unknown) => {
  const r = await A.client.req('POST', api(`/analytics/${path}`, pid), body);
  assert.equal(r.status, 201, r.text);
  return r.json;
};
const range = (from: Date, to: Date, extra: object = {}) => ({ dateFrom: from.toISOString(), dateTo: to.toISOString(), ...extra });

before(async () => {
  h = await start();
  A = await signup(h.base, 'ana-a');
  B = await signup(h.base, 'ana-b');
});
after(() => h?.close());

test('funnel: strict, loose, window, optional, dropped users and unified identity (hand-computed)', async () => {
  const pid = await project('funnel');
  const f = (name: string, did: string, d: number, hh: number, mm: number, session?: string) => ({ name, did, at: at(d, hh, mm), session });
  await insert(pid, [
    f('fa', 'u1', 0, 10, 0), f('fb', 'u1', 0, 10, 5), f('fc', 'u1', 0, 10, 30),
    f('fa', 'u2', 0, 11, 0, 's2'), f('fb', 'u2', 0, 11, 10, 's2'),
    f('fa', 'u3', 0, 12, 0, 's3'),
    f('fa', 'u4', 0, 13, 0), f('fc', 'u4', 0, 13, 5), f('fb', 'u4', 0, 13, 10),
    f('fa', 'u5', 0, 14, 0, 's5'), f('fb', 'u5', 2, 14, 0),
    f('fa', 'u6', 0, 15, 0), f('fb', 'u6', 0, 15, 10), { name: 'fc', did: 'u6', at: new Date(at(0, 15).getTime() + DAY + 1000) },
  ]);
  const q = { filters: range(at(0), at(5)), windowSeconds: DAY / 1000, steps: [{ event: 'fa' }, { event: 'fb' }, { event: 'fc' }] };
  const strict = (await post(pid, 'funnel', q)).groups[0];
  assert.deepEqual(strict.steps.map((s: any) => s.count), [6, 4, 1]);
  assert.equal(strict.conversionRate, 1 / 6);
  assert.equal(strict.steps[1].conversionFromPrevious, 4 / 6);
  assert.equal(strict.steps[2].dropOff, 3);
  assert.equal(strict.steps[1].medianSecondsFromFirst, 600);
  assert.equal(strict.medianConversionSeconds, 1800);
  const loose = (await post(pid, 'funnel', { ...q, order: 'loose' })).groups[0];
  assert.deepEqual(loose.steps.map((s: any) => s.count), [6, 4, 2]);
  // optional middle step: nobody drops there, and it never changes who reaches fc. u4 did fb after its fc: fb is skipped and u4 still
  // reaches fc. fb is done by u1, u2 and u6 (u5's fb is past the window); u2 and u6 did fb but never reached fc inside the window.
  const opt = (await post(pid, 'funnel', { ...q, steps: [{ event: 'fa' }, { event: 'fb', optional: true }, { event: 'fc' }] })).groups[0];
  assert.deepEqual(opt.steps.map((s: any) => s.reached), [6, 6, 2]);
  assert.equal(opt.steps[1].count, 3);
  assert.equal(opt.steps[2].dropOff, 4);
  // the users dropped after an optional step are those who did not reach the next one, whether they did the optional step or skipped it
  const optQ = { ...q, steps: [{ event: 'fa' }, { event: 'fb', optional: true }, { event: 'fc' }] };
  assert.deepEqual((await post(pid, 'funnel/dropped', { ...optQ, step: 3 })).users.map((u: any) => u.distinctId).sort(), ['u2', 'u3', 'u5', 'u6']);
  // dropped at step 2: u3 and u5, with the session of their last funnel event (replay link)
  const d2 = await post(pid, 'funnel/dropped', { ...q, step: 2 });
  assert.equal(d2.total, 2);
  assert.deepEqual(d2.users.map((u: any) => [u.distinctId, u.sessionId]).sort(), [['u3', 's3'], ['u5', 's5']]);
  const d3 = await post(pid, 'funnel/dropped', { ...q, step: 3 });
  assert.deepEqual(d3.users.map((u: any) => u.distinctId).sort(), ['u2', 'u4', 'u6']);
  // comparison with the previous period (nothing there)
  const cmp = await post(pid, 'funnel', { ...q, compare: true });
  assert.equal(cmp.previous.groups[0].steps[0].count, 0);
  // identity: anon_7 does fa, user7 does fb + fc; without a link they are two people
  await insert(pid, [f('fa', 'anon_7', 1, 9, 0), f('fb', 'user7', 1, 9, 5), f('fc', 'user7', 1, 9, 10)]);
  assert.deepEqual((await post(pid, 'funnel', q)).groups[0].steps.map((s: any) => s.count), [7, 4, 1]);
  await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, $3, $4)', [pid, A.orgId, 'anon_7', 'user7']);
  assert.deepEqual((await post(pid, 'funnel', q)).groups[0].steps.map((s: any) => s.count), [7, 5, 2]);
  // breakdown by the property of the first step
  await insert(pid, [{ name: 'fa', did: 'u8', at: at(3), props: { plan: 'pro' } }, { name: 'fb', did: 'u8', at: at(3, 0, 1) }]);
  const bd = (await post(pid, 'funnel', { ...q, breakdown: { property: 'plan' } })).groups;
  assert.equal(bd.find((g: any) => g.breakdown === 'pro').steps[1].count, 1);
  // the dropped list of one breakdown group holds that group's users only (strict and loose), and all of them without a value
  const ids = (r: any) => r.users.map((u: any) => u.distinctId).sort();
  for (const order of ['strict', 'loose'] as const) {
    const g = { ...q, order, breakdown: { property: 'plan' }, step: 3 };
    assert.deepEqual(ids(await post(pid, 'funnel/dropped', { ...g, breakdownValue: 'pro' })), ['u8'], order);
    assert.deepEqual(ids(await post(pid, 'funnel/dropped', { ...g, breakdownValue: '(none)' })), order === 'strict' ? ['u2', 'u4', 'u6'] : ['u2', 'u6'], order);
    assert.equal((await post(pid, 'funnel/dropped', { ...g, breakdownValue: 'nobody' })).total, 0, order);
    assert.equal((await post(pid, 'funnel/dropped', g)).total, order === 'strict' ? 4 : 3, order);
  }
});

test('retention: day cohorts (hand-computed)', async () => {
  const pid = await project('retention');
  const e = (name: string, did: string, d: number) => ({ name, did, at: at(d, 12) });
  await insert(pid, [
    e('r_start', 'x1', 0), e('r_start', 'x2', 0), e('r_start', 'x3', 0),
    e('r_back', 'x1', 1), e('r_back', 'x1', 2), e('r_back', 'x2', 1),
    e('r_start', 'y1', 1), e('r_start', 'y2', 1), e('r_back', 'y1', 2), e('r_back', 'y2', 3),
  ]);
  const r = await post(pid, 'retention', { filters: range(at(0), at(5)), startEvent: 'r_start', returnEvent: 'r_back', period: 'day', periods: 3 });
  assert.deepEqual(r.cohorts.map((c: any) => [c.date, c.size, c.retained]), [[day(0), 3, [0, 2, 1, 0]], [day(1), 2, [0, 1, 1, 0]]]);
  assert.equal(r.cohorts[0].rates[1], 2 / 3);
});

test('retention: average weighted by cohort size, running period unknown (not zero)', async () => {
  const pid = await project('retention-avg');
  const e = (name: string, did: string, d: number) => ({ name, did, at: at(d, 12) });
  // cohort A: 1 user who comes back on day 1 (100 %); cohort B: 4 users, nobody comes back on day 2 (0 %)
  await insert(pid, [e('a_start', 'a1', 0), e('a_back', 'a1', 1), ...['b1', 'b2', 'b3', 'b4'].map((u) => e('a_start', u, 1))]);
  const r = await post(pid, 'retention', { filters: range(at(0), at(4)), startEvent: 'a_start', returnEvent: 'a_back', period: 'day', periods: 2 });
  assert.deepEqual(r.cohorts.map((c: any) => [c.size, c.retained]), [[1, [0, 1, 0]], [4, [0, 0, 0]]]);
  assert.equal(r.averageRates[1], 1 / 5, 'weighted: (1 + 0) / (1 + 4), not the mean of 100 % and 0 %');

  // the running day is a partial count: unknown until it is over, and so is "day 1" of yesterday's cohort
  const pid2 = await project('retention-running');
  const t = new Date();
  const today = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  const yesterdayNoon = new Date(today - DAY + 12 * 3600_000);
  await insert(pid2, [
    { name: 'a_start', did: 'u1', at: yesterdayNoon }, { name: 'a_start', did: 'u2', at: yesterdayNoon }, { name: 'a_back', did: 'u1', at: yesterdayNoon },
    { name: 'a_start', did: 'u3', at: new Date(t.getTime() - 1000) },
  ]);
  const r2 = await post(pid2, 'retention', { filters: range(new Date(today - 2 * DAY), new Date(today + DAY)), startEvent: 'a_start', returnEvent: 'a_back', period: 'day', periods: 2 });
  const yesterday = r2.cohorts.find((c: any) => c.date === new Date(today - DAY).toISOString().slice(0, 10));
  assert.deepEqual(yesterday.retained, [1, null, null], 'day 0 is over, day 1 (today) is still running');
  assert.deepEqual(yesterday.rates, [0.5, null, null]);
  const todays = r2.cohorts.find((c: any) => c.date === new Date(today).toISOString().slice(0, 10));
  assert.deepEqual(todays.retained, [null, null, null]);
  assert.equal(r2.averageRates[1], null, 'no cohort has a finished day 1');
});

test('funnel dropped: total survives an offset past the last page', async () => {
  const pid = await project('dropped-total');
  const rows: Row[] = [];
  for (let i = 0; i < 5; i++) rows.push({ name: 'd_one', did: `d${i}`, at: at(1, 10, i) });
  await insert(pid, rows);
  const q = { filters: range(at(0), at(3)), windowSeconds: DAY / 1000, steps: [{ event: 'd_one' }, { event: 'd_two' }] };
  const first = await post(pid, 'funnel/dropped', { ...q, step: 2, limit: 2, offset: 0 });
  assert.equal(first.total, 5);
  const past = await post(pid, 'funnel/dropped', { ...q, step: 2, limit: 2, offset: 10 });
  assert.deepEqual([past.users.length, past.total], [0, 5]);
});

test('paths: entries, exits, transitions, Sankey, URL grouping, start path, web analytics (hand-computed)', async () => {
  const pid = await project('paths');
  const rows: Row[] = [];
  const visit = (s: string, pages: string[], extra: object = {}) => pages.forEach((p, i) => rows.push({ name: '$pageview', did: `v_${s}`, at: at(0, 10, i), session: s, props: { url: `https://example.com${p}`, ...extra } }));
  visit('s1', ['/home', '/pricing', '/pricing?x=1', '/signup']); // the reload is deduplicated
  visit('s2', ['/home', '/pricing', '/home']);
  visit('s3', ['/home', '/docs'], { country: 'FR', utm_source: 'google' });
  visit('s4', ['/products/1', '/products/2', '/pricing']);
  visit('s5', ['/pricing']);
  await insert(pid, rows);
  const filters = range(at(0), at(1));
  const p = await post(pid, 'paths', { filters });
  const by = (xs: any[], k: string, v: string) => xs.find((x) => x[k] === v)?.sessions;
  assert.deepEqual([by(p.entries, 'path', '/home'), by(p.entries, 'path', '/products/1'), by(p.entries, 'path', '/pricing')], [3, 1, 1]);
  assert.deepEqual(['/signup', '/home', '/docs', '/pricing'].map((x) => by(p.exits, 'path', x)), [1, 1, 1, 2]);
  const tr = (s: string, t: string) => p.transitions.find((x: any) => x.source === s && x.target === t)?.sessions;
  assert.deepEqual([tr('/home', '/pricing'), tr('/pricing', '/signup'), tr('/pricing', '/home'), tr('/home', '/docs')], [2, 1, 1, 1]);
  assert.equal(p.sessions, 5);
  assert.ok(p.links.some((l: any) => l.source === '1:/home' && l.target === '2:/pricing' && l.value === 2));
  const g = await post(pid, 'paths', { filters, groupPatterns: ['/products/*'] });
  assert.equal(by(g.entries, 'path', '/products/*'), 1);
  assert.equal(g.transitions.find((x: any) => x.source === '/products/*' && x.target === '/pricing')?.sessions, 1);
  const s = await post(pid, 'paths', { filters, startPath: '/pricing' });
  assert.equal(by(s.entries, 'path', '/pricing'), 4);
  const e = await post(pid, 'paths', { filters, endPath: '/pricing' });
  assert.equal(by(e.exits, 'path', '/pricing'), 4); // s1, s2, s4, s5 stop at their first /pricing
  const w = await post(pid, 'web', { filters });
  assert.equal(w.pageviews, rows.length);
  assert.equal(w.visitors, 5);
  assert.equal(w.sessions, 5);
  assert.equal(w.pages[0].value, '/pricing');
  assert.equal(w.pages[0].pageviews, 5);
  assert.deepEqual(w.sources.find((x: any) => x.value === 'google')?.pageviews, 2);
  assert.equal(w.countries[0].value, 'FR');
});

test('sources: page views inside the site are not arrivals, whatever read the figures (projection or raw events)', async () => {
  const pid = await project('sources');
  const view = (did: string, i: number, props: object): Row => ({ name: '$pageview', did, at: at(0, 10, i), session: `src_${did}`, props: { url: 'https://www.shop.test/a', plan: 'x', ...props } });
  await insert(pid, [
    view('g', 0, { referrer: 'https://www.google.com/search' }), view('g', 1, { referrer: 'https://www.shop.test/' }), view('g', 2, { referrer: 'https://shop.test/b' }), // www. or not: same site
    view('d', 0, {}), view('d', 1, { referrer: 'https://www.shop.test/' }),
    view('n', 0, { referrer: 'https://www.shop.test/', utm_source: 'newsletter' }), // a campaign link wins over the referrer
    view('p', 0, { referrer: 'https://pay.shop.test/done' }), // another host: an arrival
    { name: '$screen', did: 'm', at: at(0, 11), session: 'src_m', props: { screen: 'Home', plan: 'x' } },
  ]);
  const want = [['(direct)', 2, 2], ['www.google.com', 1, 1], ['newsletter', 1, 1], ['pay.shop.test', 1, 1]];
  const sorted = (rows: any[][]) => [...rows].sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  for (const extra of [{}, { properties: [{ key: 'plan', op: 'eq', value: 'x' }] }]) { // a property filter reads the raw events
    const r = await post(pid, 'web', { filters: { ...range(at(0), at(1)), ...extra } });
    assert.deepEqual(sorted(r.sources.map((x: any) => [x.value, x.pageviews, x.visitors])), sorted(want));
    assert.equal(r.pageviews, 8, 'every page view still counts');
  }
});

test('paths: lists cut at the limit in SQL, totals and node counts never cut, ties at the cut by name, deep exits (hand-computed)', async () => {
  const pid = await project('paths-limit');
  const rows: Row[] = [];
  let n = 0;
  const visit = (count: number, pages: string[]) => {
    for (let k = 0; k < count; k++, n++) pages.forEach((p, i) => rows.push({ name: '$pageview', did: `v${n}`, at: at(0, 10, i), session: `lim${n}`, props: { url: `https://example.com${p}` } }));
  };
  visit(6, ['/home', '/a', '/b', '/c', '/d', '/e']); // exits at step 6, past the 3 steps asked
  visit(3, ['/home', '/x']);
  visit(2, ['/landing', '/a']);
  visit(2, ['/promo']); // ties with /landing on entries, exactly at the cut
  visit(1, ['/zeta']);
  visit(1, ['/beta']);
  await insert(pid, rows);
  const filters = range(at(0), at(1));
  const p = await post(pid, 'paths', { filters, steps: 3, limit: 2 });
  assert.equal(p.sessions, 15, 'every session counts, not only the listed entries');
  assert.deepEqual(p.entries, [{ path: '/home', sessions: 9 }, { path: '/landing', sessions: 2 }]);
  assert.deepEqual(p.exits, [{ path: '/e', sessions: 6 }, { path: '/x', sessions: 3 }]);
  assert.deepEqual(p.transitions, [{ source: '/a', target: '/b', sessions: 6 }, { source: '/home', target: '/a', sessions: 6 }]);
  assert.deepEqual(p.links, [
    { source: '1:/home', target: '2:/a', value: 6 }, { source: '1:/home', target: '2:/x', value: 3 }, { source: '2:/a', target: '3:/b', value: 6 },
  ]);
  // 2:/a counts the /landing sessions too, although their link was cut
  assert.deepEqual(p.nodes, [
    { id: '1:/home', step: 1, path: '/home', sessions: 9 }, { id: '2:/a', step: 2, path: '/a', sessions: 8 },
    { id: '2:/x', step: 2, path: '/x', sessions: 3 }, { id: '3:/b', step: 3, path: '/b', sessions: 6 },
  ]);
  // with room for everything, nothing is cut: the full lists
  const all = await post(pid, 'paths', { filters, steps: 3, limit: 200 });
  assert.equal(all.sessions, 15);
  assert.deepEqual(all.entries.map((x: any) => x.path), ['/home', '/landing', '/promo', '/beta', '/zeta']);
  assert.deepEqual(all.exits.map((x: any) => `${x.path}:${x.sessions}`), ['/e:6', '/x:3', '/a:2', '/promo:2', '/beta:1', '/zeta:1']);
  assert.deepEqual(all.transitions.map((x: any) => `${x.source}>${x.target}:${x.sessions}`), ['/a>/b:6', '/home>/a:6', '/home>/x:3', '/landing>/a:2']);
  assert.deepEqual(all.links.map((x: any) => `${x.source}>${x.target}`), ['1:/home>2:/a', '1:/home>2:/x', '1:/landing>2:/a', '2:/a>3:/b']);
  assert.deepEqual(all.nodes.map((x: any) => `${x.id}:${x.sessions}`), ['1:/home:9', '1:/landing:2', '2:/a:8', '2:/x:3', '3:/b:6']);
  // nothing matches the start path: an empty answer, not an error
  assert.deepEqual(await post(pid, 'paths', { filters, startPath: '/nowhere' }), { sessions: 0, entries: [], exits: [], transitions: [], nodes: [], links: [] });
});

test('paths: the cut comes after every session is counted, and many distinct pages stay within the limit', async () => {
  const pid = await project('paths-shards');
  // Session ids picked by hash shard (the split paths used to run on, 4 connections): /zz has one session in each shard (4 in all), /aa three
  // sessions in shard 0. Cutting each shard to its top 1 before adding up would give /aa 3 and /zz 3, and /aa would win the tie.
  const shardOf = async (sid: string) => Number((await h.owner.query(`SELECT (hashtext($1) & 2147483647) % 4 AS s`, [sid])).rows[0].s);
  const byShard: string[][] = [[], [], [], []];
  for (let i = 0; byShard[0].length < 4 || byShard.some((b) => !b.length); i++) {
    const sid = `sh${i}`;
    byShard[await shardOf(sid)].push(sid);
  }
  const rows: Row[] = [];
  const view = (sid: string, path: string) => rows.push({ name: '$pageview', did: `d_${sid}`, at: at(0, 9), session: sid, props: { url: `https://example.com${path}` } });
  for (const b of byShard) view(b[0], '/zz');
  for (const sid of byShard[0].slice(1, 4)) view(sid, '/aa');
  // and 250 pages seen once each, more than the largest limit
  for (let i = 0; i < 250; i++) view(`many${i}`, `/item/${String(i).padStart(3, '0')}`);
  await insert(pid, rows);
  const filters = range(at(0), at(1));
  const one = await post(pid, 'paths', { filters, limit: 1 });
  assert.deepEqual(one.entries, [{ path: '/zz', sessions: 4 }]);
  assert.deepEqual(one.exits, [{ path: '/zz', sessions: 4 }]);
  assert.equal(one.sessions, 257);
  const def = await post(pid, 'paths', { filters });
  assert.equal(def.entries.length, 20);
  assert.deepEqual(def.entries.slice(0, 3).map((x: any) => x.path), ['/zz', '/aa', '/item/000']);
  const max = await post(pid, 'paths', { filters, limit: 200 });
  assert.deepEqual([max.entries.length, max.exits.length, max.sessions], [200, 200, 257]);
  assert.equal(max.entries.at(-1).path, '/item/197');
  assert.deepEqual([max.transitions, max.links, max.nodes], [[], [], []], 'single-page sessions make no transition');
});

test('paths: an empty project answers zero sessions and empty lists', async () => {
  const pid = await project('paths-empty');
  const empty = { sessions: 0, entries: [], exits: [], transitions: [], nodes: [], links: [] };
  const filters = range(at(0), at(1));
  assert.deepEqual(await post(pid, 'paths', { filters }), empty);
  assert.deepEqual(await post(pid, 'paths', { filters, steps: 2, limit: 1, endPath: '/x', groupPatterns: ['/x/*'] }), empty);
  assert.deepEqual(await post(pid, 'paths', { filters: { ...filters, properties: [{ key: 'k', op: 'eq', value: 'v' }] } }), empty, 'raw events fallback too');
});

test('lifecycle and stickiness (hand-computed)', async () => {
  const pid = await project('life');
  const act = (did: string, ...days: number[]) => days.map((d) => ({ name: 'act', did, at: at(d, 12) }));
  await insert(pid, [...act('a', 0, 1, 2), ...act('b', 1, 3), ...act('c', 2), ...act('d', -3, 2), ...act('e', 0, 4)]);
  const filters = range(at(0), at(5));
  const l = await post(pid, 'lifecycle', { filters, interval: 'day' });
  assert.deepEqual(l.buckets, [0, 1, 2, 3, 4].map(day));
  assert.deepEqual(l.new, [2, 1, 1, 0, 0]);
  assert.deepEqual(l.returning, [0, 1, 1, 0, 0]);
  assert.deepEqual(l.resurrecting, [0, 0, 1, 1, 1]);
  assert.deepEqual(l.dormant, [0, 1, 1, 3, 1]);
  const s = await post(pid, 'stickiness', { filters, interval: 'day' });
  assert.equal(s.periodLength, 5);
  assert.equal(s.totalUsers, 5);
  assert.deepEqual(s.buckets.map((b: any) => b.users), [2, 2, 1, 0, 0]);
});

test('lifecycle: a period that starts mid-bucket still sees the whole previous bucket', async () => {
  const pid = await project('life-mid');
  const act = (did: string, ...times: Date[]) => times.map((t) => ({ name: 'act', did, at: t }));
  // day interval: the period starts at 15:00 on day 1; "x" was active on day 0 at 10:00, before the old lookback start (day 0, 15:00)
  await insert(pid, [...act('x', at(0, 10), at(1, 12)), ...act('y', at(1, 18))]);
  const d = await post(pid, 'lifecycle', { filters: range(at(1, 15), at(3)), interval: 'day' });
  assert.deepEqual(d.buckets, [1, 2].map(day));
  assert.deepEqual(d.new, [1, 0]); // y
  assert.deepEqual(d.returning, [1, 0]); // x was active the day before (it used to read as resurrecting)
  assert.deepEqual(d.resurrecting, [0, 0]);
  assert.deepEqual(d.dormant, [0, 2]);
  // week interval: the period starts on a Thursday; "u" was active on the Monday of the week before
  const monday = new Date(D0 - ((new Date(D0).getUTCDay() + 6) % 7) * DAY);
  const wk = (days: number, hh = 0) => new Date(monday.getTime() + days * DAY + hh * 3600_000);
  const wpid = await project('life-mid-week');
  await insert(wpid, [...act('u', wk(-7, 1), wk(2, 12))]);
  const w = await post(wpid, 'lifecycle', { filters: range(wk(3, 9), wk(10)), interval: 'week' });
  assert.deepEqual(w.buckets, [wk(0), wk(7)].map((d2) => d2.toISOString().slice(0, 10)));
  assert.deepEqual(w.new, [0, 0]);
  assert.deepEqual(w.returning, [1, 0]);
  assert.deepEqual(w.resurrecting, [0, 0]);
  assert.deepEqual(w.dormant, [0, 1]);
  // a period that starts exactly on a bucket boundary gives the same answer as before
  const edge = await post(pid, 'lifecycle', { filters: range(at(1), at(3)), interval: 'day' });
  assert.deepEqual(edge.returning, [1, 0]);
});

test('correlation: odds ratios of properties and events (hand-computed)', async () => {
  const pid = await project('corr');
  const rows: Row[] = [];
  const user = (id: string, plan: string, converts: boolean, help = false) => {
    rows.push({ name: 'ca', did: id, at: at(0, 9), props: { plan } });
    if (help) rows.push({ name: 'c_help', did: id, at: at(0, 9, 5) });
    if (converts) rows.push({ name: 'cb', did: id, at: at(0, 9, 10) });
  };
  ['p1', 'p2', 'p3', 'p4'].forEach((id, i) => user(id, 'pro', true, i === 0));
  user('p5', 'pro', false);
  user('f1', 'free', true);
  ['f2', 'f3', 'f4', 'f5'].forEach((id) => user(id, 'free', false, true));
  ['f6', 'f7'].forEach((id) => user(id, 'free', false));
  await insert(pid, rows);
  const r = await post(pid, 'correlation', { filters: range(at(0), at(1)), steps: [{ event: 'ca' }, { event: 'cb' }], windowSeconds: DAY / 1000, minUsers: 1 });
  assert.equal(r.successUsers, 5);
  assert.equal(r.failureUsers, 7);
  const it = (kind: string, key: string, value?: string) => r.items.find((x: any) => x.kind === kind && x.key === key && x.value === value);
  assert.equal(it('property', 'plan', 'pro').oddsRatio, 24); // (4*6)/(1*1)
  assert.equal(it('property', 'plan', 'free').oddsRatio, 1 / 24);
  assert.equal(it('event', 'c_help').oddsRatio, 3 / 16); // (1*3)/(4*4)
  assert.equal(it('event', 'c_help').correlation, 'failure');
});

test('attribution: first and last touch (hand-computed)', async () => {
  const pid = await project('attr');
  const url = 'https://app.example.com/';
  await insert(pid, [
    { name: '$pageview', did: 'u1', at: at(0, 10), props: { url, utm_source: 'google' } },
    { name: '$pageview', did: 'u1', at: at(0, 11), props: { url, utm_source: 'newsletter' } },
    { name: 'buy', did: 'u1', at: at(0, 12) },
    { name: '$pageview', did: 'u2', at: at(0, 10), props: { url, utm_source: 'google' } },
    { name: 'buy', did: 'u2', at: at(0, 11) },
    { name: 'buy', did: 'u3', at: at(0, 11) },
    { name: '$pageview', did: 'u4', at: at(0, 10), props: { url, referrer: 'https://news.ycombinator.com/item?id=1' } },
    { name: 'buy', did: 'u4', at: at(0, 11) },
    { name: '$pageview', did: 'u5', at: at(0, 10), props: { url, referrer: 'https://app.example.com/other' } }, // internal: not a touch
  ]);
  const r = await post(pid, 'attribution', { filters: range(at(0), at(1)), conversionEvent: 'buy', dimension: 'source' });
  const row = (l: string) => r.rows.find((x: any) => x.label === l);
  assert.equal(r.conversions, 4);
  assert.deepEqual([row('google').firstTouch, row('google').lastTouch], [2, 1]);
  assert.deepEqual([row('newsletter').firstTouch, row('newsletter').lastTouch], [0, 1]);
  assert.deepEqual([row('(direct)').firstTouch, row('(direct)').lastTouch], [1, 1]);
  assert.deepEqual([row('news.ycombinator.com').firstTouch, row('news.ycombinator.com').lastTouch], [1, 1]);
});

test('last 7 days: 7 whole-day buckets in the zone of the project, today included, compared with the 7 before', async () => {
  const pid = await project('last7', 'Pacific/Auckland');
  const r = await post(pid, 'trends', { filters: { lastDays: 7 }, interval: 'day', compare: true, series: [{ id: 'A', event: 'x' }] });
  const dayAgo = (n: number) => `${new Date(Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' }).format(new Date())}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10)}T00:00:00`;
  assert.deepEqual(r.buckets, [6, 5, 4, 3, 2, 1, 0].map(dayAgo));
  assert.deepEqual(r.previous.buckets, [13, 12, 11, 10, 9, 8, 7].map(dayAgo));
});

test('trends: buckets, unique, numeric aggregates, formula, breakdown, comparison, events list, cohorts, isolation', async () => {
  const pid = await project('trends');
  const t = (did: string, d: number, v: number, country: string) => ({ name: 'tr', did, at: at(d, 12), session: `ts_${did}`, props: { value: v, country } });
  await insert(pid, [t('a', 0, 10, 'FR'), t('a', 0, 20, 'FR'), t('b', 0, 30, 'US'), t('c', 1, 40, 'FR'), t('z', -3, 1, 'FR'), t('z', -3, 1, 'FR')]);
  const filters = range(at(0), at(3));
  const series = (id: string, math: string, extra: object = {}) => ({ id, event: 'tr', math, property: 'value', ...extra });
  const r = await post(pid, 'trends', { filters, interval: 'day', compare: true, series: [series('A', 'total'), series('B', 'unique'), series('C', 'sum'), series('D', 'avg'), series('E', 'p50')], formula: 'A/B' });
  const data = (id: string) => r.series.find((s: any) => s.id === id).data;
  assert.deepEqual(r.buckets, [day(0), day(1), day(2)].map((d) => `${d}T00:00:00`));
  assert.deepEqual(data('A'), [3, 1, 0]);
  assert.deepEqual(data('B'), [2, 1, 0]);
  assert.deepEqual(data('C'), [60, 40, 0]);
  assert.deepEqual(data('D'), [20, 40, null]);
  assert.deepEqual(data('E'), [20, 40, null]);
  assert.deepEqual(r.formula.data, [1.5, 1, null]);
  assert.equal(r.series.find((s: any) => s.id === 'B').total, 3); // unique over the whole period, not the sum of days
  assert.deepEqual(r.previous.series.find((s: any) => s.id === 'A').data, [2, 0, 0]);
  const bd = await post(pid, 'trends', { filters, interval: 'day', series: [{ id: 'A', event: 'tr' }], breakdown: { property: 'country', limit: 5 } });
  assert.deepEqual(bd.series.map((s: any) => [s.breakdown, s.data]), [['FR', [2, 1, 0]], ['US', [1, 0, 0]]]);
  const bad = await A.client.req('POST', api('/analytics/trends', pid), { filters, interval: 'day', series: [{ id: 'A', event: 'tr' }], formula: 'A/Z' });
  assert.equal(bad.status, 400);
  // events list: keyset pagination, names, property keys
  const base = `dateFrom=${at(0).toISOString()}&dateTo=${at(3).toISOString()}`;
  const p1 = await A.client.req('GET', api(`/events?${base}&limit=3`, pid));
  assert.equal(p1.json.events.length, 3);
  const p2 = await A.client.req('GET', api(`/events?${base}&limit=3&cursor=${p1.json.nextCursor}`, pid));
  assert.equal(p2.json.events.length, 1);
  assert.equal(p2.json.nextCursor, null);
  assert.deepEqual((await A.client.req('GET', api(`/events/names?dateFrom=${at(-5).toISOString()}`, pid))).json, [{ name: 'tr', count: 6 }]);
  assert.deepEqual((await A.client.req('GET', api(`/events/properties?dateFrom=${at(-5).toISOString()}`, pid))).json.map((k: any) => k.key).sort(), ['country', 'value']);
  // cohorts: dynamic (event x N), static (CSV), isMember, cohort filter, anonymous alias
  const dyn = await A.client.req('POST', api('/cohorts', pid), { name: 'twice', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'tr', countOp: 'gte', count: 2, days: 30 }] } });
  assert.equal(dyn.status, 201, dyn.text);
  const mem = await A.client.req('GET', api(`/cohorts/${dyn.json.id}/members`, pid));
  assert.deepEqual(mem.json, { total: 2, members: ['a', 'z'] });
  await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, $3, $4)', [pid, A.orgId, 'anon_a', 'a']);
  const { CohortsService } = await import('../cohorts/cohorts.service.js');
  const cs = h.app.get(CohortsService);
  assert.deepEqual([await cs.isMember(pid, dyn.json.id, 'a'), await cs.isMember(pid, dyn.json.id, 'anon_a'), await cs.isMember(pid, dyn.json.id, 'b')], [true, true, false]);
  const filtered = await post(pid, 'trends', { filters: { ...filters, cohortIds: [dyn.json.id] }, interval: 'day', series: [{ id: 'A', event: 'tr' }] });
  assert.deepEqual(filtered.series[0].data, [2, 0, 0]); // only a's two events (z is outside the period)
  const st = await A.client.req('POST', api('/cohorts', pid), { name: 'vip', kind: 'static', distinctIds: ['b'] });
  assert.equal((await A.client.req('PUT', api(`/cohorts/${st.json.id}/members`, pid), { csv: 'distinct_id\nb\nc\n' })).status, 200);
  assert.equal((await A.client.req('GET', api(`/cohorts/${st.json.id}/members.csv`, pid))).text, 'distinct_id\n"b"\n"c"\n');
  // dashboards: widgets are saved queries; annotations
  const bodyOk = { filters: { lastDays: 30 }, interval: 'day', series: [{ id: 'A', event: 'tr' }] };
  assert.equal((await A.client.req('POST', api('/dashboards', pid), { name: 'bad', widgets: [{ title: 'x', type: 'trends', params: { interval: 'year' } }] })).status, 400);
  const dash = await A.client.req('POST', api('/dashboards', pid), { name: 'main', widgets: [{ title: 'tr', type: 'trends', params: bodyOk }] });
  assert.equal(dash.status, 201, dash.text);
  // the widget list replaces the whole list: one edited from an older version is refused when the caller says which version it was
  const one = `/dashboards/${dash.json.id}`, tr = dash.json.widgets[0];
  const first = await A.client.req('PATCH', api(one, pid), { widgets: [tr, { title: 'bars', type: 'trends', params: { ...bodyOk, chart: 'bar' } }], updatedAt: dash.json.updatedAt });
  assert.equal(first.status, 200, first.text);
  const stale = await A.client.req('PATCH', api(one, pid), { widgets: [], updatedAt: dash.json.updatedAt });
  assert.deepEqual([stale.status, stale.json.error, stale.json.updatedAt], [409, 'dashboard_changed', first.json.updatedAt]);
  assert.equal((await A.client.req('GET', api(one, pid))).json.widgets.length, 2, 'nothing saved');
  const race = await Promise.all([1, 2].map((n) => A.client.req('PATCH', api(one, pid), { name: `main ${n}`, updatedAt: first.json.updatedAt })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], 'two saves at once from the same version: one wins');
  assert.equal((await A.client.req('PATCH', api(one, pid), { updatedAt: 'yesterday' })).status, 400);
  assert.equal((await A.client.req('PATCH', api(one, pid), { widgets: [{ title: 'x', type: 'trends', params: { ...bodyOk, chart: 'pie' } }] })).status, 400);
  assert.equal((await A.client.req('PATCH', api(one, pid), { name: 'main', widgets: [tr] })).status, 200, 'without a version: applied as before');
  const res = await A.client.req('GET', api(`/dashboards/${dash.json.id}/results`, pid));
  assert.equal(res.json[0].result.series[0].id, 'A');
  const an = await A.client.req('POST', api('/annotations', pid), { ts: at(1).toISOString(), text: 'deploy 1.2' });
  assert.equal(an.status, 201);
  assert.equal((await A.client.req('GET', api(`/annotations?dateFrom=${at(0).toISOString()}`, pid))).json[0].text, 'deploy 1.2');
  assert.equal((await A.client.req('DELETE', api(`/annotations/${an.json.id}`, pid))).status, 204);
  // isolation: another organization gets 404 on every analysis of this project
  for (const [m, p, b] of [['POST', '/analytics/trends', bodyOk], ['GET', '/events', undefined], ['GET', `/cohorts/${dyn.json.id}/members`, undefined], ['GET', `/dashboards/${dash.json.id}/results`, undefined]] as const) {
    assert.equal((await B.client.req(m, api(p, pid), b)).status, 404, p);
  }
  // live feed: SSE sends the latest events first
  const ctl = new AbortController();
  const res2 = await fetch(h.base + api('/live', pid), { headers: { cookie: [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }, signal: ctl.signal });
  assert.match(res2.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = res2.body!.getReader();
  let text = '';
  while (!text.includes('event: event')) text += new TextDecoder().decode((await reader.read()).value);
  ctl.abort();
  assert.match(text, /"name":"tr"/);
});

test('experiments: known effect, frequentist + Bayesian, funnel goal, stop freezes results and ships the winner', async () => {
  const pid = await project('exp');
  const base = new Date(now - 2 * DAY);
  const flag = await h.owner.query(
    `INSERT INTO feature_flags (project_id, organization_id, key, environment, active, variants, filters) VALUES ($1, $2, 'exp', 'prod', true, $3, $4) RETURNING id`,
    [pid, A.orgId, JSON.stringify([{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }]), JSON.stringify([{ conditions: [], rollout_percent: 50, variant: 'control' }])]);
  const flagId = flag.rows[0].id;
  const gen = (name: string, did: string, variant: string | null, from: number, to: number, offsetSec: number, extra = '{}') =>
    h.owner.query(
      `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
       SELECT $1, $2, gen_random_uuid(), $3::timestamptz + ((i + $7::int) || ' seconds')::interval, $4, $5::text || i, 'prod', ($6::jsonb || $8::jsonb)
       FROM generate_series($9::int, $10::int) i`,
      [pid, A.orgId, base.toISOString(), name, did, variant ? JSON.stringify({ flag: 'exp', variant }) : '{}', offsetSec, extra, from, to]);
  await gen('$feature_flag_called', 'c', 'control', 1, 200, 0);
  await gen('$feature_flag_called', 't', 'test', 1, 200, 0);
  await gen('purchase', 'c', null, 1, 20, 3600);
  await gen('purchase', 't', null, 1, 40, 3600);
  await gen('purchase', 'c', null, 21, 25, -7200); // bought before the exposure: not a conversion
  await gen('xp1', 'c', null, 1, 10, 600); await gen('xp2', 'c', null, 1, 10, 1200);
  await gen('xp1', 't', null, 1, 30, 600); await gen('xp2', 't', null, 1, 30, 1200);
  // contaminated users saw both variants: excluded
  await gen('$feature_flag_called', 'x', 'control', 1, 3, 0); await gen('$feature_flag_called', 'x', 'test', 1, 3, 5); await gen('purchase', 'x', null, 1, 3, 3600);

  const mk = async (goal: object) => {
    const r = await A.client.req('POST', api('/experiments', pid), { name: 'e', flagId, goal });
    assert.equal(r.status, 201, r.text);
    await h.owner.query(`UPDATE experiments SET status = 'running', started_at = $2 WHERE id = $1`, [r.json.id, new Date(base.getTime() - 3600_000).toISOString()]);
    return r.json.id as string;
  };
  const ev = await mk({ kind: 'event', event: 'purchase' });
  const r = (await A.client.req('GET', api(`/experiments/${ev}/results`, pid))).json.analysis;
  assert.deepEqual(r.variants.map((v: any) => [v.variant, v.exposed, v.converted]), [['control', 200, 20], ['test', 200, 40]]);
  const f = r.variants[1].frequentist;
  assert.ok(Math.abs(f.z - 2.8005601680560193) < 1e-9);
  assert.ok(Math.abs(f.pValue - 0.005101399646004992) < 1e-9);
  assert.ok(f.significant && f.ci[0] > 0);
  assert.ok(r.variants[1].bayesian.probBest > 0.99);
  assert.ok(Math.abs(r.chiSquare.pValue - f.pValue) < 1e-9);
  assert.equal(r.minSampleSizePerVariant, 14749); // shown to the user: 200 users per arm is far below it
  assert.equal(r.sampleSizeReached, false);

  const fu = await mk({ kind: 'funnel', steps: [{ event: 'xp1' }, { event: 'xp2' }] });
  const rf = (await A.client.req('GET', api(`/experiments/${fu}/results`, pid))).json.analysis;
  assert.deepEqual(rf.variants.map((v: any) => [v.variant, v.exposed, v.converted]), [['control', 200, 10], ['test', 200, 30]]);
  assert.ok(Math.abs(rf.variants[1].frequentist.pValue - 0.0008581206663936765) < 1e-9);
  // Optional middle step in a funnel goal: done late (xp1, xp2, xpo) or in order (xp1, xpo, xp2), the user still converts.
  await gen('xpo', 'c', null, 1, 5, 1500); await gen('xpo', 't', null, 1, 5, 900);
  const fo = await mk({ kind: 'funnel', steps: [{ event: 'xp1' }, { event: 'xpo', optional: true }, { event: 'xp2' }] });
  const ro = (await A.client.req('GET', api(`/experiments/${fo}/results`, pid))).json.analysis;
  assert.deepEqual(ro.variants.map((v: any) => [v.variant, v.exposed, v.converted]), [['control', 200, 10], ['test', 200, 30]]);

  // stop with the winner: results frozen, flag switched to the winning variant at 100 %
  const stop = await A.client.req('POST', api(`/experiments/${ev}/stop`, pid), { winner: 'test' });
  assert.equal(stop.status, 201, stop.text);
  await gen('purchase', 'c', null, 100, 150, 4000); // late conversions after the stop must not move the frozen result
  const frozen = (await A.client.req('GET', api(`/experiments/${ev}/results`, pid))).json;
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.winner, 'test');
  assert.deepEqual(frozen.analysis.variants.map((v: any) => v.converted), [20, 40]);
  const fl = (await h.owner.query('SELECT variants, rollout_percent, version FROM feature_flags WHERE id = $1', [flagId])).rows[0];
  assert.deepEqual(fl.variants, [{ key: 'control', weight: 0 }, { key: 'test', weight: 100 }]);
  assert.equal(fl.rollout_percent, 100);
  const shipped = (await A.client.req('GET', api(`/flags/${flagId}`, pid))).json;
  assert.deepEqual(shipped.filters, [{ conditions: [] }], 'group rollout/variant overrides removed: the winner really serves 100 %');
  const hist = (await A.client.req('GET', api(`/flags/${flagId}/history`, pid))).json[0];
  assert.equal(hist.before.filters[0].rollout_percent, 50, 'full snapshot before');
  assert.equal(hist.after.name, '', 'full snapshot after');
  // History rows written before this fix held only { active, rolloutPercent, variants }: rolling back to one must work.
  await h.owner.query(`INSERT INTO feature_flag_history (flag_id, organization_id, version, after) VALUES ($1, $2, 999, $3)`,
    [flagId, A.orgId, JSON.stringify({ active: true, rolloutPercent: 30, variants: [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }] })]);
  const rb = await A.client.req('POST', api(`/flags/${flagId}/rollback`, pid), { version: 999 });
  assert.equal(rb.status, 200, rb.text);
  assert.equal(rb.json.rolloutPercent, 30);
  assert.deepEqual(rb.json.filters, [{ conditions: [] }], 'fields absent from the old snapshot are kept');
  assert.equal((await A.client.req('POST', api('/experiments', pid), { name: 'w', flagId, goal: { kind: 'event', event: 'purchase', windowSeconds: 2 ** 31 } })).status, 400, 'windowSeconds bounded');
});

test('heatmaps: today and yesterday show without waiting for the nightly job, older days only through it', async () => {
  const pid = await project('heat-fresh');
  const click = (ts: Date): Row => ({ name: '$autocapture', did: 'f1', at: ts, session: 'f1', props: { url: 'https://example.com/now', x: 10, y: 10, doc_w: 1000, doc_h: 1000 } });
  await insert(pid, [click(new Date(Date.now() - 1000)), click(new Date(Date.now() - 86_400_000)), click(new Date(Date.now() - 3 * 86_400_000))]);
  // Read by several screens at once: one rebuild, no bin counted twice.
  const [pages, clicks, scroll] = await Promise.all(['pages?x=1', 'clicks?urlPattern=/now', 'scroll?urlPattern=/now'].map((q) => A.client.req('GET', api(`/heatmaps/${q}`.replace('?x=1', ''), pid))));
  assert.deepEqual([pages.status, clicks.status, scroll.status], [200, 200, 200], pages.text + clicks.text);
  assert.deepEqual(pages.json, [{ urlPattern: '/now', clicks: 2, pageViewsWithScroll: 0 }]);
  assert.equal(clicks.json.total, 2);
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  assert.equal((await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/now&dateFrom=${old}&dateTo=${old}`, pid))).json.total, 0, 'a past period refreshes nothing');
});

test('heatmaps: daily aggregation of clicks and scroll, frustration, replay snapshot', async () => {
  const pid = await project('heat');
  const yesterday = day(9);
  const noon = new Date(`${yesterday}T12:00:00Z`);
  const click = (x: number, y: number, name = '$autocapture') => ({ name, did: 'h1', at: noon, session: 'hs1', props: { url: 'https://example.com/pricing?a=1', selector: 'button.buy', x, y, doc_w: 1000, doc_h: 2000 } });
  const sess = { did: 'h1', at: noon, session: 'hs1' };
  await insert(pid, [
    click(500, 100), click(500, 100), click(500, 100), click(0, 0), click(5000, 100),
    click(10, 10, '$rageclick'), click(10, 10, '$rageclick'), click(20, 20, '$deadclick'), click(30, 30, '$errorclick'),
    { ...sess, name: '$scroll_depth', props: { url: '/pricing', max_pct: 50 } }, { ...sess, name: '$scroll_depth', props: { url: '/pricing', max_pct: 100 } }, { ...sess, name: '$scroll_depth', props: { url: '/pricing', max_pct: 100 } },
    { ...sess, name: '$pageview', props: { url: 'https://example.com/pricing', viewport_w: 1280 } },
    // A phone: 390 px wide, so its clicks sit on another grid and its page views on another layout.
    ...[[195, 200], [195, 200], [10, 400]].map(([x, y]) => ({ name: '$autocapture', did: 'h2', at: noon, session: 'hs2', props: { url: 'https://example.com/pricing', selector: 'button.buy', x, y, doc_w: 390, doc_h: 800, viewport_w: 390 } })),
    // No viewport_w (older SDK): the document width decides; a native app is a phone whatever its sizes.
    { name: '$autocapture', did: 'h3', at: noon, session: 'hs3', props: { url: 'https://example.com/pricing', x: 100, y: 100, doc_w: 400, doc_h: 800 } },
    { name: '$autocapture', did: 'h4', at: noon, session: 'hs4', props: { url: 'https://example.com/pricing', x: 100, y: 100, doc_w: 1080, doc_h: 2000, platform: 'android' } },
    { name: '$scroll_depth', did: 'h2', at: noon, session: 'hs2', props: { url: '/pricing', max_pct: 25, viewport_w: 390 } },
    // The SDK reports a page view a second time with `resumed: true` when the reader scrolls further after leaving the tab: not another view.
    { ...sess, name: '$scroll_depth', props: { url: '/pricing', max_pct: 90, resumed: true } },
    { name: '$scroll_depth', did: 'h2', at: noon, session: 'hs2', props: { url: '/pricing', max_pct: 60, viewport_w: 390, resumed: true } },
    { name: '$pageview', did: 'h2', at: new Date(noon.getTime() + 3_600_000), session: 'hs2', props: { url: 'https://example.com/pricing', viewport_w: 390 } },
  ]);
  const agg = await A.client.req('POST', api('/heatmaps/aggregate', pid), { day: yesterday });
  assert.equal(agg.status, 200, agg.text);
  const range = `dateFrom=${yesterday}&dateTo=${yesterday}`;
  const c = (await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/pricing&${range}&device=desktop`, pid))).json;
  assert.equal(c.grid, 500);
  assert.equal(c.device, 'desktop');
  assert.deepEqual(c.points.map((p: any) => [p.x, p.y, p.count]), [[250, 25, 3], [0, 0, 1], [499, 25, 1]]);
  assert.deepEqual(c.devices, { desktop: 5, mobile: 5 }, 'clicks per device, whichever one is shown');
  const m = (await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/pricing&${range}&device=mobile`, pid))).json;
  assert.equal(m.total, 5);
  // 195 / 390 and 200 / 800 -> the middle column, a quarter down; the 400 px document and the android click land on their own grids
  assert.deepEqual(m.points.map((p: any) => [p.x, p.y, p.count]), [[250, 125, 2], [12, 250, 1], [46, 25, 1], [125, 62, 1]]);
  const all = (await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/pricing&${range}`, pid))).json;
  assert.equal(all.total, 10, 'without a device every layout is summed (API compatibility)');
  assert.equal(all.device, null);
  assert.equal((await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/pricing&${range}&device=tablet`, pid))).status, 400);
  const s = (await A.client.req('GET', api(`/heatmaps/scroll?urlPattern=/pricing&${range}&device=desktop`, pid))).json;
  assert.equal(s.total, 3);
  assert.deepEqual([s.depth[10].share, s.depth[15].share], [1, 2 / 3]); // 50 % and 75 %
  const sm = (await A.client.req('GET', api(`/heatmaps/scroll?urlPattern=/pricing&${range}&device=mobile`, pid))).json;
  assert.deepEqual([sm.total, sm.depth[5].share, sm.depth[6].share], [1, 1, 0]);
  const fr = (await A.client.req('GET', api(`/heatmaps/frustration?dateFrom=${at(0).toISOString()}`, pid))).json;
  assert.deepEqual([fr[0].path, fr[0].rageClicks, fr[0].deadClicks, fr[0].errorClicks, fr[0].sessions, fr[0].selectors[0].selector], ['/pricing', 2, 1, 1, 1, 'button.buy']);
  assert.deepEqual(fr[0].selectors[0], { selector: 'button.buy', rageClicks: 2, deadClicks: 1, errorClicks: 1 });
  // tenant isolation: another org's project never sees these counts (RLS)
  assert.equal((await B.client.req('GET', api(`/heatmaps/frustration?dateFrom=${at(0).toISOString()}`, pid))).status, 404);
  // snapshot: the chunk holding the rrweb FullSnapshot of a replayed session
  assert.equal((await A.client.req('GET', api('/heatmaps/snapshot?urlPattern=/pricing', pid))).status, 404);
  const { S3Service } = await import('../core/s3.service.js');
  const key = `o/${A.orgId}/p/${pid}/s/hs1/0.json.gz`;
  // The recorder is loaded lazily: on a landing page its first chunk starts after the $pageview (here 700 ms later).
  const rec = noon.getTime() + 700;
  await h.app.get(S3Service).put(key, gzipSync(JSON.stringify({ events: [{ type: 4, timestamp: rec }, { type: 2, timestamp: rec + 5, data: {} }] })), 'application/json', 'gzip');
  await h.owner.query(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot) VALUES ($1, $2, 'hs1', 0, 'dom', $3, 10, $4, $5, 'x', true)`, [pid, A.orgId, key, new Date(rec).toISOString(), new Date(rec + 5).toISOString()]);
  for (const pattern of ['/pricing', '/pricing/', 'https://example.com/pricing?a=1']) {
    const snap = await A.client.req('GET', api(`/heatmaps/snapshot?urlPattern=${encodeURIComponent(pattern)}`, pid));
    assert.equal(snap.status, 200, `${pattern}: ${snap.text}`);
    assert.deepEqual([snap.json.sessionId, snap.json.seq, snap.json.showSeq, snap.json.showAt, snap.json.href], ['hs1', 0, 0, new Date(rec + 5 + 1000).toISOString(), 'https://example.com/pricing']);
  }
  const slash = (await A.client.req('GET', api(`/heatmaps/clicks?urlPattern=/pricing/&${range}&device=desktop`, pid))).json;
  assert.equal(slash.total, 5, 'a trailing slash in the pattern still matches /pricing');
  // The replayed session viewed the page on a desktop (1280 px): a mobile heatmap must not be drawn on its layout.
  assert.equal((await A.client.req('GET', api('/heatmaps/snapshot?urlPattern=/pricing&device=mobile', pid))).status, 404);
  assert.equal((await A.client.req('GET', api('/heatmaps/snapshot?urlPattern=/pricing&device=desktop', pid))).json.sessionId, 'hs1');
});

