import { Injectable, NotFoundException } from '@nestjs/common';
import type { Issue, Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { SourcemapsService, type MapBudget, type SourcemapFile } from '../sourcemaps/sourcemaps.service.js';
import type { IssueDetailQuery, IssuesQuery, UpdateIssueDto } from './dto.js';
import { afterCursor, decodeCursor, encodeCursor, type IssueCursor } from './issues.cursor.js';
import { NO_IMPACT, countPeople, topPages, type ImpactPeriod, type IssuePage } from './issues.impact.js';
import { seenByIssue } from './issues.seen.js';

/**
 * Distinct stacks de-obfuscated for one issue detail (most recent occurrences first). De-obfuscation runs on the event loop, so a
 * request asking for 100 occurrences must not pay for 100 stacks: the others come back unresolved (`stackResolved: null`).
 * Only occurrences that carry a release and a stack count: the others cost nothing and never use up a slot.
 */
export const MAX_RESOLVED_STACKS = 20;

/** Pages named per issue: in the list, and in the detail. */
const LIST_PAGES = 1;
const DETAIL_PAGES = 5;

/** Sessions listed in an issue detail, most recently affected first. */
const MAX_SESSIONS = 50;

/** Resolving pins the version (requested, else the latest seen): only a newer one reopens the issue (ingestion compares versions). */
export const resolvedVersionFor = (status: string, lastVersion: string | null, requested?: string): string | null =>
  (status === 'resolved' ? requested ?? lastVersion : null);

type Occurrence = { id: string; ts: Date; distinct_id: string; session_id: string | null; props: Record<string, unknown> };

@Injectable()
export class IssuesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly maps: SourcemapsService) {}

  async list(projectId: string, q: IssuesQuery) {
    const limit = q.limit ?? 50;
    const sort = q.sort ?? 'lastSeen';
    const cursor = q.cursor ? decodeCursor(q.cursor, sort) : undefined; // 400 before any query
    const statuses = q.status?.split(',');
    const where: Prisma.IssueWhereInput = {
      projectId,
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(q.version ? { versions: { has: q.version } } : {}),
      ...(q.q ? { title: { contains: q.q, mode: 'insensitive' } } : {}),
      // Issues alive during the period. Not `lastSeen` within it: one that went on after a past period would be missing from that period.
      ...(q.from ? { lastSeen: { gte: new Date(q.from) } } : {}),
      ...(q.to ? { firstSeen: { lte: new Date(q.to) } } : {}),
    };
    const period: ImpactPeriod = { from: q.from, to: q.to, version: q.version };
    let rows: Issue[];
    let counts: Map<string, { people: number; occurrences: number }> | undefined;
    if (sort === 'people') ({ rows, counts } = await this.mostAffecting(projectId, where, period, cursor, limit + 1));
    else {
      rows = await this.prisma.tenant((tx) => tx.issue.findMany({
        where: { ...where, ...(cursor ? { AND: [afterCursor(sort, cursor)] } : {}) },
        orderBy: [{ [sort]: 'desc' } as Prisma.IssueOrderByWithRelationInput, { id: 'desc' }], take: limit + 1,
      }));
    }
    const page = rows.slice(0, limit);
    const fingerprints = page.map((i) => i.fingerprint);
    // Side by side (own connections): each reads the $error events of the page once.
    const [replays, people, pages, seen] = await Promise.all([
      this.latestReplays(projectId, page),
      counts ?? (page.length ? this.prisma.tenant((tx) => countPeople(tx, projectId, period, fingerprints)) : new Map<string, { people: number; occurrences: number }>()),
      page.length ? this.prisma.tenant((tx) => topPages(tx, projectId, period, fingerprints, LIST_PAGES)) : new Map<string, { pages: IssuePage[]; pageCount: number }>(),
      this.prisma.tenant((tx) => seenByIssue(tx, projectId, period, page)),
    ]);
    const items = page.map((i) => ({
      ...i, replay: replays.get(i.fingerprint) ?? null, people: people.get(i.fingerprint)?.people ?? 0,
      pages: pages.get(i.fingerprint)?.pages ?? [], pageCount: pages.get(i.fingerprint)?.pageCount ?? 0, seen: seen.get(i.fingerprint) ?? null,
    }));
    return { items, nextCursor: rows.length > limit ? encodeCursor(sort, { ...page[limit - 1], people: items[limit - 1].people }) : null };
  }

  /**
   * The list by people affected. The count depends on the period, so it cannot be a column: every error of the period is counted once
   * (docs/perf.md), then the matching issues are ordered by (people, id) and cut after the cursor.
   */
  private async mostAffecting(projectId: string, where: Prisma.IssueWhereInput, period: ImpactPeriod, cursor: IssueCursor | undefined, take: number) {
    const all = await this.prisma.tenant((tx) => tx.issue.findMany({ where, select: { id: true, fingerprint: true } }));
    const counts = all.length ? await this.prisma.tenant((tx) => countPeople(tx, projectId, period)) : new Map<string, { people: number; occurrences: number }>();
    const after = cursor ? { n: Number(cursor.value), id: cursor.id } : null;
    const ids = all.map((i) => ({ id: i.id, n: counts.get(i.fingerprint)?.people ?? 0 }))
      .filter((i) => !after || i.n < after.n || (i.n === after.n && i.id < after.id))
      .sort((a, b) => b.n - a.n || (a.id < b.id ? 1 : -1))
      .slice(0, take).map((i) => i.id);
    const found = new Map((await this.prisma.tenant((tx) => tx.issue.findMany({ where: { projectId, id: { in: ids } } }))).map((i) => [i.id, i]));
    return { rows: ids.flatMap((id) => found.get(id) ?? []), counts };
  }

  /**
   * Per issue, its latest retained occurrence inside a session whose stored chunks cover that moment ("watch the replay"
   * at the time of the error). One query for the page: a single scan of the $error events between the page's earliest
   * first occurrence and latest last occurrence, each issue keeping its own bounds.
   */
  private async latestReplays(projectId: string, issues: { fingerprint: string; firstSeen: Date; lastSeen: Date }[]) {
    const out = new Map<string, { sessionId: string; ts: Date }>();
    if (!issues.length) return out;
    const from = new Date(Math.min(...issues.map((i) => i.firstSeen.getTime()))).toISOString();
    const to = new Date(Math.max(...issues.map((i) => i.lastSeen.getTime()))).toISOString();
    const rows = await this.prisma.tenant((tx) => tx.$queryRaw<{ fp: string; session_id: string; ts: Date }[]>`
      SELECT DISTINCT ON (f.fp) f.fp, e.session_id, e.ts
      FROM unnest(${issues.map((i) => i.fingerprint)}::text[], ${issues.map((i) => i.firstSeen.toISOString())}::timestamptz[],
                  ${issues.map((i) => i.lastSeen.toISOString())}::timestamptz[]) AS f(fp, fs, ls)
      JOIN events e ON e.props->>'fingerprint' = f.fp AND e.ts BETWEEN f.fs - interval '1 minute' AND f.ls + interval '1 minute'
      JOIN sessions s ON s.project_id = e.project_id AND s.id = e.session_id AND s.has_replay
      WHERE e.project_id = ${projectId}::uuid AND e.name = '$error'
        AND e.ts BETWEEN ${from}::timestamptz - interval '1 minute' AND ${to}::timestamptz + interval '1 minute'
        AND (SELECT min(c.first_ts) <= e.ts AND max(c.last_ts) >= e.ts FROM replay_chunks c WHERE c.project_id = e.project_id AND c.session_id = e.session_id)
      ORDER BY f.fp, e.ts DESC`);
    for (const r of rows) out.set(r.fp, { sessionId: r.session_id, ts: r.ts });
    return out;
  }

  /** Issue + its latest occurrences ($error events, stack de-obfuscated when sources were uploaded) + the sessions they belong to. */
  async detail(orgId: string, projectId: string, id: string, q: IssueDetailQuery) {
    const limit = q.limit ?? 20;
    const issue = await this.prisma.withOrg(orgId, (tx) => tx.issue.findFirst({ where: { id, projectId } }));
    if (!issue) throw new NotFoundException('Issue not found');
    // Explicit UTC instants (a Date parameter is sent without offset and read in the session TimeZone). Occurrences share the
    // upper bound of the session query below, so an error that lands after the issue was read shows in neither.
    const firstSeen = issue.firstSeen.toISOString(), lastSeen = issue.lastSeen.toISOString();
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<Occurrence[]>`
      SELECT id, ts, distinct_id, session_id, props FROM events
      WHERE project_id = ${projectId}::uuid AND name = '$error' AND props->>'fingerprint' = ${issue.fingerprint}
        AND ts <= ${lastSeen}::timestamptz + interval '1 minute'
      ORDER BY ts DESC LIMIT ${limit}`);
    const resolved = new Map<string, Promise<string | null>>();
    const filesByRelease = new Map<string, Promise<SourcemapFile[]>>(); // one sourcemaps query per release for the whole page, not per stack
    const mapBudget: MapBudget = new Set(); // distinct source maps the whole page may load
    const resolve = (release: unknown, stack: unknown): Promise<string | null> => {
      if (typeof release !== 'string' || !release || typeof stack !== 'string' || !stack) return Promise.resolve(null);
      const key = `${release}\n${stack}`;
      let p = resolved.get(key);
      if (!p) {
        p = resolved.size < MAX_RESOLVED_STACKS ? this.maps.deobfuscate(orgId, projectId, release, stack, filesByRelease, mapBudget).catch(() => null) : Promise.resolve(null);
        resolved.set(key, p);
      }
      return p;
    };
    const occurrences = await Promise.all(rows.map(async (r) => {
      const release = r.props.release ?? r.props.app_version;
      return {
        id: r.id, ts: r.ts, distinctId: r.distinct_id, sessionId: r.session_id, release: release ?? null,
        message: r.props.message ?? null, stack: r.props.stack ?? null, stackResolved: await resolve(release, r.props.stack), url: r.props.url ?? null,
      };
    }));
    // Sessions touched by the issue (not only those of the latest occurrences): first occurrence in each, to open the replay at that moment.
    const touched = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ session_id: string; first_ts: Date; n: number }[]>`
      SELECT e.session_id, min(e.ts) AS first_ts, count(*)::int AS n FROM events e
      WHERE e.project_id = ${projectId}::uuid AND e.name = '$error' AND e.props->>'fingerprint' = ${issue.fingerprint} AND e.session_id IS NOT NULL
        AND e.ts BETWEEN ${firstSeen}::timestamptz - interval '1 minute' AND ${lastSeen}::timestamptz + interval '1 minute'
        -- events outlive deleted or purged sessions: only sessions that still exist take one of the MAX_SESSIONS slots
        AND EXISTS (SELECT 1 FROM sessions s WHERE s.project_id = e.project_id AND s.id = e.session_id)
      GROUP BY e.session_id ORDER BY max(e.ts) DESC LIMIT ${MAX_SESSIONS}`);
    const rowsById = new Map(touched.length
      ? (await this.prisma.withOrg(orgId, (tx) => tx.session.findMany({
        where: { projectId, id: { in: touched.map((t) => t.session_id) } },
        select: { id: true, distinctId: true, startedAt: true, durationMs: true, errorCount: true, hasReplay: true, platform: true, appVersion: true, country: true },
      }))).map((r) => [r.id, r] as const)
      : []);
    const sessions = touched.flatMap((t) => {
      const r = rowsById.get(t.session_id);
      return r ? [{ ...r, errorAt: t.first_ts, occurrences: t.n }] : [];
    });
    const period: ImpactPeriod = { from: q.from, to: q.to, version: q.version };
    const fp = [issue.fingerprint];
    const [count, where, seen] = await Promise.all([
      this.prisma.withOrg(orgId, (tx) => countPeople(tx, projectId, period, fp)).then((m) => m.get(issue.fingerprint)),
      this.prisma.withOrg(orgId, (tx) => topPages(tx, projectId, period, fp, DETAIL_PAGES)).then((m) => m.get(issue.fingerprint)),
      this.prisma.withOrg(orgId, (tx) => seenByIssue(tx, projectId, period, [issue])).then((m) => m.get(issue.fingerprint) ?? null),
    ]);
    return { issue, occurrences, sessions, impact: { ...NO_IMPACT, ...count, ...where }, seen };
  }

  async setStatus(t: TenantStore, projectId: string, id: string, dto: UpdateIssueDto) {
    const row = await this.prisma.tenant(async (tx) => {
      const cur = await tx.issue.findFirst({ where: { id, projectId } });
      if (!cur) throw new NotFoundException('Issue not found');
      const resolvedVersion = resolvedVersionFor(dto.status, cur.lastVersion, dto.resolvedVersion);
      return tx.issue.update({ where: { id }, data: { status: dto.status, resolvedVersion } });
    });
    await this.audit.log(t.orgId!, t.principal, 'issue.status', id, { status: dto.status, resolvedVersion: row.resolvedVersion });
    return row;
  }
}
