import { HttpException, HttpStatus } from '@nestjs/common';
import type { Tx } from '../core/prisma.service.js';

/** Inside the transaction that demotes/removes an owner: the lock serializes two concurrent demotions of the last two owners. */
export async function keepAnOwner(tx: Tx, orgId: string) {
  await lockOwners(tx, orgId);
  if ((await tx.membership.count({ where: { organizationId: orgId, role: 'owner' } })) <= 1) {
    throw new HttpException('An organization keeps at least one owner', HttpStatus.CONFLICT);
  }
}

/** Same lock as {@link keepAnOwner}, for a caller that decides itself what to do when the user is the last owner. */
export function lockOwners(tx: Tx, orgId: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.owners:${orgId}`}))`;
}

/**
 * Ends one user's membership of an organization (removed by an admin, or left, or account deleted): project roles go, and the share links
 * and API keys the user created stop working with their access. Returns the number of API keys revoked.
 */
export async function dropMembership(tx: Tx, orgId: string, userId: string): Promise<number> {
  await tx.projectMember.deleteMany({ where: { organizationId: orgId, userId } });
  await tx.membership.delete({ where: { userId_organizationId: { userId, organizationId: orgId } } });
  await tx.shareLink.updateMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, data: { revokedAt: new Date() } });
  const { count } = await tx.apiKey.updateMany({ where: { organizationId: orgId, createdBy: userId, revokedAt: null }, data: { revokedAt: new Date() } });
  return count;
}
