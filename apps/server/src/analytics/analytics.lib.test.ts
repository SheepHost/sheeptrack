import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIds } from '../cohorts/cohorts.service.js';
import { dayRange } from '../heatmaps/heatmaps.service.js';
import { validationErrors } from './analytics.service.js';
import { FiltersDto } from './dto.js';
import { QueryError, globToRegex } from './sql/common.js';
import { listEvents } from './sql/events.js';
import { oddsRatio } from './sql/correlation.js';
import { MAX_TREND_POINTS, evalFormula, trendPoints } from './sql/trends.js';
import { funnelScanEnd, lagSince, strictChain, type FunnelSpec } from './sql/funnel.js';

test('formulas: precedence, parentheses, null and division by zero', () => {
  assert.equal(evalFormula('A/B', { A: 3, B: 2 }), 1.5);
  assert.equal(evalFormula('(A-B)/A*100', { A: 50, B: 40 }), 20);
  assert.equal(evalFormula('A+B*2', { A: 1, B: 3 }), 7);
  assert.equal(evalFormula('A/B', { A: 1, B: 0 }), null);
  assert.equal(evalFormula('A+B', { A: 1, B: null }), null);
  assert.throws(() => evalFormula('A/C', { A: 1, B: 2 }));
  assert.throws(() => evalFormula('A; DROP', { A: 1 }));
});

test('odds ratio: plain, and +0.5 correction only when a cell is zero', () => {
  assert.equal(oddsRatio(4, 1, 1, 6), 24);
  assert.equal(oddsRatio(2, 0, 1, 1), (2.5 * 1.5) / (0.5 * 1.5));
});

test('URL globs', () => {
  const re = new RegExp(globToRegex('/products/*'));
  assert.ok(re.test('/products/42') && !re.test('/products/42/edit') && !re.test('/products'));
  assert.ok(new RegExp(globToRegex('/docs/**')).test('/docs/a/b'));
  assert.ok(!new RegExp(globToRegex('/a.b')).test('/aXb'));
});

test('cohort CSV import: header, quotes, duplicates', () => {
  assert.deepEqual(parseIds('distinct_id\n"a"\nb, c\r\na\n'), ['a', 'b', 'c']);
});

test('heatmap day range: one day allowed, reversed or > 400 days refused', () => {
  assert.deepEqual(dayRange('UTC', '2026-11-01', '2026-11-01'), { from: '2026-11-01', to: '2026-11-01' });
  assert.deepEqual(dayRange('UTC', undefined, '2026-11-01'), { from: '2026-10-02', to: '2026-11-01' });
  assert.throws(() => dayRange('UTC', '2026-11-02', '2026-11-01'), /before/);
  assert.throws(() => dayRange('UTC', '2024-01-01', '2026-11-01'), /400 days/);
  // Instants (what the dashboard sends) name the days of the project's zone, `to` is exclusive.
  assert.deepEqual(dayRange('Europe/Paris', '2026-12-13T23:00:00.000Z', '2026-12-14T23:00:00.000Z'), { from: '2026-12-14', to: '2026-12-14' });
  assert.deepEqual(dayRange('America/New_York', '2026-12-14T05:00:00.000Z', '2026-12-16T05:00:00.000Z'), { from: '2026-12-14', to: '2026-12-15' });
  assert.deepEqual(dayRange('America/New_York', '2026-12-01', '2026-12-02'), { from: '2026-12-01', to: '2026-12-02' }, 'days stay the days given');
  assert.deepEqual(dayRange('America/New_York', undefined, '2026-11-01'), { from: '2026-10-02', to: '2026-11-01' });
  assert.deepEqual(dayRange('Pacific/Auckland', '2026-12-01', undefined, new Date('2026-12-02T12:00:00Z')), { from: '2026-12-01', to: '2026-12-03' }, 'up to today there');
  assert.deepEqual(dayRange('UTC', '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z'), { from: '2026-12-01', to: '2026-12-01' });
});

test('GET /events filters: property operators and cohort ids validated like body filters', async () => {
  assert.deepEqual(await validationErrors(FiltersDto, { properties: [{ key: 'plan', op: 'eq', value: 'pro' }], cohortIds: ['3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c'] }), []);
  assert.deepEqual((await validationErrors(FiltersDto, { properties: [{ key: 'plan', op: 'drop' }] })).map((e) => e.split(':')[0]), ['properties']);
  assert.deepEqual((await validationErrors(FiltersDto, { properties: { key: 'plan' } })).map((e) => e.split(':')[0]), ['properties']);
  assert.deepEqual((await validationErrors(FiltersDto, { cohortIds: ['nope'] })).map((e) => e.split(':')[0]), ['cohortIds']);
});

test('events cursor: garbage or a non-uuid id is a QueryError (400), checked before any SQL', async () => {
  const run = async () => { throw new Error('no SQL expected'); };
  const q = { filters: { from: new Date(0), to: new Date() }, limit: 10 };
  const scope = { orgId: 'o', projectId: 'p', tz: 'UTC' };
  for (const raw of ['garbage', '2026-01-01T00:00:00Z|x', 'nope|3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c']) {
    await assert.rejects(listEvents(run, scope, { ...q, cursor: Buffer.from(raw).toString('base64url') }), QueryError);
  }
});

