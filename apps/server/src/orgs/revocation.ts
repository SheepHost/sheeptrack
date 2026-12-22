import { CAPABILITIES, normalizeRemoved, type Capability } from '../auth/capabilities.js';
import { ROLE_RANK } from '../auth/decorators.js';
import type { Tx } from '../core/prisma.service.js';
import type { Role } from '../generated/prisma/enums.js';

/**
 * What a person creates is tied to the role they had when they created it. When their role drops (or they leave), the
 * things that role no longer allows them to create are revoked, so access does not outlive the right to grant it:
 *
 * - API keys (admin to create): revoked in every project where the person's effective role is below admin. The effective
 *   role in a project is its per-project override if any, else the organization role (owners have no override).
 * - Share links: a whole-project link needs admin and a replay link needs member, checked against the effective role in
 *   the link's project, the same way creation is.
 * - Pending invitations (admin to create, owner for an owner invitation): deleted when the organization role is below
 *   admin, or when it is below owner for an invitation to the owner role. Invitations are organization-wide, so project
 *   overrides do not count. Accepted invitations are left alone: the new member already exists.
 *
 * - Outside recipients of scheduled reports (admin and edit_dashboards to add, in the schedule's project): deleted where the
 *   effective role is below admin or lacks edit_dashboards, so a former administrator's invitations stop with their rights. Their deliveries go with them. Other recipients stay.
 *
 * - Custom roles (module custom_roles) count the same way: a key needs manage_project, a share link view_replays and
 *   view_personal_data (it shows the sessions with their users and raw events), and an invitation manage_members, which no
 *   custom role keeps.
 *
 * Nothing is revoked for a role that still allows it, and a raise never revokes anything. Call it inside the transaction
 * that changes the membership or a per-project override, after the change. A person who is no longer a member
 * has lost everything. Returns what was revoked, for the audit log.
 */
export async function revokeAboveRole(tx: Tx, orgId: string, userId: string) {
  const m = await tx.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } }, select: { role: true, customRoleId: true } });
  const overrides = m && m.role !== 'owner'
    ? new Map((await tx.projectMember.findMany({ where: { organizationId: orgId, userId }, select: { projectId: true, role: true, customRoleId: true } })).map((o) => [o.projectId, o]))
    : new Map<string, { role: Role; customRoleId: string | null }>();
  const roles = await customRolesOf(tx, orgId, [m?.customRoleId, ...[...overrides.values()].map((o) => o.customRoleId)]);
  // Effective access in a project: its override if any, else the organization role; a custom role lowers it to its base and removes capabilities.
  const accessIn = (projectId?: string): { rank: number; removed: readonly Capability[] } => {
    if (!m) return { rank: -1, removed: [] };
    const a = (projectId ? overrides.get(projectId) : undefined) ?? m;
    const r = a.customRoleId ? roles.get(a.customRoleId) : undefined;
    // A role that cannot be read (deleted in the same transaction) counts as the strictest one, as the guard does.
    if (a.customRoleId && !r) return { rank: ROLE_RANK.viewer, removed: CAPABILITIES };
    return { rank: Math.min(ROLE_RANK[a.role], r ? ROLE_RANK[r.baseRole] : ROLE_RANK.owner), removed: r ? normalizeRemoved(r.removed) : [] };
  };
  const now = new Date();

  // Keys: creating them needs admin and manage_project.
  const keys = (await tx.apiKey.findMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, select: { id: true, projectId: true } }))
    .filter((k) => { const a = accessIn(k.projectId); return a.rank < ROLE_RANK.admin || a.removed.includes('manage_project'); }).map((k) => k.id);
  const apiKeys = keys.length ? (await tx.apiKey.updateMany({ where: { id: { in: keys }, revokedAt: null }, data: { revokedAt: now } })).count : 0;

  // Share links open replays with their users and raw events: creating one needs view_replays and view_personal_data on top of the role.
  const links = (await tx.shareLink.findMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, select: { id: true, projectId: true, targetKind: true } }))
    .filter((l) => { const a = accessIn(l.projectId); return a.rank < (l.targetKind === 'project' ? ROLE_RANK.admin : ROLE_RANK.member) || a.removed.includes('view_replays') || a.removed.includes('view_personal_data'); }).map((l) => l.id);
  const shareLinks = links.length ? (await tx.shareLink.updateMany({ where: { id: { in: links }, revokedAt: null }, data: { revokedAt: now } })).count : 0;

  // Outside recipients of scheduled reports: adding one needs admin and edit_dashboards in the schedule's project (the table is tenant-isolated).
  const reportRecipients = await asOrg(tx, orgId, async () => {
    const rows = (await tx.reportExternalRecipient.findMany({ where: { organizationId: orgId, invitedBy: userId }, select: { id: true, schedule: { select: { projectId: true } } } }))
      .filter((r) => { const a = accessIn(r.schedule.projectId); return a.rank < ROLE_RANK.admin || a.removed.includes('edit_dashboards'); }).map((r) => r.id);
    return rows.length ? (await tx.reportExternalRecipient.deleteMany({ where: { id: { in: rows } } })).count : 0;
  });

  // Invitations need manage_members, which no custom role keeps: a restricted inviter loses every pending invitation.
  const invitations = (await tx.invitation.deleteMany({
    where: { organizationId: orgId, invitedBy: userId, acceptedAt: null, ...invitationsToRevoke(accessIn()) },
  })).count;

  return { apiKeys, shareLinks, invitations, reportRecipients };
}

/**
 * Which pending invitations of the inviter go, as a filter: all of them below admin or without manage_members, those inviting an owner
 * for an admin (only owners invite owners), none for an owner.
 */
function invitationsToRevoke(org: { rank: number; removed: readonly Capability[] }) {
  if (org.rank < ROLE_RANK.admin || org.removed.includes('manage_members')) return {};
  if (org.rank < ROLE_RANK.owner) return { role: 'owner' as const };
  return { id: { in: [] as string[] } };
}

/** Runs `fn` with the transaction reading tenant-isolated tables as `orgId`, then gives it its previous context back. */
async function asOrg<T>(tx: Tx, orgId: string, fn: () => Promise<T>): Promise<T> {
  const [{ before }] = await tx.$queryRaw<{ before: string | null }[]>`SELECT current_setting('app.org_id', true) AS before`;
  await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
  try {
    return await fn();
  } finally {
    await tx.$executeRaw`SELECT set_config('app.org_id', ${before ?? ''}, true)`;
  }
}

/** Custom roles by id (a tenant-isolated table). */
async function customRolesOf(tx: Tx, orgId: string, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!wanted.length) return new Map<string, { baseRole: Role; removed: string[] }>();
  return asOrg(tx, orgId, async () => {
    const rows = await tx.customRole.findMany({ where: { id: { in: wanted }, organizationId: orgId }, select: { id: true, baseRole: true, removed: true } });
    return new Map(rows.map((r) => [r.id, r]));
  });
}
