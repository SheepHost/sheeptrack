import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { HttpException } from '@nestjs/common';
import { AuthGuard } from './auth.guard.js';
import { Restrictions } from './restrictions.service.js';
import { CAPABILITY, MIN_ROLE } from './decorators.js';
import { TenantContext } from '../core/tenant-context.js';
import { strictFallback, type Restriction } from './capabilities.js';

/**
 * Every allow/deny decision of the guard's tenant resolution and role checks, over a matrix of principals, route params, memberships,
 * project overrides, custom roles, methods and route rules. The expected outcomes are recorded in auth.guard.decisions.json; a change
 * there is a change of access control and must be reviewed line by line. UPDATE_GUARD_DECISIONS=1 rewrites the file.
 */
const SNAPSHOT = new URL('../../src/auth/auth.guard.decisions.json', import.meta.url);

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b';
const P = '00000000-0000-4000-8000-0000000000a1', Q = '00000000-0000-4000-8000-0000000000b1', UNKNOWN = '00000000-0000-4000-8000-0000000000ff';
const U = '00000000-0000-4000-8000-000000000001';
const projects: Record<string, string> = { [P]: A, [Q]: B };

const roles: Record<string, Restriction> = {
  keepsAll: { roleId: 'keepsAll', name: 'Analyst', baseRole: 'admin', removed: [] },
  noProject: { roleId: 'noProject', name: 'No settings', baseRole: 'admin', removed: ['manage_project'] },
  noPersonal: { roleId: 'noPersonal', name: 'Support', baseRole: 'member', removed: ['view_personal_data'] },
  viewerBase: { roleId: 'viewerBase', name: 'Reader', baseRole: 'viewer', removed: [] },
};
const resolver = { resolve: async (_org: string, id: string) => roles[id] ?? null }; // 'gone' resolves to null: strict fallback

type Membership = { role: 'owner' | 'admin' | 'member' | 'viewer'; customRoleId: string | null } | null;
type Override = { role: 'admin' | 'member' | 'viewer'; customRoleId: string | null } | null;

const principals = {
  user: { kind: 'user', id: U, orgId: A },
  userNoOrg: { kind: 'user', id: U },
  userOtherOrg: { kind: 'user', id: U, orgId: B },
  support: { kind: 'user', id: U, orgId: A, support: { operatorId: 'op', expiresAt: Date.now() + 3_600_000 } },
  keyWrite: { kind: 'api_key', id: 'k1', orgId: A, projectId: P, scopes: ['read', 'write'], createdBy: U },
  keyRead: { kind: 'api_key', id: 'k2', orgId: A, projectId: P, scopes: ['read'], createdBy: U },
  keyOrphan: { kind: 'api_key', id: 'k3', orgId: A, projectId: P, scopes: ['read', 'write'], createdBy: null },
} as const;

const paramSets: Record<string, Record<string, string>> = {
  project: { projectId: P }, foreignProject: { projectId: Q }, unknownProject: { projectId: UNKNOWN }, badProject: { projectId: 'nope' },
  org: { orgId: A }, foreignOrg: { orgId: B }, badOrg: { orgId: 'nope' }, none: {},
};
const memberships: Record<string, Membership> = {
  none: null, owner: { role: 'owner', customRoleId: 'noProject' }, admin: { role: 'admin', customRoleId: null },
  adminKeepsAll: { role: 'admin', customRoleId: 'keepsAll' }, memberNoProject: { role: 'member', customRoleId: 'noProject' }, memberNoPersonal: { role: 'member', customRoleId: 'noPersonal' },
  adminViewerBase: { role: 'admin', customRoleId: 'viewerBase' }, adminGone: { role: 'admin', customRoleId: 'gone' }, viewer: { role: 'viewer', customRoleId: null },
};
const overrides: Record<string, Override> = {
  none: null, admin: { role: 'admin', customRoleId: null }, viewerCustom: { role: 'member', customRoleId: 'viewerBase' }, noProject: { role: 'admin', customRoleId: 'noProject' },
};
const routes: Record<string, { method: string; meta: Record<string, unknown>; rules: unknown[] }> = {
  read: { method: 'GET', meta: {}, rules: [] },
  write: { method: 'POST', meta: {}, rules: [] },
  adminWrite: { method: 'PATCH', meta: { [MIN_ROLE]: 'admin' }, rules: [] },
  settingsRead: { method: 'GET', meta: {}, rules: [{ capability: 'manage_project', on: 'write' }] },
  settingsWrite: { method: 'POST', meta: { [MIN_ROLE]: 'admin' }, rules: [{ capability: 'manage_project', on: 'write' }] },
  personalData: { method: 'GET', meta: {}, rules: [{ capability: 'view_personal_data', on: 'all' }] },
};

