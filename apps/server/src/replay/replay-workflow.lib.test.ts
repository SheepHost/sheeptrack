import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRUSTRATED_MIN_SCORE, frustrationScore, sanitizeFilters } from './replay-workflow.lib.js';

test('frustration score weighs rage 3, dead 1, error click 4, error 2', () => {
  assert.equal(frustrationScore({ rage: 0, dead: 0, errorClick: 0, errors: 0 }), 0);
  assert.equal(frustrationScore({ rage: 1, dead: 2, errorClick: 1, errors: 3 }), 3 + 2 + 4 + 6);
  assert.ok(frustrationScore({ rage: 1, dead: 0, errorClick: 0, errors: 1 }) >= FRUSTRATED_MIN_SCORE);
  assert.ok(frustrationScore({ rage: 0, dead: 4, errorClick: 0, errors: 0 }) < FRUSTRATED_MIN_SCORE);
  assert.equal(frustrationScore({ rage: 2 ** 30, dead: 0, errorClick: 0, errors: 0 }), 2147483647);
});

test('saved filters keep short scalar query params and drop pagination / unknown shapes', () => {
  assert.deepEqual(sanitizeFilters({ url: '/cart', durMin: 30, rageClick: true, cursor: 'x', limit: '5', playlist: 'p', 'bad key': 'x', nested: { a: 1 }, empty: '', long: 'x'.repeat(501) }),
    { url: '/cart', durMin: '30', rageClick: 'true' });
  assert.deepEqual(sanitizeFilters(null), {});
  assert.deepEqual(sanitizeFilters(['a']), {});
});
