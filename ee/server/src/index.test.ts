import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides alerts, the advanced audit log, custom domains, custom roles, extended replay, S3 export, scheduled reports and SSO: ai_replay is no longer provided, its code was removed', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 8);
  assert.deepEqual([...(edition.provides ?? [])], ['alerts', 'audit_log_advanced', 'custom_domain', 'custom_roles', 'extended_replay', 's3_export', 'scheduled_reports', 'sso']);
});
