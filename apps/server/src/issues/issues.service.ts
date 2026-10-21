import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { SourcemapsService } from '../sourcemaps/sourcemaps.service.js';
import type { IssueDetailQuery, IssuesQuery, UpdateIssueDto } from './dto.js';

type Occurrence = { id: string; ts: Date; distinct_id: string; session_id: string | null; props: Record<string, unknown> };

@Injectable()
export class IssuesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly maps: SourcemapsService) {}

  async list(projectId: string, q: IssuesQuery) {
    const limit = q.limit ?? 50;
    const statuses = q.status?.split(',');
    const where: Prisma.IssueWhereInput = {
      projectId,
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(q.version ? { versions: { has: q.version } } : {}),
      ...(q.q ? { title: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(q.from || q.to ? { lastSeen: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    const rows = await this.prisma.tenant((tx) => tx.issue.findMany({
      where, orderBy: [{ [q.sort ?? 'lastSeen']: 'desc' } as Prisma.IssueOrderByWithRelationInput, { id: 'desc' }], take: limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    }));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }

  /** Issue + its latest occurrences ($error events, stack de-obfuscated when sources were uploaded) + the sessions they belong to. */
  async detail(orgId: string, projectId: string, id: string, q: IssueDetailQuery) {
    const limit = q.limit ?? 20;
    const issue = await this.prisma.withOrg(orgId, (tx) => tx.issue.findFirst({ where: { id, projectId } }));
    if (!issue) throw new NotFoundException('Issue not found');
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<Occurrence[]>`
      SELECT id, ts, distinct_id, session_id, props FROM events
      WHERE project_id = ${projectId}::uuid AND name = '$error' AND props->>'fingerprint' = ${issue.fingerprint}
      ORDER BY ts DESC LIMIT ${limit}`);
    const resolved = new Map<string, Promise<string | null>>();
    const occurrences = await Promise.all(rows.map(async (r) => {
      const release = r.props.release ?? r.props.app_version;
      const key = `${release}\n${r.props.stack}`;
      if (!resolved.has(key)) resolved.set(key, this.maps.deobfuscate(orgId, projectId, release, r.props.stack).catch(() => null));
      return {
        id: r.id, ts: r.ts, distinctId: r.distinct_id, sessionId: r.session_id, release: release ?? null,
        message: r.props.message ?? null, stack: r.props.stack ?? null, stackResolved: await resolved.get(key)!, url: r.props.url ?? null,
      };
    }));
    const sessionIds = [...new Set(occurrences.map((o) => o.sessionId).filter((s): s is string => !!s))];
    const sessions = sessionIds.length
      ? await this.prisma.withOrg(orgId, (tx) => tx.session.findMany({
        where: { projectId, id: { in: sessionIds } },
        select: { id: true, distinctId: true, startedAt: true, durationMs: true, errorCount: true, hasReplay: true, platform: true, appVersion: true, country: true },
        orderBy: { startedAt: 'desc' },
      }))
      : [];
    return { issue, occurrences, sessions };
  }

  async setStatus(t: TenantStore, projectId: string, id: string, dto: UpdateIssueDto) {
    const row = await this.prisma.tenant(async (tx) => {
      const cur = await tx.issue.findFirst({ where: { id, projectId } });
      if (!cur) throw new NotFoundException('Issue not found');
      // Resolving pins the version: only a newer one reopens the issue (ingestion compares versions).
      const resolvedVersion = dto.status === 'resolved' ? dto.resolvedVersion ?? cur.lastVersion : null;
      return tx.issue.update({ where: { id }, data: { status: dto.status, resolvedVersion } });
    });
    await this.audit.log(t.orgId!, t.principal, 'issue.status', id, { status: dto.status, resolvedVersion: row.resolvedVersion });
    return row;
  }
}
