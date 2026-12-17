import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides the AI summaries, the advanced audit log, extended replay, S3 export and SSO', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 5);
  assert.deepEqual([...(edition.provides ?? [])], ['ai_replay', 'audit_log_advanced', 'extended_replay', 's3_export', 'sso']);
});
