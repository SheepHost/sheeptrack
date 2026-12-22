import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFilters, validationErrors } from './analytics.service.js';
import { FiltersDto, PathsQueryDto, RetentionQueryDto, AttributionQueryDto, LifecycleQueryDto } from './dto.js';
import { QueryError, factsApply, previousPeriod, propFilterSql, whereSql, type PropFilter } from './sql/common.js';
import { evalFormula } from './sql/trends.js';
import { listEvents } from './sql/events.js';

test('propFilterSql: a NUL or a lone surrogate in the key or the operand is a QueryError (400), not a database error (500)', () => {
  for (const f of [
    { key: 'a\u0000', op: 'eq', value: 'x' }, { key: 'a', op: 'eq', value: 'x\u0000' }, { key: 'a', op: 'in', value: ['ok', '\u0000'] },
    { key: 'a', op: 'contains', value: '\ud800' }, { key: '\udc00', op: 'set' },
  ] satisfies PropFilter[]) assert.throws(() => propFilterSql(f), QueryError, JSON.stringify(f));
  assert.doesNotThrow(() => propFilterSql({ key: 'emoji', op: 'eq', value: '😀' }));
});

const props = (...properties: object[]) => validationErrors(FiltersDto, { properties });
const bad = async (...f: object[]) => assert.notDeepEqual(await props(...f), [], JSON.stringify(f));
const good = async (...f: object[]) => assert.deepEqual(await props(...f), [], JSON.stringify(f));

test('property filter DTO: an operand is required except for set / not_set, comparisons need a finite number', async () => {
  await good({ key: 'a', op: 'set' }, { key: 'a', op: 'not_set' }, { key: 'a', op: 'set', value: 'ignored' });
  await good({ key: 'a', op: 'eq', value: 'x' }, { key: 'a', op: 'eq', value: '' }, { key: 'a', op: 'neq', value: 0 }, { key: 'a', op: 'eq', value: false }, { key: 'a', op: 'contains', value: 'x' });
  await good({ key: 'a', op: 'gt', value: 1 }, { key: 'a', op: 'gte', value: -2.5 }, { key: 'a', op: 'lt', value: '3' }, { key: 'a', op: 'lte', value: 0 });
  await good({ key: 'a', op: 'in', value: ['a', 1, true] }, { key: 'a', op: 'in', value: 'single' });
  for (const op of ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'in']) {
    await bad({ key: 'a', op }); // no operand
    await bad({ key: 'a', op, value: null });
  }
  for (const op of ['gt', 'gte', 'lt', 'lte']) {
    for (const value of ['', ' ', 'abc', NaN, Infinity, '1e999', {}, [], true, [1]]) await bad({ key: 'a', op, value });
  }
  await bad({ key: 'a', op: 'eq', value: {} }, { key: 'a', op: 'eq', value: ['x'] }, { key: 'a', op: 'eq', value: 'x'.repeat(1001) });
  await bad({ key: 'a', op: 'in', value: [] }, { key: 'a', op: 'in', value: [{}] }, { key: 'a', op: 'in', value: Array(101).fill('x') });
  await good({ key: 'a', op: 'in', value: Array(100).fill('x') }, { key: 'a', op: 'eq', value: 'x'.repeat(1000) });
});

