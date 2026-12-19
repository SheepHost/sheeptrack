import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_MIN_ROLE, holds } from '../../core/models';
import { capsOfBase, inUse, isBuiltIn, removedFor, removedOf, roleErrorKey } from './custom-roles.logic';
import { CapabilityInfo } from './organization.api';

const catalog: CapabilityInfo[] = CAPABILITIES.map((key) => ({ key, minRole: CAPABILITY_MIN_ROLE[key], locked: key === 'manage_members' }));
const err = (status: number, error: unknown) => new HttpErrorResponse({ status, error });

describe('custom roles logic', () => {
  it('a base shows only the capabilities it reaches', () => {
    expect(capsOfBase(catalog, 'viewer').map((c) => c.key)).toEqual(['view_replays', 'view_personal_data', 'export_data']);
    expect(capsOfBase(catalog, 'member')).toHaveLength(8);
    expect(capsOfBase(catalog, 'admin')).toHaveLength(CAPABILITIES.length);
  });

  it('removed = unticked capabilities of the base plus the locked ones, never those above the base', () => {
    expect(removedFor(catalog, 'viewer', new Set(['view_replays', 'manage_project']))).toEqual(['view_replays']);
    expect(removedFor(catalog, 'admin', new Set())).toEqual(['manage_members']);
    expect(removedFor(catalog, 'member', new Set())).toEqual([]);
  });

  it('lists what a stored role really removes from its base', () => {
    expect(removedOf(catalog, { baseRole: 'admin', removed: ['export_data'] })).toEqual(['export_data', 'manage_members']);
    // a capability above the base (left from an older base) is not shown
    expect(removedOf(catalog, { baseRole: 'viewer', removed: ['manage_flags'] })).toEqual([]);
  });

  it('maps refusals to readable messages', () => {
    expect(roleErrorKey(err(402, { error: 'module_required' }))).toBe('roles.moduleOff');
    expect(roleErrorKey(err(409, { error: 'role_in_use', members: 1, projects: 0 }))).toBe('roles.inUseNow');
    expect(roleErrorKey(err(409, { message: 'A role with this name already exists' }))).toBe('roles.nameTaken');
    expect(roleErrorKey(err(409, { message: 'An organization has at most 50 custom roles' }))).toBe('roles.tooMany');
    expect(roleErrorKey(err(409, { message: 'Owners always keep full access: change the ownership first' }))).toBe('roles.ownerNever');
    expect(roleErrorKey(err(400, { message: 'name cannot be a built-in role (owner, admin, member, viewer)' }))).toBe('roles.nameBuiltIn');
    expect(roleErrorKey(err(400, { message: 'name must be 1 to 60 characters' }))).toBe('roles.invalid');
    expect(roleErrorKey(err(403, {}))).toBe('roles.forbidden');
    expect(roleErrorKey(err(404, {}))).toBe('roles.gone');
    expect(roleErrorKey(err(500, {}))).toBe('roles.failed');
    expect(roleErrorKey(new Error('x'))).toBe('roles.failed');
  });

  it('reads the 409 of a role in use', () => {
    expect(inUse(err(409, { error: 'role_in_use', members: 2, projects: 1 }))).toMatchObject({ members: 2, projects: 1 });
    expect(inUse(err(409, { message: 'A role with this name already exists' }))).toBeNull();
    expect(inUse(err(500, {}))).toBeNull();
  });

  it('tells built-in roles from custom role ids', () => {
    expect(isBuiltIn('viewer')).toBe(true);
    expect(isBuiltIn('owner')).toBe(true);
    expect(isBuiltIn('3f6c1a52-1b1e-4c3e-9a55-6f8a3a9e1c11')).toBe(false);
    expect(isBuiltIn('')).toBe(false);
  });
});

describe('holds', () => {
  const r = (removed: string[], baseRole: 'viewer' | 'member' | 'admin' = 'member') => ({ id: 'r', name: 'R', baseRole, removed: removed as never, inactive: false });
  it('needs the minimum role and a capability the custom role kept', () => {
    expect(holds('member', null, 'manage_flags')).toBe(true);
    expect(holds('viewer', null, 'manage_flags')).toBe(false);
    expect(holds('member', r(['manage_flags']), 'manage_flags')).toBe(false);
    expect(holds('member', r(['manage_flags']), 'manage_cohorts')).toBe(true);
    expect(holds('admin', null, 'manage_members')).toBe(true);
    expect(holds(undefined, null, 'view_replays')).toBe(false); // role not loaded yet
    expect(holds(undefined, null, 'manage_project')).toBe(false);
  });
  it('the strict fallback (inactive role) holds nothing', () => {
    const fallback = { ...r([...CAPABILITIES], 'viewer'), inactive: true };
    for (const c of CAPABILITIES) expect(holds('viewer', fallback, c)).toBe(false);
  });
});