/** The CTE `name AS (...)` of a chain, as SQL text (stages are separated by "), <name> AS ("). */
/** Where the CTE `name AS (` starts: at the beginning of the text or after ", " (plain string search, no dynamic regex). */
const defAt = (ctes: string, name: string): number => {
  const head = `${name} AS (`;
  if (ctes.startsWith(head)) return 0;
  const i = ctes.indexOf(`, ${head}`);
  return i < 0 ? -1 : i + 2;
};
const cte = (ctes: string, name: string): string => {
  const start = defAt(ctes, name);
  assert.ok(start >= 0, `${name} is defined`);
  const next = ctes.slice(start + 2).search(/\), [a-z]\d+ AS \(/);
  return next < 0 ? ctes.slice(start) : ctes.slice(start, start + 2 + next + 1);
};
const chain = (names: string[]) => {
  const q: FunnelSpec = { filters: { from: new Date(0), to: new Date(1) }, steps: names.map((n) => ({ event: n.replace('?', ''), optional: n.endsWith('?') })) };
  return strictChain(q, false).ctes.sql;
};

test('strict chain: without optional steps, each stage chains on the one before and no bound is computed', () => {
  const c = chain(['a', 'b', 'c']);
  assert.match(cte(c, 's2'), /FROM s1 p JOIN se x/);
  assert.match(cte(c, 's3'), /FROM s2 p JOIN se x/);
  assert.doesNotMatch(c, /LEFT JOIN/);
});

test('strict chain: a required step chains on the previous required step, never on an optional one', () => {
  const c = chain(['a', 'b?', 'c', 'd?', 'e?', 'f']);
  assert.match(cte(c, 's3'), /FROM s1 p JOIN se x/, 'c follows a, whatever b did');
  assert.match(cte(c, 's6'), /FROM s3 p JOIN se x/, 'f follows c');
  // Optional stages: each starts where the stage before it ended (in order), bounded by the event matched for the next required step.
  assert.match(cte(c, 's2'), /FROM s1 p LEFT JOIN s3 n ON n.uid = p.uid AND n.bd = p.bd\s+LEFT JOIN se x/);
  assert.match(cte(c, 's2'), /\(x.ts, x.eid\) < \(n.cur, n.curid\)/);
  assert.match(cte(c, 's4'), /FROM s3 p LEFT JOIN s6 n/);
  assert.match(cte(c, 's5'), /FROM s4 p LEFT JOIN s6 n/, 'e comes after d when d was done');
  // Every CTE is defined before it is read: required stages, then the optional stages.
  const order = ['s1', 's3', 's6', 's2', 's4', 's5'].map((n) => defAt(c, n));
  assert.deepEqual([...order].sort((x, y) => x - y), order);
});

test('trend size: buckets (span / interval + 2) x series x breakdown values, checked before any query', () => {
  const from = new Date(Date.UTC(2026, 0, 1));
  const q = (hours: number, series: number, limit?: number) => ({
    filters: { from, to: new Date(from.getTime() + hours * 3600_000) }, interval: 'hour' as const,
    series: Array.from({ length: series }, (_, i) => ({ id: String.fromCharCode(65 + i), event: 'e' })),
    breakdown: limit === undefined ? undefined : { property: 'p', limit },
  });
  assert.equal(trendPoints(q(1, 1)), 3);
  assert.equal(trendPoints(q(1998, 5, 50)), MAX_TREND_POINTS);
  assert.equal(trendPoints(q(1999, 5, 50)), MAX_TREND_POINTS + 250);
  assert.equal(trendPoints({ ...q(24, 1), breakdown: { property: 'p' } }), 26 * 10, 'default of 10 breakdown values');
  assert.equal(trendPoints(q(24, 1, 500)), 26 * 50, 'a breakdown never keeps more than 50 values');
  assert.equal(trendPoints({ ...q(400 * 24, 5, 10), interval: 'day' }), 402 * 50);
  assert.equal(trendPoints({ ...q(24, 5), formula: 'A/B' }), 26 * 6, 'a formula is one more series');
  assert.equal(trendPoints({ ...q(24, 5, 10), formula: 'A/B' }), 26 * 50, 'no formula series with a breakdown');
});

test('funnel comparison: the previous period gets the time to convert of the current one, never more than the window', () => {
  const DAY = 86400_000, to = new Date(Date.now() - 20 * DAY);
  const end = (over: Partial<FunnelSpec>) => (funnelScanEnd({ filters: { from: new Date(to.getTime() - 7 * DAY), to }, steps: [{ event: 'a' }, { event: 'b' }], ...over }).getTime() - to.getTime()) / DAY;
  assert.equal(end({}), 14, 'on its own: the whole window');
  assert.equal(end({ maxLagMs: 2 * DAY }), 2, 'compared with a period that ended two days ago');
  assert.equal(end({ maxLagMs: 30 * DAY }), 14);
  assert.equal(end({ maxLagMs: 0 }), 0, 'compared with a period that ends now');
  assert.equal(lagSince(new Date(1000), 5000), 4000);
  assert.equal(lagSince(new Date(9000), 5000), 0, 'a period still running');
});
