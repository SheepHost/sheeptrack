import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition loads with no Nest module and provides no paid module key', () => {
  assert.equal(edition.apiVersion, 1);
  assert.deepEqual([...edition.modules], []);
  assert.deepEqual([...(edition.provides ?? [])], [], 'ai_replay is no longer provided: its code was removed');
});
