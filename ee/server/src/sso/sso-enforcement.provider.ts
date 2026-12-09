import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import type { SsoEnforcement } from '@sheeptrack/server/auth/sso-enforcement.js';

/**
 * Enforced organization SSO (FR-ORG-09): a verified domain with enforcement on and a live connection forbids password login for its
 * addresses, but only while the organization has the `sso` module. Without it (licence over, subscription ended) password login of its
 * members works again, so a lapsed module never locks anyone out.
 */
@Injectable()
export class SsoEnforcementProvider implements SsoEnforcement {
  constructor(private readonly prisma: PrismaService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  async enforcedFor(email: string): Promise<boolean> {
    const domain = email.slice(email.lastIndexOf('@') + 1); // the domain follows the last @ (a quoted local part may hold one)
    if (!domain) return false;
    const row = await this.prisma.orgDomain.findFirst({
      where: { domain, verifiedAt: { not: null }, ssoEnforced: true, organization: { ssoConnections: { some: { enabled: true } } } },
      select: { organizationId: true },
    });
    return !!row && (await this.gate.has(row.organizationId, 'sso'));
  }
}
