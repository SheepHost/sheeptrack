import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../core/prisma.service.js';
import { CUSTOM_ROLES, type CustomRoleResolver } from '../modules/custom-roles.js';
import { CAPABILITY_MIN_ROLE, CAPABILITIES, strictFallback, type Capability, type Restriction } from './capabilities.js';
import { ROLE_RANK } from './decorators.js';

/** A member's access on an organization, or on one project of it (a project override replaces the organization role and custom role). */
export interface MemberAccess { role: Role; customRoleId: string | null }

const lower = (a: Role, b: Role): Role => (ROLE_RANK[a] <= ROLE_RANK[b] ? a : b);

/** Built-in role after the custom role: never above its base. */
export const effectiveRole = (role: Role, r: Restriction | null | undefined): Role => (r ? lower(role, r.baseRole) : role);

/**
 * Capabilities a member actually holds: those the effective role reaches, minus what the custom role removed. What the dashboard
 * uses to hide actions; the guard checks the same thing route by route.
 */
export const heldCapabilities = (role: Role, r: Restriction | null | undefined): Capability[] => {
  const eff = effectiveRole(role, r);
  return CAPABILITIES.filter((c) => ROLE_RANK[eff] >= ROLE_RANK[CAPABILITY_MIN_ROLE[c]] && !r?.removed.includes(c));
};

/** Reads members' custom roles through the edition's resolver (CUSTOM_ROLES), with the strict fallback when there is none. */
@Injectable()
export class Restrictions {
  constructor(private readonly prisma: PrismaService, @Optional() @Inject(CUSTOM_ROLES) private readonly resolver?: CustomRoleResolver) {}

  /** The restriction a custom role id applies, or null without one. */
  async of(orgId: string, customRoleId: string | null | undefined): Promise<Restriction | null> {
    if (!customRoleId) return null;
    if (!this.resolver) return strictFallback(customRoleId);
    return (await this.resolver.resolve(orgId, customRoleId)) ?? strictFallback(customRoleId);
  }

  /** Role and custom role of a user, on the organization or (when given) on a project of it. Null when not a member. Owners are never restricted. */
  async access(userId: string, orgId: string, projectId?: string): Promise<MemberAccess | null> {
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } }, select: { role: true, customRoleId: true } });
    if (!m) return null;
    if (m.role === 'owner') return { role: 'owner', customRoleId: null };
    if (projectId) {
      const o = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true, customRoleId: true } });
      if (o) return { role: o.role, customRoleId: o.customRoleId };
    }
    return { role: m.role, customRoleId: m.customRoleId };
  }

  /** What the dashboard shows of a member's restriction: null when unrestricted. */
  static view(role: Role, r: Restriction | null) {
    return r ? { id: r.roleId, name: r.name, baseRole: r.baseRole, removed: r.removed, inactive: !!r.inactive, capabilities: heldCapabilities(role, r) } : null;
  }
}
