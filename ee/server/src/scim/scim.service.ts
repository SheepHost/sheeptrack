import { Inject, Injectable, Optional } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import { EntitlementsService, SeatsExhaustedException } from '@sheeptrack/server/billing/entitlements.service.js';
import { normalizeEmail } from '@sheeptrack/server/auth/auth.service.js';
import { dropMembership, lockOwners } from '@sheeptrack/server/orgs/membership.js';
import { revokeAboveRole } from '@sheeptrack/server/orgs/revocation.js';
import type { Prisma, ScimGroup, ScimUser } from '@sheeptrack/server/generated/prisma/client.js';
import type { Role } from '@sheeptrack/server/generated/prisma/enums.js';
import { parseFilter, type EqClause } from './scim-filter.js';
import { applyPatch, readOps } from './scim-patch.js';
import { ScimError, excluded, listResponse, notFound, paging } from './scim-protocol.js';
import { displayNameOf, exclude, groupFields, renderGroup, renderUser, userDoc, userFields, type GroupFields, type UserFields } from './scim-resources.js';
import { SCIM_ROLE_MAPPER, defaultRoleMapper, isGroupRole, type GroupRole, type ScimRoleMapper } from './scim-roles.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_INCLUDE = { groups: { include: { group: { select: { id: true, displayName: true } } } } } as const;
const GROUP_INCLUDE = { members: { include: { scimUser: { select: { id: true, userName: true } } } } } as const;

export interface ListQuery { filter?: unknown; startIndex?: unknown; count?: unknown; excludedAttributes?: unknown }

/** Who did it, for the audit log: the token, by id (its name is shown next to it in the dashboard). */
export const scimActor = (tokenId: string) => `scim:${tokenId}`;

/** One test of a user filter as a Prisma condition. null = no user can match (a non-string userName, an id that is not a UUID...). */
function userClause(c: EqClause): Prisma.ScimUserWhereInput | null {
  const s = typeof c.value === 'string' ? c.value : null;
  switch (c.path) {
    case 'username': return s === null ? null : { userName: { equals: s, mode: 'insensitive' } };
    case 'externalid': return { externalId: s };
    case 'id': return s !== null && UUID.test(s) ? { id: s.toLowerCase() } : null;
    case 'emails': case 'emails.value': return s === null ? null : { email: normalizeEmail(s) };
    case 'active': return typeof c.value === 'boolean' ? { active: c.value } : null;
    default: throw new ScimError(400, `Filtering users on "${c.path}" is not supported: use userName, externalId, id, emails or active`, 'invalidFilter');
  }
}

/**
 * SCIM 2.0 provisioning of one organization (module `scim`). Users are provisioned members: a SCIM user is linked to a SheepTrack account,
 * and holds a membership of the organization while it is active. Deactivating or deleting it ends the membership and signs the person
 * out, but never deletes the account or anything they made. Groups map to a role chosen in the dashboard.
 *
 * Every write runs in one transaction under the organization's billing lock (EntitlementsService.withSeat), so a new member's seat is
 * checked against concurrent invitations and plan changes, and a row lock on the resource serializes two changes of the same user.
 */
