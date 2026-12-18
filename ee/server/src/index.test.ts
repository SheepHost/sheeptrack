import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides the AI summaries, alerts, the advanced audit log, custom domains, extended replay, S3 export and SSO', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 7);
  assert.deepEqual([...(edition.provides ?? [])], ['ai_replay', 'alerts', 'audit_log_advanced', 'custom_domain', 'extended_replay', 's3_export', 'sso']);
});
