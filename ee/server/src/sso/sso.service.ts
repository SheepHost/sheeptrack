import { Injectable } from '@nestjs/common';
import { resolveTxt } from 'node:dns/promises';
import { decrypt } from '@sheeptrack/server/core/crypto.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { OidcClientConfig } from '@sheeptrack/server/auth/oidc.service.js';

export const DNS_PREFIX = '_sheeptrack-verify.';
export const dnsRecordValue = (token: string) => `sheeptrack-verification=${token}`;

/** True when one of the TXT records (chunks joined) equals the expected value. Resolver is injectable for tests. */
export async function txtMatches(domain: string, token: string, resolve: (name: string) => Promise<string[][]> = resolveTxt): Promise<boolean> {
  const rows = await resolve(`${DNS_PREFIX}${domain}`).catch(() => [] as string[][]);
  return rows.some((chunks) => chunks.join('') === dnsRecordValue(token));
}

/** Per-organization OIDC (FR-ORG-09): connection lookup by the e-mail domain verified through DNS. */
@Injectable()
export class SsoService {
  constructor(private readonly prisma: PrismaService) {}

  /** The enabled connection of the organization owning a verified domain. */
  async forEmail(email: string): Promise<{ orgId: string; client: OidcClientConfig } | null> {
    const domain = email.trim().toLowerCase().split('@')[1];
    if (!domain) return null;
    const d = await this.prisma.orgDomain.findFirst({ where: { domain, verifiedAt: { not: null } }, include: { organization: { include: { ssoConnections: true } } } });
    return d ? this.clientOf(d.organizationId, d.organization.ssoConnections[0]) : null;
  }

  async forOrg(orgId: string): Promise<{ orgId: string; client: OidcClientConfig } | null> {
    const c = await this.prisma.ssoConnection.findUnique({ where: { organizationId: orgId } });
    return this.clientOf(orgId, c);
  }

  /** The e-mail of an SSO login must belong to a domain this organization verified. */
  async domainVerified(orgId: string, email: string): Promise<boolean> {
    const domain = email.trim().toLowerCase().split('@')[1];
    return !!domain && !!(await this.prisma.orgDomain.findFirst({ where: { organizationId: orgId, domain, verifiedAt: { not: null } } }));
  }

  /** An existing password/TOTP account may move to SSO only if the org enforces SSO on its verified domain and the user is already a member. */
  async mayLinkExisting(orgId: string, userId: string, email: string): Promise<boolean> {
    const domain = email.trim().toLowerCase().split('@')[1];
    if (!domain) return false;
    const [d, m] = await Promise.all([
      this.prisma.orgDomain.findFirst({ where: { organizationId: orgId, domain, verifiedAt: { not: null }, ssoEnforced: true } }),
      this.prisma.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } } }),
    ]);
    return !!d && !!m;
  }

  private clientOf(orgId: string, c: { issuer: string; clientId: string; clientSecretEnc: string; enabled: boolean } | null | undefined) {
    return c?.enabled ? { orgId, client: { issuer: c.issuer, clientId: c.clientId, clientSecret: decrypt(c.clientSecretEnc), restricted: true } } : null;
  }
}