test('propFilterSql: operators build the expected SQL and bind the operand (never inline it)', () => {
  const q = (f: PropFilter) => { const s = propFilterSql(f); return { text: s.text.replace(/\s+/g, ' '), values: s.values }; };
  assert.deepEqual(q({ key: 'k', op: 'eq', value: 5 }), { text: "(e.props ->> $1::text) = $2::text", values: ['k', '5'] });
  assert.deepEqual(q({ key: 'k', op: 'neq', value: 'x' }), { text: '(e.props ->> $1::text) IS DISTINCT FROM $2::text', values: ['k', 'x'] });
  assert.deepEqual(q({ key: 'k', op: 'contains', value: "a'b%" }), { text: 'strpos(lower((e.props ->> $1::text)), lower($2::text)) > 0', values: ['k', "a'b%"] });
  assert.deepEqual(q({ key: 'k', op: 'in', value: ['a', 2] }), { text: '(e.props ->> $1::text) = ANY($2::text[])', values: ['k', ['a', '2']] });
  assert.deepEqual(q({ key: 'k', op: 'in', value: 'solo' }), { text: '(e.props ->> $1::text) = ANY($2::text[])', values: ['k', ['solo']] }, 'a scalar is a list of one');
  assert.deepEqual(q({ key: 'k', op: 'set' }), { text: '(e.props ->> $1::text) IS NOT NULL', values: ['k'] });
  assert.deepEqual(q({ key: 'k', op: 'not_set' }), { text: '(e.props ->> $1::text) IS NULL', values: ['k'] });
  for (const [op, sym] of [['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<=']] as const) {
    const r = q({ key: 'k', op, value: '2.5' });
    assert.ok(r.text.includes("jsonb_typeof(e.props -> $1::text) = 'number'") && r.text.endsWith(` ${sym} $3::numeric`), `${op}: ${r.text}`);
    assert.deepEqual(r.values, ['k', 'k', 2.5], 'a number: a text-only property never matches a comparison');
  }
  assert.throws(() => propFilterSql({ key: 'k', op: 'eq' }), QueryError, 'no operand');
  assert.throws(() => propFilterSql({ key: 'k', op: 'gt', value: 'abc' }), QueryError);
  assert.throws(() => propFilterSql({ key: 'k', op: 'drop' as never, value: 1 }), /Unknown operator|needs/);
});

test('formulas: a malformed expression is a QueryError (400), never NaN', () => {
  const v = { A: 4, B: 2 };
  for (const bad of ['A+', 'A-', 'A*', '()', '(A', '(A+B', 'A)', 'A B', 'AB', '2 3', '*A', '/A', 'A+*B', 'A+()', '(', ')', '+', '-', '1.2.3']) {
    assert.throws(() => evalFormula(bad, v), QueryError, bad);
  }
  assert.throws(() => evalFormula('C+A', v), /Unknown series C/);
  assert.equal(evalFormula('(A)', v), 4);
  assert.equal(evalFormula('-A+B', v), -2);
  assert.equal(evalFormula('A*-B', v), -8);
  assert.equal(evalFormula('((A+B)*2)', v), 12);
  assert.equal(evalFormula('A/B+1', v), 3);
  assert.equal(evalFormula('A / B', v), 2, 'spaces are ignored');
  assert.equal(evalFormula('A/0', v), null);
  assert.equal(evalFormula('0.5*A', v), 2);
});

