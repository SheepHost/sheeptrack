import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { CAPABILITIES, missingCapability, neededCapabilities, strictFallback } from '@sheeptrack/server/auth/capabilities.js';
import { effectiveRole, heldCapabilities } from '@sheeptrack/server/auth/restrictions.service.js';
import { capabilitiesOf, capabilityCatalog, cleanInput, parseReplacement } from './custom-roles.service.js';

test('cleanInput: name trimmed and squeezed, bounds 1..60 just inside and outside, built-in names refused', () => {
  assert.equal(cleanInput({ name: '  Support   team ', baseRole: 'member', removed: [] }, false).name, 'Support team');
  assert.equal(cleanInput({ name: 'x'.repeat(60), baseRole: 'member', removed: [] }, false).name?.length, 60);
  for (const name of ['', '   ', 'x'.repeat(61), 'Admin', 'owner', 'VIEWER', 'member']) {
    assert.throws(() => cleanInput({ name, baseRole: 'member', removed: [] }, false), BadRequestException, JSON.stringify(name));
  }
});

test('cleanInput: base must be viewer, member or admin, never owner', () => {
  for (const baseRole of ['viewer', 'member', 'admin'] as const) assert.equal(cleanInput({ name: 'R', baseRole, removed: [] }, false).baseRole, baseRole);
  assert.throws(() => cleanInput({ name: 'R', baseRole: 'owner' as never, removed: [] }, false), BadRequestException);
  assert.throws(() => cleanInput({ name: 'R', removed: [] }, false), BadRequestException, 'required on create');
  assert.deepEqual(cleanInput({ description: ' d ' }, true), { description: 'd' }, 'partial update touches only what is sent');
});

test('cleanInput: capabilities checked, deduplicated in catalog order, manage_members always removed', () => {
  assert.deepEqual(cleanInput({ name: 'R', baseRole: 'admin', removed: [] }, false).removed, ['manage_members']);
  assert.deepEqual(cleanInput({ name: 'R', baseRole: 'admin', removed: ['export_data', 'view_replays', 'export_data'] }, false).removed, ['view_replays', 'export_data', 'manage_members']);
  assert.throws(() => cleanInput({ name: 'R', baseRole: 'admin', removed: ['fly'] }, false), /Unknown capabilities: fly/);
  assert.deepEqual(cleanInput({ name: 'R', baseRole: 'admin', removed: [...CAPABILITIES] }, false).removed, [...CAPABILITIES]);
});

test('parseReplacement: built-in roles, a role id, nothing; owner and junk refused', () => {
  assert.equal(parseReplacement(undefined), null);
  assert.equal(parseReplacement(''), null);
  assert.deepEqual(parseReplacement('member'), { role: 'member' });
  assert.deepEqual(parseReplacement('00000000-0000-4000-8000-00000000000A'), { customRoleId: '00000000-0000-4000-8000-00000000000a' });
  for (const v of ['owner', 'Member', 'nope', '00000000-0000-4000-8000']) assert.throws(() => parseReplacement(v), BadRequestException, v);
});

test('a custom role never grants more than its base: effective role and held capabilities', () => {
  const r = { roleId: 'r', name: 'R', baseRole: 'member' as const, removed: ['view_replays' as const, 'manage_members' as const] };
  assert.equal(effectiveRole('admin', r), 'member', 'a stale admin membership is lowered to the base');
  assert.equal(effectiveRole('viewer', r), 'viewer', 'never raised');
  const held = heldCapabilities('member', r);
  assert.ok(!held.includes('view_replays') && !held.includes('manage_project') && held.includes('manage_flags'));
  assert.deepEqual(heldCapabilities('owner', null), [...CAPABILITIES]);
  assert.deepEqual(capabilitiesOf('viewer'), ['view_replays', 'view_personal_data', 'export_data']);
  assert.equal(capabilityCatalog().find((c) => c.key === 'manage_members')?.locked, true);
});

test('strict fallback without the edition: viewer, no capability at all', () => {
  const f = strictFallback('r1');
  assert.equal(f.baseRole, 'viewer');
  assert.equal(f.inactive, true);
  assert.deepEqual(heldCapabilities('admin', f), []);
});

test('neededCapabilities: write-only entries count for writes only; missingCapability finds the first removed one', () => {
  const rules = [{ capability: 'manage_flags' as const, on: 'write' as const }, { capability: 'view_personal_data' as const, on: 'all' as const }];
  assert.deepEqual(neededCapabilities(rules, false), ['view_personal_data']);
  assert.deepEqual(neededCapabilities(rules, true), ['manage_flags', 'view_personal_data']);
  assert.deepEqual(neededCapabilities(undefined, true), []);
  const r = { roleId: 'r', name: 'R', baseRole: 'member' as const, removed: ['view_personal_data' as const] };
  assert.equal(missingCapability(['manage_flags', 'view_personal_data'], r), 'view_personal_data');
  assert.equal(missingCapability(['manage_flags'], r), undefined);
  assert.equal(missingCapability(['manage_flags'], null), undefined);
});
