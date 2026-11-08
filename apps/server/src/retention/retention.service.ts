import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { config } from '../config.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { runLocked } from '../core/lock.js';
import { PurgeService } from './purge.service.js';

const DAY = 86_400_000;
const BATCH = 500;
const DEFAULT_EVENTS_DAYS = 395;

/**
 * Daily retention (SEC-06, FR-RPW-11, FR-PRJ-09), under an advisory lock so a second replica does nothing.
 * Order: partitions ahead, whole old partitions dropped, per-project DELETE for shorter retentions, replay blobs then rows,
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

  /** Replay chunks past `retention_replay_days`: S3 objects first, then their rows (a failed S3 call keeps the row for the next run). */
  async purgeReplay(now = new Date()): Promise<number> {
    let total = 0;
    for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, retentionReplayDays: true } })) {
      const cutoff = new Date(now.getTime() - p.retentionReplayDays * DAY);
      for (;;) {
        const rows = await this.prisma.withOrg(p.organizationId, (tx) => tx.replayChunk.findMany({
          where: { projectId: p.id, createdAt: { lt: cutoff } }, take: BATCH, select: { sessionId: true, seq: true, s3Key: true },
        }));
        if (!rows.length) break;
        await this.s3.deleteKeys(rows.map((r) => r.s3Key));
        const sessionIds = [...new Set(rows.map((r) => r.sessionId))];
        await this.prisma.withOrg(p.organizationId, async (tx) => {
          await tx.replayChunk.deleteMany({ where: { projectId: p.id, OR: rows.map((r) => ({ sessionId: r.sessionId, seq: r.seq })) } });
          await tx.$executeRaw`UPDATE sessions SET has_replay = false WHERE project_id = ${p.id}::uuid AND id = ANY(${sessionIds}::text[])
            AND NOT EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = sessions.project_id AND c.session_id = sessions.id)`;
        });
        total += rows.length;
      }
    }
    if (total) this.log.log(`purged ${total} replay chunk(s)`);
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
