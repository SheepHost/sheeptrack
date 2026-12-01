import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validationErrors } from './analytics.service.js';
import { FiltersDto, PathsQueryDto, RetentionQueryDto, AttributionQueryDto, LifecycleQueryDto } from './dto.js';
import { QueryError, propFilterSql, type PropFilter } from './sql/common.js';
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
    assert.match(r.text, new RegExp(`jsonb_typeof\\(e.props -> \\$1::text\\) = 'number'.* ${sym.replace(/[<>=]/g, (c) => c)} \\$3::numeric$`), op);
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
