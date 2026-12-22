import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AnalyticsService } from '../analytics/analytics.service.js';
import type { CohortDefinition, CohortRule } from '../analytics/sql/cohort.js';
import { QueryError } from '../analytics/sql/common.js';
import { AuditService } from '../core/audit.service.js';
import { runLocked } from '../core/lock.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { Principal } from '../core/tenant-context.js';
import { isObject } from '../ingest/ingest.lib.js';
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

/**
 * Cells that spreadsheets run as formulas: the export prefixes them with an apostrophe, the import removes it again. An id that already
 * starts with apostrophes before such a character ("'=x") is prefixed too ("''=x"), and the import removes ONE apostrophe from whatever
 * starts with apostrophes then a formula character: "=x" exports as "'=x", "'=x" as "''=x", and each comes back as it was. (Files exported
 * before this rule read the same way, except that "'=x" and "=x" were then both written "'=x".)
 */
const FORMULA_START = /^'*[=+\-@\t\r]/;
const ESCAPED_FORMULA = /^'+[=+\-@\t\r]/;
export const csvCell = (id: string): string => `"${(FORMULA_START.test(id) ? `'${id}` : id).replaceAll('"', '""')}"`;

/** One id per line, comma or semicolon (quoted cells may contain separators and "" quotes), optional header, deduplicated. */
export function parseIds(csv: string): string[] {
  const cells: string[] = [];
  // `tail`: what follows a closing quote up to the separator ('"a" ,b'): blanks there are not part of the id.
  let cur = '', tail = '', quoted = false, wasQuoted = false;
  const end = () => { cells.push(wasQuoted ? cur + tail.trimEnd() : cur.trim()); cur = ''; tail = ''; wasQuoted = false; };
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (quoted) {
      if (c !== '"') cur += c;
      else if (csv[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
    } else if (c === '"' && !wasQuoted && cur.trim() === '') { quoted = true; wasQuoted = true; cur = ''; }
    else if (c === ',' || c === ';' || c === '\n' || c === '\r') end();
    else if (wasQuoted) tail += c;
    else cur += c;
  }
  end();
  const ids = cells.map((s) => (ESCAPED_FORMULA.test(s) ? s.slice(1) : s)).filter((s) => s && s.toLowerCase() !== 'distinct_id');
  return [...new Set(ids)];
}

@Injectable()
export class CohortsService {
  private readonly log = new Logger('CohortsService');

  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly audit: AuditService) {}

  list(orgId: string, projectId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const cohorts = await tx.cohort.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
      const counts = await tx.cohortMember.groupBy({ by: ['cohortId'], where: { cohortId: { in: cohorts.map((c) => c.id) } }, _count: true });
      return cohorts.map((c) => ({ ...c, memberCount: counts.find((x) => x.cohortId === c.id)?._count ?? 0 }));
    });
  }

  async get(orgId: string, projectId: string, id: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const c = await tx.cohort.findFirst({ where: { id, projectId } });
      if (!c) throw new NotFoundException();
      return { ...c, memberCount: await tx.cohortMember.count({ where: { cohortId: id } }) };
    });
  }

  async create(orgId: string, projectId: string, d: { name: string; kind: 'dynamic' | 'static'; definition?: CohortDefinitionDto; distinctIds?: string[] }, actor?: Principal) {
    if (d.kind === 'dynamic' && !d.definition) throw new BadRequestException('definition is required for a dynamic cohort');
    const c = await this.prisma.withOrg(orgId, (tx) => tx.cohort.create({
      data: { projectId, organizationId: orgId, name: d.name, kind: d.kind, definition: d.definition ? (toDefinition(d.definition) as object) : {} },
    }));
    try {
      if (d.kind === 'dynamic') await this.recompute(orgId, projectId, c.id);
      else if (d.distinctIds?.length) await this.replaceMembers(orgId, c.id, d.distinctIds);
    } catch (err) {
      // "Cohort too large", a failing member insert, a database hiccup: do not leave an empty cohort behind an error response (a retry would create a duplicate).
      await this.prisma.withOrg(orgId, (tx) => tx.cohort.delete({ where: { id: c.id } })).catch(() => undefined);
      throw err;
    }
    await this.audit.log(orgId, actor, 'cohort.create', c.id, { name: d.name, kind: d.kind });
    return this.get(orgId, projectId, c.id);
  }

  /**
   * A new definition is evaluated before anything is written: a rule that cannot be evaluated, or a result that is too large, is refused
   * with the cohort (definition and members) unchanged. Saving the definition first left a cohort whose rules and members disagreed.
   */
  async update(orgId: string, projectId: string, id: string, d: { name?: string; definition?: CohortDefinitionDto }, actor?: Principal) {
    const c = await this.get(orgId, projectId, id);
    if (d.definition && c.kind !== 'dynamic') throw new BadRequestException('Only dynamic cohorts have a definition');
    const definition = d.definition ? toDefinition(d.definition) : undefined;
    const uids = definition ? await this.evaluate(orgId, projectId, definition) : undefined;
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.cohort.update({ where: { id }, data: { name: d.name, definition: definition as object | undefined } });
      if (uids) await this.writeMembers(tx, orgId, id, uids);
    });
    await this.audit.log(orgId, actor, 'cohort.update', id, { name: d.name ?? c.name, definitionChanged: !!definition });
    return this.get(orgId, projectId, id);
  }

  async remove(orgId: string, projectId: string, id: string, actor?: Principal) {
    const c = await this.get(orgId, projectId, id);
    await this.prisma.withOrg(orgId, (tx) => tx.cohort.delete({ where: { id } })); // members cascade
    await this.audit.log(orgId, actor, 'cohort.delete', id, { name: c.name, kind: c.kind });
  }

  /** Members of a dynamic cohort definition, or a 400 when a rule cannot be evaluated or the result is too large. */
  private async evaluate(orgId: string, projectId: string, definition: CohortDefinition): Promise<string[]> {
    const scope = await this.analytics.scope(projectId, orgId);
    const uids = await this.analytics.store.cohortUids(scope, definition, MAX_MEMBERS + 1) // one more: "too large" without loading them all
      .catch((e: unknown) => { throw e instanceof QueryError ? new BadRequestException(e.message) : e; }); // a rule that cannot be evaluated is the caller's mistake
    if (uids.length > MAX_MEMBERS) throw new BadRequestException(`Cohort too large (> ${MAX_MEMBERS} members)`);
    return uids;
  }

  /** Re-evaluates a dynamic cohort now and materializes it in cohort_members. `actor`: set by a user's request (audited), not by the hourly job. */
  async recompute(orgId: string, projectId: string, id: string, actor?: Principal) {
    const c = await this.get(orgId, projectId, id);
    if (c.kind !== 'dynamic') throw new BadRequestException('Static cohorts are not recomputed');
    await this.replaceMembers(orgId, id, await this.evaluate(orgId, projectId, c.definition as unknown as CohortDefinition));
    if (actor) await this.audit.log(orgId, actor, 'cohort.recompute', id, { name: c.name });
    return this.get(orgId, projectId, id);
  }

  /** Makes cohort_members equal to `ids` (diff: unchanged members are not rewritten). */
  async replaceMembers(orgId: string, id: string, ids: string[]) {
    if (ids.length > MAX_MEMBERS) throw new BadRequestException(`At most ${MAX_MEMBERS} members`);
    await this.prisma.withOrg(orgId, (tx) => this.writeMembers(tx, orgId, id, ids));
  }

  private async writeMembers(tx: Tx, orgId: string, id: string, ids: string[]) {
    await tx.$executeRaw`DELETE FROM cohort_members WHERE cohort_id = ${id}::uuid AND distinct_id <> ALL(${ids}::text[])`;
    await tx.$executeRaw`INSERT INTO cohort_members (cohort_id, organization_id, distinct_id)
      SELECT ${id}::uuid, ${orgId}::uuid, x FROM unnest(${ids}::text[]) AS x ON CONFLICT DO NOTHING`;
    await tx.cohort.update({ where: { id }, data: { lastComputedAt: new Date() } });
  }

  async setStaticMembers(orgId: string, projectId: string, id: string, d: { distinctIds?: string[]; csv?: string }, actor?: Principal) {
    const c = await this.get(orgId, projectId, id);
    if (c.kind !== 'static') throw new BadRequestException('Members of a dynamic cohort are computed from its rules');
    const ids = [...new Set([...(d.distinctIds ?? []), ...(d.csv ? parseIds(d.csv) : [])])];
    await this.replaceMembers(orgId, id, ids);
    await this.audit.log(orgId, actor, 'cohort.members', id, { name: c.name, count: ids.length });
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
    return `distinct_id\n${rows.map((r) => csvCell(r.distinctId)).join('\n')}\n`;
  }

  /**
   * Who server-side flags are evaluated for (SEC-16), shared by POST /i/v1/flags and the admin preview: an anonymous id
   * follows its identity link first, since persons and cohort_members hold the unified id. Returns that person's stored
   * traits and which of `cohortIds` (uuids) they belong to.
   */
  async flagContext(orgId: string, projectId: string, distinctId: string, cohortIds: string[]): Promise<{ traits: Record<string, unknown>; memberOf: Set<string> }> {
    const [row] = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ traits: unknown; cohorts: string[] }[]>`
      WITH u AS (SELECT COALESCE((SELECT l.distinct_id FROM identity_links l WHERE l.project_id = ${projectId}::uuid AND l.anonymous_id = ${distinctId}::text), ${distinctId}::text) AS id)
      SELECT (SELECT p.traits FROM persons p WHERE p.project_id = ${projectId}::uuid AND p.distinct_id = u.id) AS traits,
             ARRAY(SELECT m.cohort_id::text FROM cohort_members m JOIN cohorts c ON c.id = m.cohort_id
                   WHERE c.project_id = ${projectId}::uuid AND m.distinct_id = u.id AND m.cohort_id = ANY(${cohortIds}::uuid[])) AS cohorts
      FROM u`);
    return { traits: isObject(row?.traits) ? row.traits : {}, memberOf: new Set(row?.cohorts ?? []) };
  }

  /** Is this person in the cohort? See flagContext. */
  async isMember(projectId: string, cohortId: string, distinctId: string): Promise<boolean> {
    const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { organizationId: true } });
    if (!p) throw new NotFoundException();
    return (await this.flagContext(p.organizationId, projectId, distinctId, [cohortId])).memberOf.has(cohortId);
  }

  @Cron(CronExpression.EVERY_HOUR)
  recomputeAll() {
    return runLocked(this.log, 'cohorts.recompute', async () => {
      const orgs = await this.prisma.organization.findMany({ where: { status: 'active' }, select: { id: true } });
      for (const { id: orgId } of orgs) {
        const cohorts = await this.prisma.withOrg(orgId, (tx) => tx.cohort.findMany({ where: { kind: 'dynamic' }, select: { id: true, projectId: true } }));
        for (const c of cohorts) {
          try { await this.recompute(orgId, c.projectId, c.id); } catch (e) { this.log.error(`cohort ${c.id}: ${(e as Error).message}`); }
        }
      }
    });
  }
}
