import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { UnstorableTextInterceptor, hasUnstorableText, isStorableText } from './text.js';

test('isStorableText: NUL and lone surrogates are refused, pairs and plain text kept', () => {
  assert.ok(isStorableText(''));
  assert.ok(isStorableText('héllo 😀 日本'));
  assert.ok(!isStorableText('a\u0000b'));
  assert.ok(!isStorableText('\u0000'));
  assert.ok(!isStorableText('\ud800'), 'lone high surrogate');
  assert.ok(!isStorableText('\udc00'), 'lone low surrogate');
  assert.ok(!isStorableText('\udc00\ud800'), 'reversed pair');
  assert.ok(!isStorableText('😀'.slice(0, 1)), 'a pair cut in half');
});

test('hasUnstorableText: keys, values, arrays and nesting are all scanned', () => {
  assert.ok(!hasUnstorableText(undefined));
  assert.ok(!hasUnstorableText(null));
  assert.ok(!hasUnstorableText({ a: [1, 'x', { b: true }], c: '😀' }));
  assert.ok(hasUnstorableText({ a: 'x\u0000' }));
  assert.ok(hasUnstorableText({ 'k\u0000': 1 }), 'a key');
  assert.ok(hasUnstorableText({ a: [{ b: [{ c: '\ud83d' }] }] }), 'deep value');
  assert.ok(hasUnstorableText(['ok', '\u0000']));
  assert.ok(!hasUnstorableText(Buffer.from([0, 1, 2])), 'a raw body is not text');
});

test('hasUnstorableText: a 200 000-level nesting neither overflows the stack nor passes for text', () => {
  let deep: unknown = 'leaf';
  for (let i = 0; i < 200_000; i++) deep = [deep];
  assert.ok(!hasUnstorableText(deep));
  let bad: unknown = '\u0000';
  for (let i = 0; i < 200_000; i++) bad = { a: bad };
  assert.ok(hasUnstorableText(bad));
});

test('UnstorableTextInterceptor: 400 on a body or a query with a NUL, the raw bodies of /i/v1 are left alone', () => {
  const run = (req: Record<string, unknown>) => {
    const ctx = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
    let reached = false;
    new UnstorableTextInterceptor().intercept(ctx, { handle: () => { reached = true; return null as never; } } as CallHandler);
    return reached;
  };
  assert.equal(run({ query: {}, body: { a: 'x' } }), true);
  assert.equal(run({ query: {} }), true, 'a GET has no body');
  assert.equal(run({ query: {}, body: Buffer.from('a\u0000b') }), true);
  assert.throws(() => run({ query: {}, body: { filters: { properties: [{ key: 'a\u0000', op: 'eq', value: 1 }] } } }), BadRequestException);
  assert.throws(() => run({ query: { q: 'a\u0000' }, body: undefined }), BadRequestException);
  assert.throws(() => run({ query: { cursor: '\ud800' }, body: undefined }), BadRequestException);
});
