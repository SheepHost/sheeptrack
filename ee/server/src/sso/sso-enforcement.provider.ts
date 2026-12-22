import { Injectable } from '@nestjs/common';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { SsoEnforcement } from '@sheeptrack/server/auth/sso-enforcement.js';

/**
 * Enforced organization SSO (FR-ORG-09): a verified domain with enforcement on and a live connection forbids password login for its
 * addresses. It does not depend on the `sso` module: when the module lapses (licence over, subscription ended) the enforcement that was
 * switched on stays, and so does SSO sign-in. Owners can always switch it off (or remove the connection) to give password login back.
 * Without ee/ (community edition) this provider is absent and nothing is enforced.
 */
@Injectable()
export class SsoEnforcementProvider implements SsoEnforcement {
  constructor(private readonly prisma: PrismaService) {}

  async enforcedFor(email: string): Promise<boolean> {
    const domain = email.slice(email.lastIndexOf('@') + 1); // the domain follows the last @ (a quoted local part may hold one)
    if (!domain) return false;
    const row = await this.prisma.orgDomain.findFirst({
      where: { domain, verifiedAt: { not: null }, ssoEnforced: true, organization: { ssoConnections: { some: { enabled: true } } } },
      select: { organizationId: true },
    });
    return !!row;
  }

  async offered(): Promise<boolean> {
    const row = await this.prisma.orgDomain.findFirst({
      where: { verifiedAt: { not: null }, organization: { ssoConnections: { some: { enabled: true } } } }, select: { organizationId: true },
    });
    return !!row;
  }
}
