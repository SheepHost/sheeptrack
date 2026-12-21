import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safePath } from './safe-path.js';

test('safePath: paths of this site are kept as they are', () => {
  for (const p of ['/', '/overview', '/overview?org=1&project=2#x', '/invitation/abc-_123', '/login?redirect=https%3A%2F%2Fevil.example']) assert.equal(safePath(p), p);
});

test('safePath: anything a browser could read as another site is refused', () => {
  const bad = ['', 'overview', '//evil.example', '///evil.example', '/\\evil.example', '\\\\evil.example', '/a\\b', 'https://evil.example', 'https:/evil.example', 'javascript:alert(1)', 'data:text/html,x',
    '/\t/evil.example', '/\n/evil.example', '/\r\nSet-Cookie: a=b', ' /overview', '/a b', '/\u0000', '/\u007f', '/' + 'a'.repeat(1000)];
  for (const p of bad) assert.equal(safePath(p), undefined, JSON.stringify(p));
  for (const p of [undefined, null, 3, ['/overview'], { a: 1 }]) assert.equal(safePath(p), undefined);
});