test('events cursor: a date Date.parse accepts but PostgreSQL does not is a QueryError before any SQL', async () => {
  const run = async () => { throw new Error('no SQL expected'); };
  const scope = { orgId: 'o', projectId: 'p', tz: 'UTC' };
  const id = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c';
  const q = { filters: { from: new Date(0), to: new Date() }, limit: 10 };
  for (const ts of ['1', '2026', '2026-01-01', '2026-02-31T00:00:00.000Z', '2026-01-01T00:00:00Z', '2026-13-01T00:00:00.000Z', 'Jan 1 2026', '2026-01-01T00:00:00.000+01:00', ' 2026-01-01T00:00:00.000Z']) {
    await assert.rejects(listEvents(run, scope, { ...q, cursor: Buffer.from(`${ts}|${id}`).toString('base64url') }), QueryError, ts);
  }
  let sql = '';
  await listEvents(async (s) => { sql = s.text; return []; }, scope, { ...q, cursor: Buffer.from(`2026-01-01T00:00:00.000Z|${id}`).toString('base64url') });
  assert.match(sql, /\(e\.ts, e\.id\) < \(/, 'a cursor as issued still pages');
});

test('DTOs: event names of retention, attribution, lifecycle and paths are bounded', async () => {
  const long = 'x'.repeat(201);
  const names = (e: string[]) => e.map((x) => x.split(':')[0]);
  assert.deepEqual(names(await validationErrors(RetentionQueryDto, { startEvent: long, returnEvent: 'b', period: 'day' })), ['startEvent']);
  assert.deepEqual(names(await validationErrors(RetentionQueryDto, { startEvent: 'a', returnEvent: long, period: 'day' })), ['returnEvent']);
  assert.deepEqual(names(await validationErrors(AttributionQueryDto, { conversionEvent: long, dimension: 'source' })), ['conversionEvent']);
  assert.deepEqual(names(await validationErrors(LifecycleQueryDto, { event: long, interval: 'day' })), ['event']);
  assert.deepEqual(names(await validationErrors(PathsQueryDto, { events: ['ok', long] })), ['events']);
  assert.deepEqual(await validationErrors(RetentionQueryDto, { startEvent: 'x'.repeat(200), returnEvent: 'b', period: 'day' }), []);
});

// ---------- resolveFilters ----------

const DAYMS = 86_400_000;
const NOW = new Date('2026-11-20T12:00:00.000Z');

test('resolveFilters: default window, lastDays, explicit bounds, and the refusals (from >= to, over 400 days)', () => {
  const day = (f: { from: Date; to: Date }) => (f.to.getTime() - f.from.getTime()) / DAYMS;
  const d = resolveFilters(undefined, 'UTC', NOW);
  assert.deepEqual([d.from.toISOString(), d.to.toISOString()], ['2026-10-22T00:00:00.000Z', NOW.toISOString()], 'default: 30 days, today included');
  assert.equal(resolveFilters({ lastDays: 7 }, 'UTC', NOW).from.toISOString(), '2026-11-14T00:00:00.000Z');
  assert.equal(day(resolveFilters({ lastDays: 1 }, 'UTC', NOW)), 1, 'one day is the last 24 hours');
  assert.equal(day(resolveFilters({ lastDays: 400 }, 'UTC', NOW)), 399.5, '400 days is the longest');
  // lastHours: a window shorter than a day that stays relative; lastDays wins when both are given, explicit bounds win over both
  assert.equal((resolveFilters({ lastHours: 1 }, 'UTC', NOW).to.getTime() - resolveFilters({ lastHours: 1 }, 'UTC', NOW).from.getTime()), 3600_000);
  assert.equal(resolveFilters({ lastHours: 48 }, 'UTC', NOW).from.toISOString(), '2026-11-18T12:00:00.000Z');
  assert.equal(day(resolveFilters({ lastHours: 5, lastDays: 3 }, 'UTC', NOW)), 2.5);
  assert.equal(resolveFilters({ lastHours: 1, dateFrom: '2026-11-19T00:00:00.000Z' }, 'UTC', NOW).from.toISOString(), '2026-11-19T00:00:00.000Z');
  assert.equal(resolveFilters({ lastHours: 2, dateTo: '2026-11-10T00:00:00.000Z' }, 'UTC', NOW).from.toISOString(), '2026-11-09T22:00:00.000Z');
  // dateTo alone: 30 days before it. dateFrom alone: until now.
  assert.equal(resolveFilters({ dateTo: '2026-06-30T00:00:00.000Z' }, 'UTC', NOW).from.toISOString(), '2026-05-31T00:00:00.000Z');
  assert.equal(resolveFilters({ dateFrom: '2026-11-10T00:00:00.000Z' }, 'UTC', NOW).to.toISOString(), NOW.toISOString());
  // Explicit bounds win over lastDays; the upper bound is exclusive, so a single day is [d, d+1).
  const w = resolveFilters({ dateFrom: '2026-11-01T00:00:00.000Z', dateTo: '2026-11-02T00:00:00.000Z', lastDays: 5 }, 'UTC', NOW);
  assert.deepEqual([w.from.toISOString(), w.to.toISOString()], ['2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z']);
  // Exactly 400 days passes, one millisecond more does not.
  const edge = (ms: number) => () => resolveFilters({ dateFrom: new Date(NOW.getTime() - ms).toISOString(), dateTo: NOW.toISOString() }, 'UTC', NOW);
  assert.doesNotThrow(edge(400 * DAYMS));
  assert.throws(edge(400 * DAYMS + 1), /400 days/);
  assert.throws(() => resolveFilters({ lastDays: 401 }, 'UTC', NOW), /400 days/);
  assert.throws(() => resolveFilters({ dateFrom: '2020-01-01T00:00:00.000Z' }, 'UTC', NOW), /400 days/, 'dateFrom alone, far in the past');
  // from >= to
  const t = '2026-11-01T00:00:00.000Z';
  for (const f of [{ dateFrom: t, dateTo: t }, { dateFrom: '2026-11-02T00:00:00.000Z', dateTo: t }, { dateFrom: '2027-01-01T00:00:00.000Z' }]) {
    assert.throws(() => resolveFilters(f, 'UTC', NOW), (e: { status?: number; message: string }) => e.status === 400 && /before/.test(e.message), JSON.stringify(f));
  }
  // The rest of the filters travel untouched.
  const f = resolveFilters({ environment: 'dev', appVersion: '1.2.3', cohortIds: ['a'], excludeCohortIds: ['b'], properties: [{ key: 'k', op: 'set' }] }, 'UTC', NOW);
  assert.deepEqual([f.environment, f.appVersion, f.cohortIds, f.excludeCohortIds, f.properties], ['dev', '1.2.3', ['a'], ['b'], [{ key: 'k', op: 'set' }]]);
});

// ---------- whereSql ----------

const scope = { orgId: 'org', projectId: 'proj', tz: 'UTC' };
const base = { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-11-02T00:00:00Z') };
const w = (f: object, facts = false) => { const s = whereSql(scope, { ...base, ...f }, [], facts); return { text: s.text.replace(/\s+/g, ' '), values: s.values }; };

test('resolveFilters: lastDays starts at midnight in the zone of the project, also across a clock change', () => {
  const from = (tz: string, lastDays: number, now: string) => resolveFilters({ lastDays }, tz, new Date(now)).from.toISOString();
  // 00:30 on the 21st in Paris is still the 20th in UTC and in New York.
  assert.equal(from('Europe/Paris', 7, '2026-12-20T23:30:00.000Z'), '2026-12-14T23:00:00.000Z');
  assert.equal(from('America/New_York', 7, '2026-12-20T23:30:00.000Z'), '2026-12-14T05:00:00.000Z');
  assert.equal(from('Europe/Paris', 7, '2026-10-28T12:00:00.000Z'), '2026-10-21T22:00:00.000Z', 'summer time on the 22nd, winter time on the 28th');
  assert.equal(from('Europe/Paris', 7, '2026-12-20T23:00:00.000Z'), '2026-12-13T23:00:00.000Z', 'asked at midnight sharp: the 7 whole days before');
  // 400 whole days that gain an hour when the clocks go back are still 400 days.
  assert.doesNotThrow(() => resolveFilters({ dateFrom: '2025-09-30T22:00:00.000Z', dateTo: '2026-11-04T23:00:00.000Z' }, 'Europe/Paris', NOW));
  assert.throws(() => resolveFilters({ dateFrom: '2025-09-29T22:00:00.000Z', dateTo: '2026-11-04T23:00:00.000Z' }, 'Europe/Paris', NOW), /400 days/);
});

test('previousPeriod: whole days are compared with whole days, a running period up to the same time', () => {
  const prev = (from: string, to: string, tz = 'Europe/Paris') => { const p = previousPeriod({ from: new Date(from), to: new Date(to) }, tz); return [p.from.toISOString(), p.to.toISOString()]; };
  // "last 7 days" at 13:00: the 7 days before, up to 13:00 of the last one. The gap between the two is what the current day has not lived yet.
  assert.deepEqual(prev('2026-12-14T23:00:00.000Z', '2026-12-21T12:00:00.000Z'), ['2026-12-07T23:00:00.000Z', '2026-12-14T12:00:00.000Z']);
  // the same over the change of 2026-10-25: midnight and 13:00 on the clock on both sides
  assert.deepEqual(prev('2026-10-21T22:00:00.000Z', '2026-10-28T12:00:00.000Z'), ['2026-10-14T22:00:00.000Z', '2026-10-21T11:00:00.000Z']);
  // one custom day of 25 h, one of 23 h: the whole day before
  assert.deepEqual(prev('2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'), ['2026-10-23T22:00:00.000Z', '2026-10-24T22:00:00.000Z']);
  assert.deepEqual(prev('2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'), ['2026-03-27T23:00:00.000Z', '2026-03-28T23:00:00.000Z']);
  // rolling windows and hours that happen to start at midnight move by their own length
  assert.deepEqual(prev('2026-12-20T12:00:00.000Z', '2026-12-21T12:00:00.000Z'), ['2026-12-19T12:00:00.000Z', '2026-12-20T12:00:00.000Z']);
  assert.deepEqual(prev('2026-12-20T23:00:00.000Z', '2026-12-21T00:00:00.000Z'), ['2026-12-20T22:00:00.000Z', '2026-12-20T23:00:00.000Z']);
});

test('whereSql: project, period, environment, app version, cohorts and property filters, every operand bound', () => {
  const plain = w({});
  assert.equal(plain.text, 'e.project_id = $1::uuid AND e.ts >= $2::timestamptz AND e.ts < $3::timestamptz');
  assert.deepEqual(plain.values, ['proj', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z']);

  const env = w({ environment: 'dev', appVersion: '1.0' });
  assert.match(env.text, /AND e\.environment = \$4::text AND e\.props ->> 'app_version' = \$5::text$/);
  assert.deepEqual(env.values.slice(3), ['dev', '1.0']);
  assert.match(w({ appVersion: '1.0' }, true).text, /AND e\.app_version = \$4::text$/, 'the facts table has the version as a column');

  const inc = w({ cohortIds: ['c1', 'c2'] });
  assert.match(inc.text, / AND COALESCE\(il\.distinct_id, e\.distinct_id\) IN \(SELECT m\.distinct_id FROM cohort_members m JOIN cohorts co ON co\.id = m\.cohort_id AND co\.project_id = \$4::uuid WHERE m\.cohort_id = ANY\(\$5::uuid\[\]\)\)$/);
  assert.deepEqual(inc.values.slice(3), ['proj', ['c1', 'c2']], 'cohorts of THIS project only');
  const exc = w({ excludeCohortIds: ['x1'] });
  assert.match(exc.text, / AND COALESCE\(il\.distinct_id, e\.distinct_id\) NOT IN \(SELECT m\.distinct_id FROM cohort_members m JOIN cohorts co ON co\.id = m\.cohort_id AND co\.project_id = \$4::uuid WHERE m\.cohort_id = ANY\(\$5::uuid\[\]\)\)$/);
  assert.deepEqual(exc.values.slice(3), ['proj', ['x1']]);
  const both = w({ cohortIds: ['c1'], excludeCohortIds: ['x1'] });
  assert.equal((both.text.match(/cohort_members/g) ?? []).length, 2);
  assert.ok(both.text.indexOf(' IN (SELECT') < both.text.indexOf(' NOT IN (SELECT'), 'include first, exclude second: both must hold');
  assert.equal(w({ cohortIds: [], excludeCohortIds: [] }).text, plain.text, 'empty lists add nothing');

  const props = w({ properties: [{ key: 'plan', op: 'eq', value: 'pro' }, { key: 'n', op: 'gte', value: 3 }] });
  assert.equal((props.text.match(/ AND /g) ?? []).length, 2 + 2, 'two property conditions added to the three base ones');
  assert.deepEqual(props.values.slice(3), ['plan', 'pro', 'n', 'n', 3]);
  assert.throws(() => w({ properties: [{ key: 'a', op: 'set' }] }, true), /pageview_facts/, 'the facts table cannot answer arbitrary property filters');
  assert.equal(factsApply({ ...base, properties: [] }), true);
  assert.equal(factsApply({ ...base, properties: [{ key: 'a', op: 'set' }] }), false);
  assert.equal(factsApply({ ...base, environment: 'dev', cohortIds: ['c'] }), true);
});
