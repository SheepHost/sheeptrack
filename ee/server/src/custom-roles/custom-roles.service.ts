import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ALWAYS_REMOVED, CAPABILITIES, CAPABILITY_MIN_ROLE, CUSTOM_ROLE_BASES, isCapability, normalizeRemoved, type Capability } from '@sheeptrack/server/auth/capabilities.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import type { Principal } from '@sheeptrack/server/core/tenant-context.js';
import type { Role } from '@sheeptrack/server/generated/prisma/enums.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { revokeAboveRole } from '@sheeptrack/server/orgs/revocation.js';

export const MAX_ROLES_PER_ORG = 50;
export type BaseRole = (typeof CUSTOM_ROLE_BASES)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RoleInput { name?: string; description?: string; baseRole?: BaseRole; removed?: string[] }

/** What a replacement names: a built-in role, or another custom role of the organization. */
export type Replacement = { role: BaseRole } | { customRoleId: string };

export function parseReplacement(v: string | undefined): Replacement | null {
  if (v === undefined || v === '') return null;
  if ((CUSTOM_ROLE_BASES as readonly string[]).includes(v)) return { role: v as BaseRole };
  if (UUID.test(v)) return { customRoleId: v.toLowerCase() };
  throw new BadRequestException('replaceWith must be viewer, member, admin or the id of another custom role');
}

/** Name trimmed and checked; capabilities deduplicated, ordered, and always with the ones no custom role keeps. */
export function cleanInput(input: RoleInput, partial: boolean): RoleInput {
  const out: RoleInput = {};
  if (input.name !== undefined || !partial) {
    const name = (input.name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) throw new BadRequestException('name must be 1 to 60 characters');
    if ((CUSTOM_ROLE_BASES as readonly string[]).includes(name.toLowerCase()) || name.toLowerCase() === 'owner') {
      throw new BadRequestException('name cannot be a built-in role (owner, admin, member, viewer)');
    }
    out.name = name;
  }
  if (input.description !== undefined) out.description = input.description.trim();
  if (input.baseRole !== undefined || !partial) {
    if (!(CUSTOM_ROLE_BASES as readonly string[]).includes(input.baseRole ?? '')) throw new BadRequestException('baseRole must be viewer, member or admin');
    out.baseRole = input.baseRole;
  }
  if (input.removed !== undefined || !partial) {
    const bad = (input.removed ?? []).filter((c) => !isCapability(c));
    if (bad.length) throw new BadRequestException(`Unknown capabilities: ${bad.join(', ')}`);
    out.removed = normalizeRemoved(input.removed ?? []);
  }
  return out;
}

/** Capabilities the base role reaches, i.e. the ones a role based on it can meaningfully remove (the dashboard shows these). */
export const capabilitiesOf = (base: Role): Capability[] => CAPABILITIES.filter((c) => rank(base) >= rank(CAPABILITY_MIN_ROLE[c]));
const rank = (r: Role) => ({ viewer: 0, member: 1, admin: 2, owner: 3 })[r];

const inUse = (n: { members: number; projects: number }) =>
  new HttpException({ statusCode: 409, error: 'role_in_use', ...n, message: `This role is assigned (${n.members} member(s), ${n.projects} project assignment(s)): choose the role that replaces it` }, HttpStatus.CONFLICT);

/**
 * Custom roles of an organization (module `custom_roles`). A role is a built-in base role minus capabilities: it never grants more than
 * its base, so creating or assigning one cannot widen anyone's access beyond what an admin could already give.
 *
 * The API other modules use (SCIM can map a group to a role): `assign(orgId, actor, userId, roleId)` on the organization, and
 * `assign(orgId, actor, userId, roleId, projectId)` on one project.
 */
