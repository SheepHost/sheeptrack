import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimEndChar } from './trim.js';

test('trimEndChar: drops the whole run at the end, nothing else', () => {
  assert.equal(trimEndChar('', '/'), '');
  assert.equal(trimEndChar('/', '/'), '');
  assert.equal(trimEndChar('////', '/'), '');
  assert.equal(trimEndChar('a', '/'), 'a');
  assert.equal(trimEndChar('a/', '/'), 'a');
  assert.equal(trimEndChar('a///', '/'), 'a');
  assert.equal(trimEndChar('/a/b//', '/'), '/a/b');
  assert.equal(trimEndChar('a/ ', '/'), 'a/ ', 'only a run that ends the string');
  assert.equal(trimEndChar('stats.example.com..', '.'), 'stats.example.com');
  assert.equal(trimEndChar('a.b', '.'), 'a.b');
});

test('trimEndChar: linear on long runs that are not at the end (what made /x+$/ quadratic)', () => {
  for (const [s, ch, want] of [
    ['.'.repeat(100_000) + 'x', '.', '.'.repeat(100_000) + 'x'],
    ['/'.repeat(100_000) + 'a', '/', '/'.repeat(100_000) + 'a'],
    ['a' + '/'.repeat(100_000), '/', 'a'],
    ['-.'.repeat(50_000) + '-', '.', '-.'.repeat(50_000) + '-'],
  ] as const) {
    const t = performance.now();
    assert.equal(trimEndChar(s, ch), want);
    assert.ok(performance.now() - t < 500, `${s.length} characters took ${performance.now() - t} ms`);
  }
});
