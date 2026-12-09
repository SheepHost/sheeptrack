import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides only the advanced audit log: ai_replay is no longer provided, its code was removed', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 1);
  assert.deepEqual([...(edition.provides ?? [])], ['audit_log_advanced']);
});