@Injectable()
export class CustomRolesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  moduleActive(orgId: string) { return this.gate.has(orgId, 'custom_roles'); }

  async list(orgId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const roles = await tx.customRole.findMany({ where: { organizationId: orgId }, orderBy: { name: 'asc' } });
      const [ms, ps] = await Promise.all([
        tx.membership.groupBy({ by: ['customRoleId'], where: { organizationId: orgId, customRoleId: { not: null } }, _count: true }),
        tx.projectMember.groupBy({ by: ['customRoleId'], where: { organizationId: orgId, customRoleId: { not: null } }, _count: true }),
      ]);
      return roles.map((r) => ({
        id: r.id, name: r.name, description: r.description, baseRole: r.baseRole, removed: normalizeRemoved(r.removed),
        members: ms.find((m) => m.customRoleId === r.id)?._count ?? 0, projects: ps.find((p) => p.customRoleId === r.id)?._count ?? 0,
        createdAt: r.createdAt, updatedAt: r.updatedAt,
      }));
    });
  }

  async create(orgId: string, actor: Principal | undefined, input: RoleInput) {
    const data = cleanInput(input, false);
    const role = await this.prisma.withOrg(orgId, async (tx) => {
      // Serializes concurrent creations so the cap is not overshot (count then insert).
      const lockKey = `sheeptrack.custom-roles:${orgId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      if ((await tx.customRole.count({ where: { organizationId: orgId } })) >= MAX_ROLES_PER_ORG) {
        throw new HttpException(`An organization has at most ${MAX_ROLES_PER_ORG} custom roles`, HttpStatus.CONFLICT);
      }
      return this.unique(() => tx.customRole.create({ data: { organizationId: orgId, name: data.name!, description: data.description ?? '', baseRole: data.baseRole!, removed: data.removed! } }));
    });
    await this.audit.log(orgId, actor, 'custom_role.create', role.id, { name: role.name, baseRole: role.baseRole, removed: role.removed });
    return role;
  }

  async update(orgId: string, actor: Principal | undefined, id: string, input: RoleInput) {
    const data = cleanInput(input, true);
    const { before, role, revoked } = await this.prisma.withOrg(orgId, async (tx) => {
      const before = await this.lock(tx, orgId, id);
      const role = await this.unique(() => tx.customRole.update({ where: { id }, data }));
      // The members keep the role's base as their built-in role, so lists and older checks agree with it.
      if (data.baseRole && data.baseRole !== before.baseRole) {
        await tx.membership.updateMany({ where: { organizationId: orgId, customRoleId: id }, data: { role: data.baseRole } });
        await tx.projectMember.updateMany({ where: { organizationId: orgId, customRoleId: id }, data: { role: data.baseRole } });
      }
      return { before, role, revoked: await this.revokeFor(tx, orgId, await this.holders(tx, orgId, [id])) };
    });
    await this.audit.log(orgId, actor, 'custom_role.update', id, {
      fields: Object.keys(data), ...(data.baseRole ? { baseRole: { from: before.baseRole, to: role.baseRole } } : {}),
      ...(data.removed ? { removed: { from: before.removed, to: role.removed } } : {}), revoked,
    });
    return role;
  }

  /**
   * Deletes a role. While it is assigned, `replacement` is required: its members (organization and project assignments) move to it in the
   * same transaction. Moving them to another custom role needs the module; to a built-in role it stays open, so an organization that lost
   * the module can always lift its custom roles.
   */
  async remove(orgId: string, actor: Principal | undefined, id: string, replacement: Replacement | null) {
    if (replacement && 'customRoleId' in replacement) {
      if (replacement.customRoleId === id) throw new BadRequestException('A role cannot replace itself');
      await this.gate.assert(orgId, 'custom_roles');
    }
    const result = await this.prisma.withOrg(orgId, async (tx) => {
      const role = await this.lock(tx, orgId, id);
      const users = await this.holders(tx, orgId, [id]);
      const counts = {
        members: await tx.membership.count({ where: { organizationId: orgId, customRoleId: id } }),
        projects: await tx.projectMember.count({ where: { organizationId: orgId, customRoleId: id } }),
      };
      if (counts.members + counts.projects > 0 && !replacement) throw inUse(counts);
      if (replacement && counts.members + counts.projects > 0) {
        let target: { role: Role; customRoleId: string | null };
        if ('role' in replacement) target = { role: replacement.role, customRoleId: null };
        else {
          const other = await tx.customRole.findFirst({ where: { id: replacement.customRoleId, organizationId: orgId } });
          if (!other) throw new NotFoundException('The replacement role does not exist');
          target = { role: other.baseRole, customRoleId: other.id };
        }
        await tx.membership.updateMany({ where: { organizationId: orgId, customRoleId: id }, data: target });
        await tx.projectMember.updateMany({ where: { organizationId: orgId, customRoleId: id }, data: target });
      }
      await tx.customRole.delete({ where: { id } });
      return { role, counts, revoked: await this.revokeFor(tx, orgId, users) };
    });
    await this.audit.log(orgId, actor, 'custom_role.delete', id, {
      name: result.role.name, ...result.counts, ...(replacement ? { replacedBy: 'role' in replacement ? replacement.role : replacement.customRoleId } : {}), revoked: result.revoked,
    });
  }

  /**
   * Gives `roleId` to a member, on the whole organization or on one project (a project assignment replaces the organization role there,
   * like a per-project role). `roleId` null on the organization takes the custom role away: the member keeps its base as a built-in role.
   * Owners are never restricted. Assigning needs the module; taking a role away does not.
   */
  async assign(orgId: string, actor: Principal | undefined, userId: string, roleId: string | null, projectId?: string) {
    if (roleId !== null) await this.gate.assert(orgId, 'custom_roles');
    const out = await this.prisma.withOrg(orgId, async (tx) => {
      const m = await tx.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } } });
      if (!m) throw new NotFoundException('Not a member of the organization');
      if (m.role === 'owner') throw new HttpException('Owners always keep full access: change the ownership first', HttpStatus.CONFLICT);
      if (projectId && !(await tx.project.findFirst({ where: { id: projectId, organizationId: orgId }, select: { id: true } }))) throw new NotFoundException();
      const role = roleId ? await this.lock(tx, orgId, roleId) : null;
      if (projectId) {
        if (!role) throw new BadRequestException('customRoleId is required on a project: remove the project role to go back to the organization role');
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId, userId } },
          create: { projectId, userId, organizationId: orgId, role: role.baseRole, customRoleId: role.id },
          update: { role: role.baseRole, customRoleId: role.id },
        });
      } else {
        await tx.membership.update({ where: { userId_organizationId: { userId, organizationId: orgId } }, data: role ? { role: role.baseRole, customRoleId: role.id } : { customRoleId: null } });
      }
      return { from: m.customRoleId, revoked: await this.revokeFor(tx, orgId, [userId]) };
    });
    await this.audit.log(orgId, actor, projectId ? 'project.member.custom_role' : 'member.custom_role', projectId ? `${projectId}:${userId}` : userId, {
      to: roleId, ...(projectId ? {} : { from: out.from }), revoked: out.revoked,
    });
    return { userId, projectId: projectId ?? null, customRoleId: roleId };
  }

  /** The role, locked for the transaction (an assignment and a deletion of the same role then run one after the other). */
  private async lock(tx: Tx, orgId: string, id: string) {
    if (!UUID.test(id)) throw new NotFoundException();
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM custom_roles WHERE id = ${id}::uuid AND organization_id = ${orgId}::uuid FOR UPDATE`;
    if (!row) throw new NotFoundException();
    return tx.customRole.findUniqueOrThrow({ where: { id } });
  }

  private async holders(tx: Tx, orgId: string, ids: string[]): Promise<string[]> {
    const [ms, ps] = await Promise.all([
      tx.membership.findMany({ where: { organizationId: orgId, customRoleId: { in: ids } }, select: { userId: true } }),
      tx.projectMember.findMany({ where: { organizationId: orgId, customRoleId: { in: ids } }, select: { userId: true } }),
    ]);
    return [...new Set([...ms, ...ps].map((r) => r.userId))];
  }

  /** What the members' new access no longer lets them create goes (see revokeAboveRole in the core). */
  private async revokeFor(tx: Tx, orgId: string, users: string[]) {
    const total = { apiKeys: 0, shareLinks: 0, invitations: 0, reportRecipients: 0 };
    for (const u of users) {
      const r = await revokeAboveRole(tx, orgId, u);
      total.apiKeys += r.apiKeys; total.shareLinks += r.shareLinks; total.invitations += r.invitations; total.reportRecipients += r.reportRecipients;
    }
    return total;
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new HttpException('A role with this name already exists', HttpStatus.CONFLICT);
      throw e;
    }
  }
}

/** Every capability, with what the dashboard needs to draw the role editor. */
export const capabilityCatalog = () => CAPABILITIES.map((key) => ({ key, minRole: CAPABILITY_MIN_ROLE[key], locked: ALWAYS_REMOVED.includes(key) }));
