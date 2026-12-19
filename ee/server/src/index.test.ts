import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edition } from './index.js';

test('the edition provides the AI summaries, alerts, the advanced audit log, custom domains, custom roles, extended replay, S3 export, scheduled reports, SCIM and SSO', () => {
  assert.equal(edition.apiVersion, 1);
  assert.equal(edition.modules.length, 10);
  assert.deepEqual([...(edition.provides ?? [])], ['ai_replay', 'alerts', 'audit_log_advanced', 'custom_domain', 'custom_roles', 'extended_replay', 's3_export', 'scheduled_reports', 'scim', 'sso']);
});
