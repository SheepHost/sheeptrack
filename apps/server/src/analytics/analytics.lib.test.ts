import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIds } from '../cohorts/cohorts.service.js';
import { dayRange } from '../heatmaps/heatmaps.service.js';
import { validationErrors } from './analytics.service.js';
import { FiltersDto } from './dto.js';
import { QueryError, globToRegex } from './sql/common.js';
import { listEvents } from './sql/events.js';
import { oddsRatio } from './sql/correlation.js';
import { evalFormula } from './sql/trends.js';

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
  assert.deepEqual(dayRange('2026-11-01', '2026-11-01'), { from: '2026-11-01', to: '2026-11-01' });
  assert.deepEqual(dayRange(undefined, '2026-11-01'), { from: '2026-10-02', to: '2026-11-01' });
  assert.throws(() => dayRange('2026-11-02', '2026-11-01'), /before/);
  assert.throws(() => dayRange('2024-01-01', '2026-11-01'), /400 days/);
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