@Injectable()
export class ScimService {
  private readonly mapper: ScimRoleMapper;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    @Optional() @Inject(SCIM_ROLE_MAPPER) mapper?: ScimRoleMapper,
  ) {
    this.mapper = mapper ?? defaultRoleMapper;
  }

  /** Base URL an identity provider is given: `<PUBLIC_URL>/scim/v2/<orgId>`. */
  static baseUrl(orgId: string) { return `${config.publicUrl}/scim/v2/${orgId}`; }

  /** One write: the billing lock (seat checks are made inside, when a member is added), RLS for the organization. */
  private write<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.entitlements.withSeat(orgId, { alreadyMember: () => Promise.resolve(true) }, fn).catch((e: unknown) => {
      if (e instanceof SeatsExhaustedException) {
        const { seats } = e.getResponse() as { seats: number };
        throw new ScimError(402, `All ${seats} paid seats of this SheepTrack organization are taken, so this user cannot be added. Add seats in SheepTrack (Organization > Plan), then retry.`);
      }
      throw e;
    });
  }

  // ---------------- users ----------------

  async listUsers(orgId: string, q: ListQuery) {
    const { skip, take, startIndex } = paging(q.startIndex, q.count);
    const where = typeof q.filter === 'string' && q.filter.trim() ? this.userWhere(orgId, parseFilter(q.filter)) : { organizationId: orgId };
    const base = ScimService.baseUrl(orgId);
    const drop = excluded(q.excludedAttributes);
    const [total, rows] = await this.prisma.withOrg(orgId, (tx) => Promise.all([
      where ? tx.scimUser.count({ where }) : 0,
      where && take ? tx.scimUser.findMany({ where, include: USER_INCLUDE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip, take }) : [],
    ]));
    return listResponse(rows.map((u) => exclude(renderUser(u, base), drop)), total, startIndex);
  }

  /** null = no user can match (an id that is not a UUID). */
  private userWhere(orgId: string, clauses: EqClause[]): Prisma.ScimUserWhereInput | null {
    const and: Prisma.ScimUserWhereInput[] = [{ organizationId: orgId }];
    for (const c of clauses) {
      const w = userClause(c);
      if (w === null) return null;
      and.push(w);
    }
    return { AND: and };
  }

  async getUser(orgId: string, id: string, q: ListQuery = {}) {
    const u = UUID.test(id) ? await this.prisma.withOrg(orgId, (tx) => tx.scimUser.findFirst({ where: { id, organizationId: orgId }, include: USER_INCLUDE })) : null;
    if (!u) throw notFound('User', id);
    return exclude(renderUser(u, ScimService.baseUrl(orgId)), excluded(q.excludedAttributes));
  }

  async createUser(orgId: string, actor: string, body: unknown) {
    const f = userFields(body);
    if (!f.email) throw new ScimError(400, 'The user has no e-mail address: send one in "emails" (or an e-mail as userName)', 'invalidValue');
    const email = f.email;
    const id = await this.write(orgId, async (tx) => {
      await this.assertUserNameFree(tx, orgId, f.userName);
      const { account: existing, member } = await this.linkableAccount(tx, orgId, email);
      const created = !existing;
      const account = existing ?? await tx.user.create({ data: { email, name: displayNameOf(f.attributes), emailVerifiedAt: new Date() }, select: { id: true, emailVerifiedAt: true } });
      const su = await tx.scimUser.create({ data: { organizationId: orgId, userId: account.id, userName: f.userName, externalId: f.externalId, email, active: f.active, attributes: f.attributes as Prisma.InputJsonValue } });
      if (f.active && !member) await this.addMember(tx, orgId, account.id);
      // Linked inactive to someone already a member: the identity provider says they have no access, so the membership ends.
      const removed = !f.active && member ? await this.removeMember(tx, orgId, account.id, email) : false;
      await this.audit.log(orgId, actor, 'scim.user.create', account.id, { scimId: su.id, userName: f.userName, email, active: f.active, accountCreated: created, existingMember: !!member, membershipRemoved: removed }, tx);
      if (f.active) await this.applyRoles(tx, orgId, actor, [su.id]);
      return su.id;
    });
    return this.getUser(orgId, id);
  }

  async replaceUser(orgId: string, actor: string, id: string, body: unknown) {
    const f = userFields(body);
    await this.write(orgId, async (tx) => this.update(tx, orgId, actor, await this.lockUser(tx, orgId, id), f));
    return this.getUser(orgId, id);
  }

  async patchUser(orgId: string, actor: string, id: string, body: unknown) {
    const ops = readOps(body);
    await this.write(orgId, async (tx) => {
      const su = await this.lockUser(tx, orgId, id);
      await this.update(tx, orgId, actor, su, userFields(applyPatch(userDoc(su), ops)));
    });
    return this.getUser(orgId, id);
  }

  async deleteUser(orgId: string, actor: string, id: string) {
    await this.write(orgId, async (tx) => {
      const su = await this.lockUser(tx, orgId, id);
      // Whatever the stored state says: a membership added by hand while the user was inactive goes too.
      const removed = await this.removeMember(tx, orgId, su.userId, su.email);
      await tx.scimUser.delete({ where: { id: su.id } });
      await this.audit.log(orgId, actor, 'scim.user.delete', su.userId, { scimId: su.id, userName: su.userName, email: su.email, membershipRemoved: removed }, tx);
    });
  }

  private async update(tx: Tx, orgId: string, actor: string, su: LockedUser, f: UserFields) {
    if (f.userName.toLowerCase() !== su.userName.toLowerCase()) await this.assertUserNameFree(tx, orgId, f.userName);
    // The account keeps its own e-mail: it may belong to other organizations, and rewriting it would hand the account to whoever owns the
    // new address. The address the identity provider sends is kept on the SCIM user (shown back on GET).
    const email = f.email ?? su.email;
    await tx.scimUser.update({ where: { id: su.id }, data: { userName: f.userName, externalId: f.externalId, email, active: f.active, attributes: f.attributes as Prisma.InputJsonValue } });
    const changed = [
      f.userName !== su.userName && 'userName', f.externalId !== su.externalId && 'externalId', email !== su.email && 'email',
      JSON.stringify(f.attributes) !== JSON.stringify(su.attributes) && 'attributes',
    ].filter(Boolean);
    if (!f.active) {
      // Also when already inactive: a membership added by hand in the meantime does not outlive the identity provider's "inactive".
      const removed = await this.removeMember(tx, orgId, su.userId, su.email);
      if (su.active || removed) await this.audit.log(orgId, actor, 'scim.user.deactivate', su.userId, { scimId: su.id, userName: f.userName, membershipRemoved: removed }, tx);
    } else if (!su.active && f.active) {
      const added = !(await this.membership(tx, orgId, su.userId));
      if (added) await this.addMember(tx, orgId, su.userId);
      await this.audit.log(orgId, actor, 'scim.user.reactivate', su.userId, { scimId: su.id, userName: f.userName, membershipAdded: added }, tx);
    }
    if (changed.length) await this.audit.log(orgId, actor, 'scim.user.update', su.userId, { scimId: su.id, userName: f.userName, changed }, tx);
    if (f.active) await this.applyRoles(tx, orgId, actor, [su.id]);
  }

  private async lockUser(tx: Tx, orgId: string, id: string) {
    if (!UUID.test(id)) throw notFound('User', id);
    await tx.$queryRaw`SELECT 1 FROM scim_users WHERE id = ${id}::uuid FOR UPDATE`;
    const su = await tx.scimUser.findFirst({ where: { id, organizationId: orgId } });
    if (!su) throw notFound('User', id);
    return su;
  }

  /**
   * The existing account of `email` a new SCIM user may be linked to (null: none, one is created) and its membership, after the checks
   * that keep provisioning from taking over somebody else's account.
   */
  private async linkableAccount(tx: Tx, orgId: string, email: string) {
    const account = await tx.user.findUnique({ where: { email }, select: { id: true, emailVerifiedAt: true } });
    const member = account ? await this.membership(tx, orgId, account.id) : null;
    if (account) {
      const other = await tx.scimUser.findFirst({ where: { organizationId: orgId, userId: account.id }, select: { userName: true } });
      if (other) throw new ScimError(409, `The e-mail ${email} is already provisioned in this organization as userName "${other.userName}"`, 'uniqueness');
    }
    // An address the organization does not own could be anybody's account: only its verified domains (or someone already a member).
    if (!member) await this.assertDomainVerified(tx, orgId, email);
    // An account whose address was never proven may have been opened by anyone (sign-up without e-mail verification): handing it a
    // membership would let that person in with their own password. The owner of the address proves it first, or is invited.
    if (account && !member && !account.emailVerifiedAt) {
      throw new ScimError(409, `A SheepTrack account exists for ${email} but its e-mail address was never verified. The person verifies it (or is invited from SheepTrack), then retry.`, 'uniqueness');
    }
    return { account, member };
  }

  private async assertUserNameFree(tx: Tx, orgId: string, userName: string) {
    if (await tx.scimUser.findFirst({ where: { organizationId: orgId, userName: { equals: userName, mode: 'insensitive' } }, select: { id: true } })) {
      throw new ScimError(409, `A user with userName "${userName}" already exists in this organization`, 'uniqueness');
    }
  }

  private async assertDomainVerified(tx: Tx, orgId: string, email: string) {
    const domain = email.split('@')[1];
    if (!(await tx.orgDomain.findFirst({ where: { organizationId: orgId, domain, verifiedAt: { not: null } }, select: { domain: true } }))) {
      throw new ScimError(400, `The e-mail domain ${domain} is not verified for this SheepTrack organization. Add and verify it in SheepTrack (Organization > SSO / Provisioning), then retry.`, 'invalidValue');
    }
  }

  private membership(tx: Tx, orgId: string, userId: string) {
    return tx.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } }, select: { role: true } });
  }

  /** A new member takes a paid seat (Enterprise): checked here, under the billing lock that write() holds. Role: the default, then applyRoles. */
  private async addMember(tx: Tx, orgId: string, userId: string) {
    await this.entitlements.assertSeatFree(orgId, {}, tx);
    await tx.membership.create({ data: { userId, organizationId: orgId, role: await this.defaultRole(tx, orgId) } });
  }

  /**
   * Ends the membership (project roles, API keys and share links they made go with it, see dropMembership). Access to this organization
   * stops at the next request (the membership is read on every one). Their sessions are not ended: they may belong to other
   * organizations, which this identity provider has no say over. The last owner is never removed. Returns false when they were not a member.
   */
  private async removeMember(tx: Tx, orgId: string, userId: string, email: string): Promise<boolean> {
    await lockOwners(tx, orgId);
    const m = await this.membership(tx, orgId, userId);
    if (!m) return false;
    if (m.role === 'owner' && (await tx.membership.count({ where: { organizationId: orgId, role: 'owner' } })) <= 1) {
      throw new ScimError(403, `${email} is the last owner of this SheepTrack organization and cannot be deactivated or removed. Make another member owner in SheepTrack first.`);
    }
    await dropMembership(tx, orgId, userId);
    return true;
  }

  private async defaultRole(tx: Tx, orgId: string): Promise<GroupRole> {
    const c = await tx.scimConfig.findUnique({ where: { organizationId: orgId }, select: { defaultRole: true } });
    return isGroupRole(c?.defaultRole) ? c.defaultRole : 'member';
  }

  /**
   * Gives provisioned members the role their groups call for (scim-roles.ts). `ids`: the SCIM users concerned, or all of the organization.
   * Owners are never changed. A demotion revokes what the new role may no longer hold (revokeAboveRole), as a change by hand does.
   */
  async applyRoles(tx: Tx, orgId: string, actor: string, ids?: string[]) {
    if (ids && !ids.length) return;
    const [defaultRole, mapped, users] = await Promise.all([
      this.defaultRole(tx, orgId),
      tx.scimGroup.count({ where: { organizationId: orgId, role: { not: null } } }),
      tx.scimUser.findMany({ where: { organizationId: orgId, active: true, ...(ids ? { id: { in: ids } } : {}) }, select: { id: true, userId: true, userName: true, groups: { select: { group: { select: { role: true } } } } } }),
    ]);
    if (!users.length) return;
    const members = new Map((await tx.membership.findMany({ where: { organizationId: orgId, userId: { in: users.map((u) => u.userId) } }, select: { userId: true, role: true } })).map((m) => [m.userId, m.role]));
    for (const u of users) {
      const current = members.get(u.userId);
      if (!current || current === 'owner') continue;
      const groupRoles = u.groups.map((g) => g.group.role).filter(isGroupRole);
      const target: Role | null = this.mapper.roleFor({ groupRoles, orgMapsRoles: mapped > 0, defaultRole, current });
      if (!target || target === current || target === 'owner') continue;
      await tx.membership.update({ where: { userId_organizationId: { userId: u.userId, organizationId: orgId } }, data: { role: target } });
      const revoked = await revokeAboveRole(tx, orgId, u.userId);
      await this.audit.log(orgId, actor, 'scim.user.role', u.userId, { scimId: u.id, userName: u.userName, from: current, to: target, revoked }, tx);
    }
  }

  // ---------------- groups ----------------

  async listGroups(orgId: string, q: ListQuery) {
    const { skip, take, startIndex } = paging(q.startIndex, q.count);
    const where = typeof q.filter === 'string' && q.filter.trim() ? this.groupWhere(orgId, parseFilter(q.filter)) : { organizationId: orgId };
    const drop = excluded(q.excludedAttributes);
    const base = ScimService.baseUrl(orgId);
    const [total, rows] = await this.prisma.withOrg(orgId, (tx) => Promise.all([
      where ? tx.scimGroup.count({ where }) : 0,
      where && take ? tx.scimGroup.findMany({ where, include: drop.has('members') ? undefined : GROUP_INCLUDE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip, take }) : [],
    ]));
    return listResponse(rows.map((g) => exclude(renderGroup(g, base), drop)), total, startIndex);
  }

  private groupWhere(orgId: string, clauses: EqClause[]): Prisma.ScimGroupWhereInput | null {
    const and: Prisma.ScimGroupWhereInput[] = [{ organizationId: orgId }];
    for (const c of clauses) {
      const s = typeof c.value === 'string' ? c.value : null;
      switch (c.path) {
        case 'displayname': if (s === null) return null; and.push({ displayName: { equals: s, mode: 'insensitive' } }); break;
        case 'externalid': and.push({ externalId: s }); break;
        case 'id': if (s === null || !UUID.test(s)) return null; and.push({ id: s.toLowerCase() }); break;
        case 'members': case 'members.value': if (s === null || !UUID.test(s)) return null; and.push({ members: { some: { scimUserId: s.toLowerCase() } } }); break;
        default: throw new ScimError(400, `Filtering groups on "${c.path}" is not supported: use displayName, externalId, id or members`, 'invalidFilter');
      }
    }
    return { AND: and };
  }

  async getGroup(orgId: string, id: string, q: ListQuery = {}) {
    const drop = excluded(q.excludedAttributes);
    const g = UUID.test(id) ? await this.prisma.withOrg(orgId, (tx) => tx.scimGroup.findFirst({ where: { id, organizationId: orgId }, include: drop.has('members') ? undefined : GROUP_INCLUDE })) : null;
    if (!g) throw notFound('Group', id);
    return exclude(renderGroup(g, ScimService.baseUrl(orgId)), drop);
  }

  async createGroup(orgId: string, actor: string, body: unknown) {
    const f = groupFields(body);
    const id = await this.write(orgId, async (tx) => {
      await this.assertDisplayNameFree(tx, orgId, f.displayName);
      const g = await tx.scimGroup.create({ data: { organizationId: orgId, displayName: f.displayName, externalId: f.externalId } });
      const { added, ignored } = await this.setMembers(tx, orgId, g.id, [], f.members ?? []);
      await this.audit.log(orgId, actor, 'scim.group.create', g.id, { displayName: f.displayName, members: added.length, ...(ignored ? { ignoredMembers: ignored } : {}) }, tx);
      return g.id;
    });
    return this.getGroup(orgId, id);
  }

  async replaceGroup(orgId: string, actor: string, id: string, body: unknown) {
    const f = groupFields(body);
    await this.write(orgId, async (tx) => this.updateGroup(tx, orgId, actor, await this.lockGroup(tx, orgId, id), { ...f, members: f.members ?? [] }));
    return this.getGroup(orgId, id);
  }

  async patchGroup(orgId: string, actor: string, id: string, body: unknown) {
    const ops = readOps(body);
    await this.write(orgId, async (tx) => {
      const g = await this.lockGroup(tx, orgId, id);
      const doc = { displayName: g.displayName, ...(g.externalId ? { externalId: g.externalId } : {}), members: g.members.map((m) => ({ value: m.scimUserId })) };
      const f = groupFields(applyPatch(doc, ops));
      await this.updateGroup(tx, orgId, actor, g, { ...f, members: f.members ?? [] });
    });
  }

  async deleteGroup(orgId: string, actor: string, id: string) {
    await this.write(orgId, async (tx) => {
      const g = await this.lockGroup(tx, orgId, id);
      await tx.scimGroup.delete({ where: { id: g.id } });
      await this.audit.log(orgId, actor, 'scim.group.delete', g.id, { displayName: g.displayName, members: g.members.length }, tx);
      if (g.role) await this.applyRoles(tx, orgId, actor, g.members.map((m) => m.scimUserId));
    });
  }

  private async updateGroup(tx: Tx, orgId: string, actor: string, g: LockedGroup, f: GroupFields & { members: string[] }) {
    if (f.displayName.toLowerCase() !== g.displayName.toLowerCase()) await this.assertDisplayNameFree(tx, orgId, f.displayName);
    if (f.displayName !== g.displayName || f.externalId !== g.externalId) {
      await tx.scimGroup.update({ where: { id: g.id }, data: { displayName: f.displayName, externalId: f.externalId } });
    }
    const { added, removed, ignored } = await this.setMembers(tx, orgId, g.id, g.members.map((m) => m.scimUserId), f.members);
    if (f.displayName !== g.displayName || f.externalId !== g.externalId || added.length || removed.length) {
      await this.audit.log(orgId, actor, 'scim.group.update', g.id, {
        displayName: f.displayName, ...(f.displayName !== g.displayName ? { renamedFrom: g.displayName } : {}),
        added: added.length, removed: removed.length, ...(ignored ? { ignoredMembers: ignored } : {}),
      }, tx);
    }
    if (g.role) await this.applyRoles(tx, orgId, actor, [...added, ...removed]);
  }

  /**
   * Makes the members of a group `next`. Ids that are not users of this organization are skipped (an identity provider may still list
   * a user it deleted a moment ago): the count lands in the audit log rather than failing the whole change.
   */
  private async setMembers(tx: Tx, orgId: string, groupId: string, current: string[], next: string[]) {
    const wanted = next.filter((v) => UUID.test(v));
    const known = new Set(wanted.length ? (await tx.scimUser.findMany({ where: { organizationId: orgId, id: { in: wanted } }, select: { id: true } })).map((u) => u.id) : []);
    const target = new Set(wanted.filter((v) => known.has(v)));
    const have = new Set(current);
    const added = [...target].filter((v) => !have.has(v));
    const removed = current.filter((v) => !target.has(v));
    if (added.length) await tx.scimGroupMember.createMany({ data: added.map((scimUserId) => ({ groupId, scimUserId, organizationId: orgId })), skipDuplicates: true });
    if (removed.length) await tx.scimGroupMember.deleteMany({ where: { groupId, scimUserId: { in: removed } } });
    return { added, removed, ignored: next.length - target.size };
  }

  private async lockGroup(tx: Tx, orgId: string, id: string) {
    if (!UUID.test(id)) throw notFound('Group', id);
    await tx.$queryRaw`SELECT 1 FROM scim_groups WHERE id = ${id}::uuid FOR UPDATE`;
    const g = await tx.scimGroup.findFirst({ where: { id, organizationId: orgId }, include: { members: { select: { scimUserId: true } } } });
    if (!g) throw notFound('Group', id);
    return g;
  }

  private async assertDisplayNameFree(tx: Tx, orgId: string, displayName: string) {
    if (await tx.scimGroup.findFirst({ where: { organizationId: orgId, displayName: { equals: displayName, mode: 'insensitive' } }, select: { id: true } })) {
      throw new ScimError(409, `A group named "${displayName}" already exists in this organization`, 'uniqueness');
    }
  }
}

type LockedUser = ScimUser;
type LockedGroup = ScimGroup & { members: { scimUserId: string }[] };