async function decide(principal: object, params: Record<string, string>, m: Membership, o: Override, route: (typeof routes)[string]) {
  const prisma = {
    project: { findUnique: async ({ where }: { where: { id: string } }) => (projects[where.id] ? { organizationId: projects[where.id] } : null) },
    membership: { findUnique: async ({ where }: { where: { userId_organizationId: { organizationId: string } } }) => (m && where.userId_organizationId.organizationId === A ? m : null) },
    projectMember: { findUnique: async ({ where }: { where: { projectId_userId: { projectId: string } } }) => (o && where.projectId_userId.projectId === P ? o : null) },
  };
  const meta = { ...route.meta };
  const reflector = { getAllAndOverride: (key: string) => meta[key], getAllAndMerge: (key: string) => (key === CAPABILITY ? route.rules : []) };
  const auth = { authenticate: async () => principal, csrfOk: () => true, isOperator: async () => false };
  const guard = new AuthGuard(reflector as never, auth as never, prisma as never, new Restrictions(prisma as never, resolver));
  const req = { method: route.method, params, headers: {}, cookies: {} };
  const ctx = { getType: () => 'http', getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader: () => {} }) }) };
  return TenantContext.run(async () => {
    try {
      await guard.canActivate(ctx as never);
      const t = TenantContext.get();
      return `allow org=${t.orgId === A ? 'A' : t.orgId === B ? 'B' : t.orgId} project=${t.projectId === P ? 'P' : t.projectId ?? '-'} role=${t.role} restriction=${t.restriction ? `${t.restriction.roleId}${t.restriction.inactive ? '(inactive)' : ''}` : '-'}`;
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      const body = e.getResponse();
      const message = typeof body === 'string' ? body : (body as { message?: unknown }).message;
      const code = typeof body === 'object' && (body as { error?: unknown }).error === 'capability_required' ? ` capability=${(body as { capability: string }).capability}` : '';
      return `deny ${e.getStatus()}${code} ${String(message)}`;
    }
  });
}

test('guard decisions: tenant resolution, roles, custom roles and capabilities match the recorded table', async () => {
  const table: Record<string, string> = {};
  for (const [pn, principal] of Object.entries(principals)) {
    for (const [an, params] of Object.entries(paramSets)) {
      for (const [mn, m] of Object.entries(memberships)) {
        for (const [on, o] of Object.entries(overrides)) {
          for (const [rn, route] of Object.entries(routes)) table[`${pn} ${an} m=${mn} o=${on} ${rn}`] = await decide(principal, params, m, o, route);
        }
      }
    }
  }
  if (process.env.UPDATE_GUARD_DECISIONS) { writeFileSync(SNAPSHOT, `${JSON.stringify(table, null, 1)}\n`); return; }
  const expected = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Record<string, string>;
  const changed = Object.keys({ ...expected, ...table }).filter((k) => expected[k] !== table[k]).map((k) => `${k}\n  was: ${expected[k]}\n  now: ${table[k]}`);
  assert.deepEqual(changed, [], 'guard decisions changed: review each line, then rerun with UPDATE_GUARD_DECISIONS=1');
  // The table must exercise every outcome family, or it proves little.
  const outcomes = Object.values(table);
  for (const s of ['allow', 'deny 403', 'deny 404', 'capability=manage_project', 'capability=view_personal_data', '(inactive)', 'is based on']) {
    assert.ok(outcomes.some((o) => o.includes(s)), `no case gives "${s}"`);
  }
  // A role the server cannot read has only a stand-in name: refusals say the role cannot be applied, never that name.
  assert.deepEqual(outcomes.filter((o) => o.includes(strictFallback('x').name)), []);
  assert.ok(outcomes.some((o) => o.includes('cannot be applied on this server') && o.startsWith('deny 403 Your role is')), 'role check, inactive role');
  assert.ok(outcomes.some((o) => o.includes('cannot be applied on this server') && o.startsWith('deny 403 This API key acts')), 'role check, inactive role behind a key');
});
