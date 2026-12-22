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

/** A table of organization domains. The provider does not look at modules: a lapsed module keeps enforcement on. */
function provider(rows: { domain: string; orgId: string }[]) {
  const asked: unknown[] = [];
  const prisma = { orgDomain: { findFirst: async (q: { where: { domain: string } }) => { asked.push(q.where); const r = rows.find((x) => x.domain === q.where.domain); return r ? { organizationId: r.orgId } : null; } } };
  return { p: new SsoEnforcementProvider(prisma as unknown as PrismaService), asked };
}

test('enforcement does not depend on the module: it stays on for a domain whose organization lost it', async () => {
  const rows = [{ domain: 'corp.example', orgId: 'o1' }];
  assert.equal(await provider(rows).p.enforcedFor('a@corp.example'), true);
  assert.equal(await provider(rows).p.enforcedFor('A@other.example'), false);
});

test('GET reports whether the module is active, and stays readable without it', async () => {
  const prisma = {
    ssoConnection: { findUnique: async () => ({ issuer: 'https://idp.example.com', clientId: 'c', enabled: true }) },
    orgDomain: { findMany: async () => [{ domain: 'corp.example', verifiedAt: new Date(), ssoEnforced: true, verificationToken: 't' }] },
  };
  for (const active of [true, false]) {
    const c = new SsoController(prisma as never, {} as never, { has: async (_o: string | null, k: ModuleKey) => k === 'sso' && active, assert: async () => undefined });
    const r = await c.get('o1');
    assert.equal(r.moduleActive, active);
    assert.equal(r.connection?.clientId, 'c');
    assert.equal(r.domains[0].ssoEnforced, true);
  }
});

test('enforcement: the domain follows the last @, unknown or empty domains are not enforced', async () => {
  const rows = [{ domain: 'corp.example', orgId: 'o1' }];
  const { p, asked } = provider(rows);
  assert.equal(await p.enforcedFor('"a@b"@corp.example'), true);
  assert.deepEqual(asked.at(-1), { domain: 'corp.example', verifiedAt: { not: null }, ssoEnforced: true, organization: { ssoConnections: { some: { enabled: true } } } });
  assert.equal(await p.enforcedFor('a@other.example'), false);
  assert.equal(await p.enforcedFor('a@'), false);
  assert.equal(await p.enforcedFor(''), false);
});

test('offered: one organization with a live connection and a verified domain is enough, whatever its enforcement', async () => {
  let where: unknown;
  const p = (row: unknown) => new SsoEnforcementProvider({ orgDomain: { findFirst: async (q: { where: unknown }) => { where = q.where; return row; } } } as unknown as PrismaService);
  assert.equal(await p({ organizationId: 'o1' }).offered(), true);
  assert.deepEqual(where, { verifiedAt: { not: null }, organization: { ssoConnections: { some: { enabled: true } } } });
  assert.equal(await p(null).offered(), false);
});
