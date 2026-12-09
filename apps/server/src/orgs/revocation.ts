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
 * Nothing is revoked for a role that still allows it, and a raise never revokes anything. Call it inside the transaction
 * that changes the membership or a per-project override, after the change. A person who is no longer a member
 * has lost everything. Returns what was revoked, for the audit log.
 */
export async function revokeAboveRole(tx: Tx, orgId: string, userId: string) {
  const m = await tx.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: orgId } }, select: { role: true } });
  const orgRank = m ? ROLE_RANK[m.role] : -1;
  const overrides = m && m.role !== 'owner' ? new Map((await tx.projectMember.findMany({ where: { organizationId: orgId, userId }, select: { projectId: true, role: true } })).map((o) => [o.projectId, o.role])) : new Map<string, Role>();
  const rankIn = (projectId: string) => (m ? ROLE_RANK[overrides.get(projectId) ?? m.role] : -1);
  const now = new Date();

  const keys = (await tx.apiKey.findMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, select: { id: true, projectId: true } }))
    .filter((k) => rankIn(k.projectId) < ROLE_RANK.admin).map((k) => k.id);
  const apiKeys = keys.length ? (await tx.apiKey.updateMany({ where: { id: { in: keys }, revokedAt: null }, data: { revokedAt: now } })).count : 0;

  const links = (await tx.shareLink.findMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, select: { id: true, projectId: true, targetKind: true } }))
    .filter((l) => rankIn(l.projectId) < (l.targetKind === 'project' ? ROLE_RANK.admin : ROLE_RANK.member)).map((l) => l.id);
  const shareLinks = links.length ? (await tx.shareLink.updateMany({ where: { id: { in: links }, revokedAt: null }, data: { revokedAt: now } })).count : 0;

  const invitations = (await tx.invitation.deleteMany({
    where: {
      organizationId: orgId, invitedBy: userId, acceptedAt: null,
      ...(orgRank < ROLE_RANK.admin ? {} : orgRank < ROLE_RANK.owner ? { role: 'owner' as const } : { id: { in: [] } }),
    },
  })).count;

  return { apiKeys, shareLinks, invitations };
}
