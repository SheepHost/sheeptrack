import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { config } from '../config.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { runLocked } from '../core/lock.js';
import { PurgeService } from './purge.service.js';

const DAY = 86_400_000;
/** Old chunk rows read per page of the replay purge, and sessions deleted together (each carries its chunks: tens to hundreds of rows). */
const REPLAY_PAGE = 500;
const REPLAY_SESSION_BATCH = 100;
const HEATMAP_BATCH = 50_000;
const DEFAULT_EVENTS_DAYS = 395;

/**
 * Daily retention (SEC-06, FR-RPW-11, FR-PRJ-09), under an advisory lock so a second replica does nothing.
 * Order: partitions ahead, whole old partitions dropped, per-project DELETE for shorter retentions, replay blobs then rows, heatmap aggregates,
 * consent logs, organizations whose deletion grace period is over.
 */
@Injectable()
export class RetentionService {
  private readonly log = new Logger('Retention');

  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly purge: PurgeService) {}

  @Cron('30 2 * * *')
  tick() {
    return runLocked(this.log, 'retention', () => this.runAll());
  }

  async runAll(now = new Date()) {
    const steps: [string, () => Promise<unknown>][] = [
      ['partitions', () => this.ensurePartitions()],
      ['drop partitions', () => this.dropOldPartitions(now)],
      ['events', () => this.purgeEvents(now)],
      ['replay', () => this.purgeReplay(now)],
      ['heatmaps', () => this.purgeHeatmaps(now)],
      ['consent logs', () => this.purgeConsentLogs(now)],
      ['organization deletions', () => this.deleteDueOrganizations(now)],
    ];
    for (const [name, fn] of steps) {
      try {
        await fn();
      } catch (err) {
        this.log.error(`${name} failed: ${(err as Error).message}`); // one failing step must not starve the others
      }
    }
  }

  ensurePartitions() {
    return this.prisma.$executeRaw`SELECT ensure_event_partitions(0, 3)`;
  }

  /** Drops monthly partitions entirely older than the longest retention of any project. */
  async dropOldPartitions(now = new Date()): Promise<number> {
    const max = (await this.prisma.project.aggregate({ _max: { retentionEventsDays: true } }))._max.retentionEventsDays ?? DEFAULT_EVENTS_DAYS;
    const cutoff = new Date(now.getTime() - max * DAY);
    const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT drop_old_event_partitions(${cutoff}::timestamptz) AS n`;
    if (n) this.log.log(`dropped ${n} event partition(s) older than ${cutoff.toISOString()}`);
    return n;
  }

  /** Per-project DELETE: projects with a retention shorter than the partition horizon (and the default partition). */
  async purgeEvents(now = new Date()) {
    for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, retentionEventsDays: true, retentionReplayDays: true } })) {
      const events = new Date(now.getTime() - p.retentionEventsDays * DAY);
      // A session row is kept as long as its events or its replay might still be browsed.
      const sessions = new Date(now.getTime() - Math.max(p.retentionEventsDays, p.retentionReplayDays) * DAY);
      await this.prisma.deleteBatched(p.organizationId, 'events', 'project_id, ts, id', Prisma.sql`project_id = ${p.id}::uuid AND ts < ${events}`);
      await this.prisma.deleteBatched(p.organizationId, 'sessions', 'project_id, id', Prisma.sql`project_id = ${p.id}::uuid AND ended_at < ${sessions}`);
    }
  }

  /**
   * Replay past `retention_replay_days`, one whole session at a time: a session goes (every chunk row and blob, then `has_replay`) once its
   * LAST chunk is older than the cutoff. Deleting chunk by chunk would cut the first ones of a session that straddles the cutoff, FullSnapshot
   * included, and leave a replay that cannot start. S3 objects first, then rows (a failed S3 call keeps the rows for the next run).
   * The old chunks are read page by page, oldest first, through the (project, created_at) index; a cursor moves past the sessions that
   * are kept, so a project with millions of chunks costs one index range per page, never a scan of the whole table.
   */
  async purgeReplay(now = new Date()): Promise<number> {
    let total = 0;
    for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, retentionReplayDays: true } })) {
      const cutoff = new Date(now.getTime() - p.retentionReplayDays * DAY);
      let after: { at: string; sessionId: string; seq: number } | null = null; // `at` as text: a Date would cut the microseconds and re-read the same rows
      for (;;) {
        const page: { session_id: string; seq: number; at: string }[] = await this.prisma.withOrg(p.organizationId, (tx) => tx.$queryRaw`
          SELECT session_id, seq, created_at::text AS at FROM replay_chunks
          WHERE project_id = ${p.id}::uuid AND created_at < ${cutoff}::timestamptz
            ${after ? Prisma.sql`AND (created_at, session_id, seq) > (${after.at}::timestamptz, ${after.sessionId}::text, ${after.seq}::int)` : Prisma.empty}
          ORDER BY created_at, session_id, seq LIMIT ${REPLAY_PAGE}::int`);
        if (!page.length) break;
        const last = page[page.length - 1];
        after = { at: last.at, sessionId: last.session_id, seq: last.seq };
        const candidates = [...new Set(page.map((r) => r.session_id))];
        // Sessions that still have a chunk inside the retention (they straddle the cutoff) are kept whole.
        const alive = new Set((await this.prisma.withOrg(p.organizationId, (tx) => tx.$queryRaw<{ session_id: string }[]>`
          SELECT DISTINCT session_id FROM replay_chunks WHERE project_id = ${p.id}::uuid AND session_id = ANY(${candidates}::text[]) AND created_at >= ${cutoff}::timestamptz`)).map((r) => r.session_id));
        const sessionIds = candidates.filter((id) => !alive.has(id));
        for (let i = 0; i < sessionIds.length; i += REPLAY_SESSION_BATCH) total += await this.purgeSessions(p.id, p.organizationId, sessionIds.slice(i, i + REPLAY_SESSION_BATCH));
        if (page.length < REPLAY_PAGE) break;
      }
    }
    if (total) this.log.log(`purged ${total} replay chunk(s)`);
    return total;
  }

  /** Every chunk of these sessions: blobs first, then exactly the rows read, then `has_replay`. */
  private async purgeSessions(projectId: string, orgId: string, sessionIds: string[]): Promise<number> {
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.replayChunk.findMany({ where: { projectId, sessionId: { in: sessionIds } }, select: { sessionId: true, seq: true, s3Key: true } }));
    await this.s3.deleteKeys(rows.map((r) => r.s3Key));
    await this.prisma.withOrg(orgId, async (tx) => {
      // Only the rows whose blob is gone: a chunk that arrived since the read (a late upload) is left alone and keeps its session alive.
      await tx.$executeRaw`DELETE FROM replay_chunks c USING unnest(${rows.map((r) => r.sessionId)}::text[], ${rows.map((r) => r.seq)}::int[]) AS d(session_id, seq)
        WHERE c.project_id = ${projectId}::uuid AND c.session_id = d.session_id AND c.seq = d.seq`;
      await tx.$executeRaw`UPDATE sessions SET has_replay = false WHERE project_id = ${projectId}::uuid AND id = ANY(${sessionIds}::text[])
        AND NOT EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = sessions.project_id AND c.session_id = sessions.id)`;
    });
    return rows.length;
  }

  /**
   * Heatmap aggregates past the project's event retention. Their `url_pattern` is the raw path of a page view, which can name a person
   * (/patients/jean.dupont): kept no longer than the events it was computed from. `day` is a local date: the cutoff is a date too.
   */
  async purgeHeatmaps(now = new Date()): Promise<number> {
    let total = 0;
    for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, retentionEventsDays: true } })) {
      const cutoff = new Date(now.getTime() - p.retentionEventsDays * DAY).toISOString().slice(0, 10);
      for (;;) {
        const n = await this.prisma.withOrg(p.organizationId, (tx) => tx.$executeRaw`
          DELETE FROM heatmap_aggregates WHERE ctid IN (
            SELECT ctid FROM heatmap_aggregates WHERE project_id = ${p.id}::uuid AND day < ${cutoff}::date LIMIT ${HEATMAP_BATCH}::int)`, { timeout: 300_000 });
        total += n;
        if (n < HEATMAP_BATCH) break;
      }
    }
    if (total) this.log.log(`purged ${total} heatmap aggregate row(s)`);
    return total;
  }

  async purgeConsentLogs(now = new Date()) {
    const cutoff = new Date(now.getTime() - config.consentLogRetentionDays * DAY);
    const orgs = await this.prisma.project.findMany({ distinct: ['organizationId'], select: { organizationId: true } });
    for (const { organizationId } of orgs) {
      await this.prisma.withOrg(organizationId, (tx) => tx.$executeRaw`DELETE FROM consent_logs WHERE ts < ${cutoff}`);
    }
  }

  /** FR-ORG-12: organizations whose grace period has elapsed. Blobs first, rows after; a failure is retried at the next run. */
  async deleteDueOrganizations(now = new Date()): Promise<number> {
    const due = await this.prisma.organization.findMany({ where: { deletionScheduledAt: { lte: now } }, select: { id: true } });
    for (const { id } of due) {
      try {
        await this.purge.deleteOrganization(id);
        this.log.log(`organization ${id} deleted after its grace period`);
      } catch (e) {
        this.log.error(`organization ${id} deletion failed, retried at the next run: ${(e as Error).message}`); // the others still go
      }
    }
    return due.length;
  }
}
