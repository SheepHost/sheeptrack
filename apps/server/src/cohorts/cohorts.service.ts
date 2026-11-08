import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { withAdvisoryLock } from '../analytics/lock.js';
import type { CohortDefinition, CohortRule } from '../analytics/sql/cohort.js';
import { PrismaService } from '../core/prisma.service.js';
import type { CohortDefinitionDto } from './dto.js';

const MAX_MEMBERS = 100_000;

/** DTO rule → store rule. */
export function toDefinition(d: CohortDefinitionDto): CohortDefinition {
  return {
    match: d.match,
    rules: d.rules.map((r): CohortRule => r.type === 'person'
      ? { type: 'person', key: r.key!, op: r.op!, value: r.value }
      : { type: 'event', event: r.event!, op: r.countOp, count: r.count, days: r.days!, properties: r.properties as never }),
  };
}

/** One id per line or comma, optional header, deduplicated. */
export function parseIds(csv: string): string[] {
  const ids = csv.split(/[\n\r,;]+/).map((s) => s.trim().replace(/^"|"$/g, '')).filter((s) => s && s.toLowerCase() !== 'distinct_id');
  return [...new Set(ids)];
}

@Injectable()
export class CohortsService {
  private readonly log = new Logger('CohortsService');
  private readonly orgs = new Map<string, string>();

  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService) {}

  private async orgOf(projectId: string): Promise<string> {
    let o = this.orgs.get(projectId);
    if (!o) {
      const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { organizationId: true } });
      if (!p) throw new NotFoundException();
      this.orgs.set(projectId, (o = p.organizationId));
    }
    return o;
  }

  list(orgId: string, projectId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const cohorts = await tx.cohort.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
      const counts = await tx.cohortMember.groupBy({ by: ['cohortId'], where: { cohortId: { in: cohorts.map((c) => c.id) } }, _count: true });
      return cohorts.map((c) => ({ ...c, memberCount: counts.find((x) => x.cohortId === c.id)?._count ?? 0 }));
    });
  }

  async get(orgId: string, projectId: string, id: string) {
    const c = await this.prisma.withOrg(orgId, (tx) => tx.cohort.findFirst({ where: { id, projectId } }));
    if (!c) throw new NotFoundException();
    return c;
  }

  async create(orgId: string, projectId: string, d: { name: string; kind: 'dynamic' | 'static'; definition?: CohortDefinitionDto; distinctIds?: string[] }) {
    if (d.kind === 'dynamic' && !d.definition) throw new BadRequestException('definition is required for a dynamic cohort');
    const c = await this.prisma.withOrg(orgId, (tx) => tx.cohort.create({
      data: { projectId, organizationId: orgId, name: d.name, kind: d.kind, definition: d.definition ? (toDefinition(d.definition) as object) : {} },
    }));
    if (d.kind === 'dynamic') await this.recompute(orgId, projectId, c.id);
    else if (d.distinctIds?.length) await this.replaceMembers(orgId, c.id, d.distinctIds);
    return this.get(orgId, projectId, c.id);
  }

  async update(orgId: string, projectId: string, id: string, d: { name?: string; definition?: CohortDefinitionDto }) {
    const c = await this.get(orgId, projectId, id);
    if (d.definition && c.kind !== 'dynamic') throw new BadRequestException('Only dynamic cohorts have a definition');
    await this.prisma.withOrg(orgId, (tx) => tx.cohort.update({ where: { id }, data: { name: d.name, definition: d.definition ? (toDefinition(d.definition) as object) : undefined } }));
    if (d.definition) await this.recompute(orgId, projectId, id);
    return this.get(orgId, projectId, id);
  }

  async remove(orgId: string, projectId: string, id: string) {
    await this.get(orgId, projectId, id);
    await this.prisma.withOrg(orgId, (tx) => tx.cohort.delete({ where: { id } })); // members cascade
  }

  /** Re-evaluates a dynamic cohort now and materializes it in cohort_members. */
  async recompute(orgId: string, projectId: string, id: string) {
    const c = await this.get(orgId, projectId, id);
    if (c.kind !== 'dynamic') throw new BadRequestException('Static cohorts are not recomputed');
    const scope = await this.analytics.scope(projectId, orgId);
    const uids = await this.analytics.store.cohortUids(scope, c.definition as unknown as CohortDefinition, MAX_MEMBERS + 1); // one more: "too large" without loading them all
    if (uids.length > MAX_MEMBERS) throw new BadRequestException(`Cohort too large (> ${MAX_MEMBERS} members)`);
    await this.replaceMembers(orgId, id, uids);
    return this.get(orgId, projectId, id);
  }

  /** Makes cohort_members equal to `ids` (diff: unchanged members are not rewritten). */
  async replaceMembers(orgId: string, id: string, ids: string[]) {
    if (ids.length > MAX_MEMBERS) throw new BadRequestException(`At most ${MAX_MEMBERS} members`);
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.$executeRaw`DELETE FROM cohort_members WHERE cohort_id = ${id}::uuid AND distinct_id <> ALL(${ids}::text[])`;
      await tx.$executeRaw`INSERT INTO cohort_members (cohort_id, organization_id, distinct_id)
        SELECT ${id}::uuid, ${orgId}::uuid, x FROM unnest(${ids}::text[]) AS x ON CONFLICT DO NOTHING`;
      await tx.cohort.update({ where: { id }, data: { lastComputedAt: new Date() } });
    });
  }

  async setStaticMembers(orgId: string, projectId: string, id: string, d: { distinctIds?: string[]; csv?: string }) {
    const c = await this.get(orgId, projectId, id);
    if (c.kind !== 'static') throw new BadRequestException('Members of a dynamic cohort are computed from its rules');
    await this.replaceMembers(orgId, id, [...new Set([...(d.distinctIds ?? []), ...(d.csv ? parseIds(d.csv) : [])])]);
    return this.get(orgId, projectId, id);
  }

  async members(orgId: string, projectId: string, id: string, limit: number, offset: number) {
    await this.get(orgId, projectId, id);
    return this.prisma.withOrg(orgId, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.cohortMember.findMany({ where: { cohortId: id }, orderBy: { distinctId: 'asc' }, take: limit, skip: offset, select: { distinctId: true } }),
        tx.cohortMember.count({ where: { cohortId: id } }),
      ]);
      return { total, members: rows.map((r) => r.distinctId) };
    });
  }

  async csv(orgId: string, projectId: string, id: string) {
    await this.get(orgId, projectId, id);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.cohortMember.findMany({ where: { cohortId: id }, orderBy: { distinctId: 'asc' }, select: { distinctId: true } }));
    return `distinct_id\n${rows.map((r) => `"${r.distinctId.replaceAll('"', '""')}"`).join('\n')}\n`;
  }

  /**
   * Server-side flag evaluation ($cohort conditions, SEC-16): is this person in the cohort?
   * An anonymous id matches through its identity link, an identified id directly.
   */
  async isMember(projectId: string, cohortId: string, distinctId: string): Promise<boolean> {
    const orgId = await this.orgOf(projectId);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM cohort_members m JOIN cohorts c ON c.id = m.cohort_id
      WHERE m.cohort_id = ${cohortId}::uuid AND c.project_id = ${projectId}::uuid
        AND m.distinct_id IN (${distinctId}::text, (SELECT l.distinct_id FROM identity_links l WHERE l.project_id = ${projectId}::uuid AND l.anonymous_id = ${distinctId}::text))
      LIMIT 1`);
    return rows.length > 0;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async recomputeAll() {
    try {
      await withAdvisoryLock(this.prisma, 'cohorts.recompute', async () => {
        const orgs = await this.prisma.organization.findMany({ where: { status: 'active' }, select: { id: true } });
        for (const { id: orgId } of orgs) {
          const cohorts = await this.prisma.withOrg(orgId, (tx) => tx.cohort.findMany({ where: { kind: 'dynamic' }, select: { id: true, projectId: true } }));
          for (const c of cohorts) {
            try { await this.recompute(orgId, c.projectId, c.id); } catch (e) { this.log.error(`cohort ${c.id}: ${(e as Error).message}`); }
          }
        }
      });
    } catch (e) {
      this.log.error(`recomputeAll failed: ${(e as Error).message}`);
    }
  }
}
