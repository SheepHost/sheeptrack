import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { ModuleKey } from '@sheeptrack/server/modules/keys.js';
import { SsoEnforcementProvider } from './sso-enforcement.provider.js';
import { SsoController } from './sso.controller.js';
import { dnsRecordValue, txtMatches } from './sso.service.js';

test('DNS TXT verification compares the joined record chunks', async () => {
  const resolver = (rows: string[][]) => async (name: string) => { assert.equal(name, '_sheeptrack-verify.acme.test'); return rows; };
  assert.ok(await txtMatches('acme.test', 'tok', resolver([['other'], ['sheeptrack-verific', 'ation=tok']])));
  assert.ok(!await txtMatches('acme.test', 'tok', resolver([[dnsRecordValue('nope')]])));
  assert.ok(!await txtMatches('acme.test', 'tok', async () => { throw new Error('NXDOMAIN'); }));
});

test('SSO issuer of an organization must be public https (400)', async () => {
  const prisma = { organization: { findUniqueOrThrow: async () => ({ plan: null }) } };
  const c = new SsoController(prisma as never, {} as never, { has: async () => true, assert: async () => undefined });
  const t = { principal: { kind: 'user' } } as never;
  for (const issuer of ['http://idp.example.com', 'https://localhost', 'https://127.0.0.1']) {
    await assert.rejects(c.put(t, 'o', { issuer, clientId: 'x', clientSecret: 's' } as never), (e: { getStatus(): number }) => e.getStatus() === 400, issuer);
  }
});

/** A table of organization domains; `granted` lists the organizations that still have the module. */
function provider(rows: { domain: string; orgId: string }[], granted: string[]) {
  const asked: unknown[] = [];
  const prisma = { orgDomain: { findFirst: async (q: { where: { domain: string } }) => { asked.push(q.where); const r = rows.find((x) => x.domain === q.where.domain); return r ? { organizationId: r.orgId } : null; } } };
  const gate = { has: async (orgId: string | null, key: ModuleKey) => key === 'sso' && !!orgId && granted.includes(orgId), assert: async () => undefined };
  return { p: new SsoEnforcementProvider(prisma as unknown as PrismaService, gate), asked };
}

test('enforcement applies while the organization has the module, and stops when it does not', async () => {
  const rows = [{ domain: 'corp.example', orgId: 'o1' }];
  assert.equal(await provider(rows, ['o1']).p.enforcedFor('a@corp.example'), true);
  assert.equal(await provider(rows, []).p.enforcedFor('a@corp.example'), false, 'module lost: password login works again');
  assert.equal(await provider(rows, ['o2']).p.enforcedFor('a@corp.example'), false, 'another organization\'s module does not count');
});

test('enforcement: the domain follows the last @, unknown or empty domains are not enforced', async () => {
  const rows = [{ domain: 'corp.example', orgId: 'o1' }];
  const { p, asked } = provider(rows, ['o1']);
  assert.equal(await p.enforcedFor('"a@b"@corp.example'), true);
  assert.deepEqual(asked.at(-1), { domain: 'corp.example', verifiedAt: { not: null }, ssoEnforced: true, organization: { ssoConnections: { some: { enabled: true } } } });
  assert.equal(await p.enforcedFor('a@other.example'), false);
  assert.equal(await p.enforcedFor('a@'), false);
  assert.equal(await p.enforcedFor(''), false);
});
