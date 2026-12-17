import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides alerts, the advanced audit log, extended replay, S3 export and SSO: ai_replay is no longer provided, its code was removed', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 5);
  assert.deepEqual([...(edition.provides ?? [])], ['alerts', 'audit_log_advanced', 'extended_replay', 's3_export', 'sso']);
});
