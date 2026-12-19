import { Injectable } from '@nestjs/common';
import { normalizeRemoved, type Restriction } from '@sheeptrack/server/auth/capabilities.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { CustomRoleResolver } from '@sheeptrack/server/modules/custom-roles.js';

/**
 * Gives the core guard the custom role a member points to (token CUSTOM_ROLES). It does not ask whether the organization still has the
 * module: a role keeps restricting after the module lapses, until an admin takes it away or deletes it (both stay open without the module).
 * Read on every request that carries one, so an edit applies at once.
 */
@Injectable()
export class CustomRoleResolverProvider implements CustomRoleResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(orgId: string, roleId: string): Promise<Restriction | null> {
    const r = await this.prisma.withOrg(orgId, (tx) => tx.customRole.findFirst({ where: { id: roleId, organizationId: orgId }, select: { id: true, name: true, baseRole: true, removed: true } }));
    return r ? { roleId: r.id, name: r.name, baseRole: r.baseRole, removed: normalizeRemoved(r.removed) } : null;
  }
}
