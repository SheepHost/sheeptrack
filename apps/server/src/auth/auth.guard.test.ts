import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException } from '@nestjs/common';
import { AuthGuard } from './auth.guard.js';
import { Restrictions } from './restrictions.service.js';
import { NO_TENANT, OPERATOR, SCOPE } from './decorators.js';

const orgId = '00000000-0000-4000-8000-000000000001';
const support = { kind: 'user', id: '00000000-0000-4000-8000-000000000002', orgId, support: { operatorId: 'op', expiresAt: Date.now() + 60_000 } };

function run(method: string, meta: Record<string, unknown>) {
  const reflector = { getAllAndOverride: (key: string) => meta[key], getAllAndMerge: () => [] };
  const auth = { authenticate: async () => support, csrfOk: () => true };
  const prisma = { membership: { findUnique: async () => ({ role: 'owner', customRoleId: null }) } };
  const guard = new AuthGuard(reflector as never, auth as never, prisma as never, new Restrictions(prisma as never));
  const req = { method, params: {}, headers: {}, cookies: {} };
  const ctx = { getType: () => 'http', getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) };
  return guard.canActivate(ctx as never);
}

test('support session: read-only, except POST queries declared @Scope("read")', async () => {
  assert.equal(await run('GET', {}), true);
  assert.equal(await run('GET', { [NO_TENANT]: true }), true);
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    await assert.rejects(run(method, {}), ForbiddenException, `${method} on a tenant route`);
    await assert.rejects(run(method, { [NO_TENANT]: true }), ForbiddenException, `${method} on a no-tenant route`);
  }
  assert.equal(await run('POST', { [SCOPE]: 'read' }), true, 'analytics query');
});

function runOperator(principal: Record<string, unknown>, isOperator: boolean, method = 'GET') {
  const meta: Record<string, unknown> = { [OPERATOR]: true, [NO_TENANT]: true };
  const reflector = { getAllAndOverride: (key: string) => meta[key], getAllAndMerge: () => [] };
  const auth = { authenticate: async () => principal, csrfOk: () => true, isOperator: async () => isOperator };
  const guard = new AuthGuard(reflector as never, auth as never, {} as never, new Restrictions({} as never));
  const req = { method, params: {}, headers: {}, cookies: {} };
  const ctx = { getType: () => 'http', getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader: () => {} }) }) };
  return guard.canActivate(ctx as never);
}

test('@Operator(): only a verified operator user, never an API key or a support session', async () => {
  const user = { kind: 'user', id: '00000000-0000-4000-8000-000000000002' };
  assert.equal(await runOperator(user, true), true);
  await assert.rejects(runOperator(user, false), ForbiddenException, 'ordinary user');
  await assert.rejects(runOperator({ kind: 'api_key', id: 'k', orgId, scopes: ['read', 'write'] }, true), ForbiddenException, 'API key');
  await assert.rejects(runOperator({ ...user, orgId, support: { operatorId: 'op', expiresAt: Date.now() + 60_000 } }, true), ForbiddenException, 'support session');
});
