import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from './prisma.service.js';
import type { Principal } from './tenant-context.js';

export const actorOf = (p?: Principal) => (p?.support ? `support:${p.support.operatorId}/as:${p.id}` : p ? `${p.kind}:${p.id}` : 'system');

/** Administration journal (SEC-11, FR-ORG-10). Call it after every admin action. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** `tx`: a withOrg() transaction of the caller, so the action and its record commit (or roll back) together. */
  log(orgId: string, actor: Principal | string | undefined, action: string, target?: string, metadata: Prisma.InputJsonValue = {}, tx?: Tx) {
    const a = typeof actor === 'string' ? actor : actorOf(actor);
    const write = (t: Tx) => t.auditLog.create({ data: { organizationId: orgId, actor: a, action, target, metadata } });
    return tx ? write(tx) : this.prisma.withOrg(orgId, write);
  }
}
