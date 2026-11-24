import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { ExportGate } from './export-gate.js';

test('export gate: one export per organization at a time (409), the slot is free again once released', () => {
  const g = new ExportGate(5);
  const release = g.acquire('a');
  assert.throws(() => g.acquire('a'), ConflictException);
  assert.equal(g.running, 1);
  release();
  assert.equal(g.running, 0);
  g.acquire('a')();
});

test('export gate: at most `max` organizations at once on the instance (429 with Retry-After), other slots unaffected', () => {
  const g = new ExportGate(2);
  const ra = g.acquire('a');
  const rb = g.acquire('b');
  assert.throws(() => g.acquire('c'), (e: unknown) => e instanceof TooManyRequestsException && e.retryAfter > 0);
  assert.throws(() => g.acquire('a'), ConflictException, 'same organization: 409 wins over 429');
  ra();
  const rc = g.acquire('c');
  assert.equal(g.running, 2);
  rb(); rc();
  assert.equal(g.running, 0);
});

test('export gate: release is idempotent and cannot free a slot taken by a later export of the same organization', () => {
  const g = new ExportGate(2);
  const first = g.acquire('a');
  first();
  const second = g.acquire('a');
  first(); // late double release (e.g. finally after an error path): must not free the second export's slot
  assert.throws(() => g.acquire('a'), ConflictException);
  assert.equal(g.running, 1);
  second();
  assert.equal(g.running, 0);
});

test('export gate: max of 1 serializes every organization; a burst of attempts never exceeds max', () => {
  const g = new ExportGate(1);
  const r = g.acquire('a');
  let refused = 0;
  for (let i = 0; i < 50; i++) { try { g.acquire(`o${i}`); } catch { refused++; } }
  assert.equal(refused, 50);
  assert.equal(g.running, 1);
  r();
});
