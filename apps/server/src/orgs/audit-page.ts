import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../core/prisma.service.js';
import { instantOf } from '../core/iso.js';
import { decodeKeyset, encodeKeyset, KEYSET_TS } from '../core/keyset.js';

export interface AuditRow { id: string; organizationId: string; actor: string; action: string; target: string | null; metadata: unknown; ts: Date }

/**
 * One page of the audit log, newest first, ordered by (ts, id): rows written in the same instant keep a fixed place, so none is skipped
 * or repeated across pages. `nextCursor` is set when more rows follow. `before` (strictly older entries) is kept for old clients.
 */
export async function auditPage(prisma: PrismaService, orgId: string, q: { limit?: number; before?: string; cursor?: string }): Promise<{ items: AuditRow[]; nextCursor: string | null }> {
  const limit = q.limit ?? 100;
  const before = q.before ? instantOf(q.before, 'before') : undefined;
  const at = q.cursor ? decodeKeyset(q.cursor) : undefined;
  const rows = await prisma.withOrg(orgId, (tx) => tx.$queryRaw<(AuditRow & { cur: string })[]>`
    SELECT id::text AS id, organization_id::text AS "organizationId", actor, action, target, metadata, ts, ${Prisma.raw(KEYSET_TS('ts'))} AS cur
    FROM audit_log WHERE organization_id = ${orgId}::uuid
      ${before ? Prisma.sql`AND ts < ${before}::timestamptz` : Prisma.empty}
      ${at ? Prisma.sql`AND (ts, id) < (${at.ts}::timestamptz, ${at.id}::uuid)` : Prisma.empty}
    ORDER BY ts DESC, id DESC LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page[page.length - 1] : undefined;
  return { items: page.map(({ cur: _cur, ...r }) => r), nextCursor: last ? encodeKeyset({ ts: last.cur, id: last.id }) : null };
}
