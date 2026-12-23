import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { config } from '../config.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { runLocked } from '../core/lock.js';
import { MODULE_GATE, type ModuleGate } from '../modules/gate.js';
import { EXTENDED_REPLAY_GRACE_DAYS, type ReplayRetentionFields, effectiveReplayDays, hasExtendedReplay } from './replay-retention.js';
import { AUDIT_RETENTION, type AuditRetentionPolicy } from '../modules/audit-retention.js';
import { PurgeService } from './purge.service.js';

const DAY = 86_400_000;
/** Old chunk rows read per page of the replay purge, and sessions deleted together (each carries its chunks: tens to hundreds of rows). */
const REPLAY_PAGE = 500;
const REPLAY_SESSION_BATCH = 100;
const HEATMAP_BATCH = 50_000;
const DEFAULT_EVENTS_DAYS = 395;
/** Projects read per page: the retention jobs never hold every project of the instance in memory. */
const PROJECT_PAGE = 200;
/** Operator (back office) audit entries are kept one year; the database function refuses less. */
const OPERATOR_AUDIT_DAYS = 365;
/** Days an invitation is kept after it expired. */
const INVITATION_KEEP_DAYS = 30;
/** Rows deleted per transaction for persons, identity links and issues. */
const PERSON_BATCH = 10_000;
type ProjectRow = { id: string; organizationId: string; retentionEventsDays: number; retentionReplayDays: number; retentionReplayExtendedDays: number | null; retentionReplayExtendedLostAt: Date | null };

/**
 * Daily retention (SEC-06, FR-RPW-11, FR-PRJ-09), under an advisory lock so a second replica does nothing.
 * Order: partitions ahead, whole old partitions dropped, per-project DELETE for shorter retentions, replay blobs then rows, heatmap aggregates,
 * persons / identity links / cohort members / issues / replay summaries, consent logs, organizations whose deletion grace period is over,
 * contract acceptances of organizations deleted 5 years ago.
 */
@Injectable()
export class RetentionService {
  private readonly log = new Logger('Retention');

  constructor(
    private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly purge: PurgeService,
    @Inject(MODULE_GATE) private readonly gate: ModuleGate,
    @Optional() @Inject(AUDIT_RETENTION) private readonly auditRetention?: AuditRetentionPolicy,
  ) {}

  /**
   * Replay duration of a project: its extended duration only while the organization has `extended_replay`. When the gate cannot answer,
   * `onGateError: 'keep'` assumes the module (keeps more, deletes nothing); `'throw'` lets the caller skip the project until the next run.
   */
  private async replayDays(p: ReplayRetentionFields & { id: string; organizationId: string }, onGateError: 'keep' | 'throw', now: Date): Promise<number> {
    if (!hasExtendedReplay(p)) return p.retentionReplayDays;
    let available: boolean;
    try {
      available = await this.gate.has(p.organizationId, 'extended_replay');
    } catch (err) {
      if (onGateError === 'throw') throw err;
      this.log.warn(`module check failed for organization ${p.organizationId}, extended replay assumed: ${(err as Error).message}`);
      return effectiveReplayDays(p, true, now);
    }
    // Grace period: remember when the loss was first seen (once), forget it when the module is back.
    if (available && p.retentionReplayExtendedLostAt) {
      await this.prisma.project.update({ where: { id: p.id }, data: { retentionReplayExtendedLostAt: null } });
      p.retentionReplayExtendedLostAt = null;
    } else if (!available && !p.retentionReplayExtendedLostAt) {
      const { count } = await this.prisma.project.updateMany({ where: { id: p.id, retentionReplayExtendedLostAt: null }, data: { retentionReplayExtendedLostAt: now } });
      if (count) this.log.log(`organization ${p.organizationId} lost extended_replay: replays kept ${EXTENDED_REPLAY_GRACE_DAYS} more days (project ${p.id})`);
      p.retentionReplayExtendedLostAt = now;
    }
    return effectiveReplayDays(p, available, now);
  }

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
      ['personal data', () => this.purgePersonalData(now)],
      ['consent logs', () => this.purgeConsentLogs(now)],
      ['audit log', () => this.purgeAuditLog(now)],
      ['operator audit log', () => this.purgeOperatorAudit(now)],
      ['expired invitations', () => this.purgeInvitations(now)],
      ['organization deletions', () => this.deleteDueOrganizations(now)],
      ['contract acceptances', () => this.purgeContractAcceptances()],
    ];
    for (const [name, fn] of steps) {
      try {
        await fn();
      } catch (err) {
        this.log.error(`${name} failed: ${(err as Error).message}`); // one failing step must not starve the others
      }
    }
  }

  /** Proofs of acceptance of the data processing agreement, 5 years after their organization was deleted (the delay is fixed in the database). */
  async purgeContractAcceptances(): Promise<number> {
    const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT purge_dpa_acceptances() AS n`;
    if (n) this.log.log(`removed ${n} contract acceptance(s) of organizations deleted more than 5 years ago`);
    return n;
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
    for await (const p of this.projects({ id: true, organizationId: true, retentionEventsDays: true, retentionReplayDays: true, retentionReplayExtendedDays: true, retentionReplayExtendedLostAt: true })) {
      await this.eachProject('events', p.id, async () => {
        const events = new Date(now.getTime() - p.retentionEventsDays * DAY);
        // A session row is kept as long as its events or its replay might still be browsed.
        const sessions = new Date(now.getTime() - Math.max(p.retentionEventsDays, await this.replayDays(p, 'keep', now)) * DAY);
        await this.prisma.deleteBatched(p.organizationId, 'events', 'project_id, ts, id', Prisma.sql`project_id = ${p.id}::uuid AND ts < ${events}`);
        await this.prisma.deleteBatched(p.organizationId, 'sessions', 'project_id, id', Prisma.sql`project_id = ${p.id}::uuid AND ended_at < ${sessions}`);
      });
    }
  }

  /** Projects page by page (keyset on id, `PROJECT_PAGE` per query), so memory stays flat however many projects exist; one added or removed during the run does not shift the pages. */
  private async *projects<S extends { [K in keyof ProjectRow]?: true }>(select: S): AsyncGenerator<Pick<ProjectRow, (keyof S & keyof ProjectRow) | 'id'>> {
    let after: string | undefined;
    for (;;) {
      // The select is widened to a plain object: Prisma's result type over a generic select cannot be resolved, so the page is typed by hand.
      const page = (await this.prisma.project.findMany({ select: { ...select, id: true } as Prisma.ProjectSelect, orderBy: { id: 'asc' }, take: PROJECT_PAGE, ...(after ? { where: { id: { gt: after } } } : {}) })) as unknown as { id: string }[];
      for (const p of page) yield p as unknown as Pick<ProjectRow, (keyof S & keyof ProjectRow) | 'id'>;
      if (page.length < PROJECT_PAGE) return;
      after = page[page.length - 1].id;
    }
  }

  /** One project failing (a timeout, a missing blob store) must not stop the purge of every project after it: it is logged and retried at the next run. */
  private async eachProject(step: string, projectId: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      this.log.error(`${step} purge of project ${projectId} failed, retried at the next run: ${(err as Error).message}`);
    }
  }

  /**
   * Replay past `retention_replay_days` (or `retention_replay_extended_days` while the organization has the extended_replay module, and 30 days after it lost it), one whole session at a time: a session goes (every chunk row and blob, then `has_replay`, with `replay_purged_at`) once its
   * LAST chunk is older than the cutoff. Deleting chunk by chunk would cut the first ones of a session that straddles the cutoff, FullSnapshot
   * included, and leave a replay that cannot start. S3 objects first, then rows (a failed S3 call keeps the rows for the next run).
   * The old chunks are read page by page, oldest first, through the (project, created_at) index; a cursor moves past the sessions that
   * are kept, so a project with millions of chunks costs one index range per page, never a scan of the whole table.
   */
  async purgeReplay(now = new Date()): Promise<number> {
    let total = 0;
    for await (const p of this.projects({ id: true, organizationId: true, retentionReplayDays: true, retentionReplayExtendedDays: true, retentionReplayExtendedLostAt: true })) {
      await this.eachProject('replay', p.id, async () => {
        const cutoff = new Date(now.getTime() - (await this.replayDays(p, 'throw', now)) * DAY);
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
          for (let i = 0; i < candidates.length; i += REPLAY_SESSION_BATCH) total += await this.purgeSessions(p.id, p.organizationId, candidates.slice(i, i + REPLAY_SESSION_BATCH), cutoff);
          if (page.length < REPLAY_PAGE) break;
        }
      });
    }
    if (total) this.log.log(`purged ${total} replay chunk(s)`);
    return total;
  }

  /**
   * Every chunk of these sessions: blobs first, then exactly the rows read, then `has_replay`. A session with a chunk inside the retention
   * (`created_at >= cutoff`: it straddles the cutoff, or it resumed after the page of old chunks was read) is skipped by the read itself, in
   * the statement that lists the chunks to delete: there is no gap between a separate "alive" check and that read.
   * What stays open: a chunk that arrives after this read, while the blobs are being deleted, does not save the old chunks of its session
   * (the window is one batch of sessions wide); closing it would need a lock shared with ingestion.
   */
  private async purgeSessions(projectId: string, orgId: string, sessionIds: string[], cutoff: Date): Promise<number> {
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ session_id: string; seq: number; s3_key: string }[]>`
      SELECT c.session_id, c.seq, c.s3_key FROM replay_chunks c
      WHERE c.project_id = ${projectId}::uuid AND c.session_id = ANY(${sessionIds}::text[])
        AND NOT EXISTS (SELECT 1 FROM replay_chunks f WHERE f.project_id = c.project_id AND f.session_id = c.session_id AND f.created_at >= ${cutoff}::timestamptz)`);
    await this.s3.deleteKeys(rows.map((r) => r.s3_key));
    await this.prisma.withOrg(orgId, async (tx) => {
      // Only the rows whose blob is gone: a chunk that arrived since the read (a late upload) is left alone and keeps its session alive.
      await tx.$executeRaw`DELETE FROM replay_chunks c USING unnest(${rows.map((r) => r.session_id)}::text[], ${rows.map((r) => r.seq)}::int[]) AS d(session_id, seq)
        WHERE c.project_id = ${projectId}::uuid AND c.session_id = d.session_id AND c.seq = d.seq`;
      // replay_purged_at: the session page then says the replay expired, instead of not knowing why there is none.
      await tx.$executeRaw`UPDATE sessions SET has_replay = false, replay_purged_at = now() WHERE project_id = ${projectId}::uuid AND id = ANY(${sessionIds}::text[])
        AND NOT EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = sessions.project_id AND c.session_id = sessions.id)`;
    });
    return rows.length;
  }

  /**
   * Heatmap aggregates past the project's event retention. Their `url_pattern` is the raw path of a page view, which can name a person
   * (/patients/jean.dupont): kept no longer than the events it was computed from.
   * `day` is a date in the project's time zone while the cutoff is the UTC date of `now - retention`: a row can leave up to one day early or late.
   * No index covers (project_id, day) on heatmap_aggregates (the primary key has url_pattern between the two), so each batch of the loop below
   * is a sequential scan, or a walk over the project's whole key range, not a range scan on `day`. Fine for a daily job; an index
   * (project_id, day) would fix it (a migration, left to a separate decision).
   */
  async purgeHeatmaps(now = new Date()): Promise<number> {
    let total = 0;
    for await (const p of this.projects({ id: true, organizationId: true, retentionEventsDays: true })) {
      await this.eachProject('heatmaps', p.id, async () => {
        const cutoff = new Date(now.getTime() - p.retentionEventsDays * DAY).toISOString().slice(0, 10);
        for (;;) {
          const n = await this.prisma.withOrg(p.organizationId, (tx) => tx.$executeRaw`
            DELETE FROM heatmap_aggregates WHERE ctid IN (
              SELECT ctid FROM heatmap_aggregates WHERE project_id = ${p.id}::uuid AND day < ${cutoff}::date LIMIT ${HEATMAP_BATCH}::int)`, { timeout: 300_000 });
          total += n;
          if (n < HEATMAP_BATCH) break;
        }
      });
    }
    if (total) this.log.log(`purged ${total} heatmap aggregate row(s)`);
    return total;
  }

  /**
   * Consent receipts older than CONSENT_LOG_RETENTION_DAYS, but never one a visitor's consent still rests on: the ingestion front door
   * accepts a consent for `validity_days` after its receipt, so a project whose banner is valid longer than the retention keeps its
   * receipts that long (the longest validity of any of its consent configs, 180 days where a config does not say).
   */
  async purgeConsentLogs(now = new Date()) {
    for await (const p of this.projects({ id: true, organizationId: true })) {
      await this.eachProject('consent logs', p.id, () => this.prisma.withOrg(p.organizationId, async (tx) => {
        const [{ days }] = await tx.$queryRaw<{ days: number }[]>`
          SELECT COALESCE(max(CASE WHEN settings ->> 'validity_days' ~ '^[0-9]{1,5}$' THEN (settings ->> 'validity_days')::numeric ELSE 180 END), 0)::float8 AS days FROM consent_configs WHERE project_id = ${p.id}::uuid`;
        const cutoff = new Date(now.getTime() - Math.max(config.consentLogRetentionDays, Number(days)) * DAY);
        await tx.$executeRaw`DELETE FROM consent_logs WHERE project_id = ${p.id}::uuid AND ts < ${cutoff}`;
      }));
    }
  }

  /**
   * Personal data kept outside the events, no longer than the events it was derived from (the project's event retention):
   * - persons (traits can hold an email or a name) whose last event is older than the cutoff, with their cohort memberships and identity links
   *   (the ids they were merged from or into), removed in the same transaction as the person;
   * - identity links older than the cutoff whose unified id has no person left (links of a person still active are kept: they are what merges
   *   its anonymous events);
   * - issues not seen since the cutoff (the title is the error message, which can quote a name or an email); the GitHub issue stays on GitHub;
   * - replay AI summaries older than the replay retention (they describe what the visitor did; the session row may live longer).
   * Each statement works by batches, so a big project never runs one transaction past its timeout.
   */
  async purgePersonalData(now = new Date()) {
    const total = { persons: 0, links: 0, issues: 0, summaries: 0 };
    for await (const p of this.projects({ organizationId: true, retentionEventsDays: true, retentionReplayDays: true })) {
      await this.eachProject('personal data', p.id, async () => {
        const cutoff = new Date(now.getTime() - p.retentionEventsDays * DAY);
        const replayCutoff = new Date(now.getTime() - p.retentionReplayDays * DAY);
        const batched = async (run: (tx: Tx) => Promise<number>) => {
          let sum = 0;
          for (;;) {
            const n = await this.prisma.withOrg(p.organizationId, run, { timeout: 300_000 });
            sum += n;
            if (n < PERSON_BATCH) return sum;
          }
        };
        total.persons += await batched(async (tx) => {
          const gone = await tx.$queryRaw<{ distinct_id: string }[]>`
            DELETE FROM persons WHERE ctid IN (SELECT ctid FROM persons WHERE project_id = ${p.id}::uuid AND last_seen < ${cutoff} LIMIT ${PERSON_BATCH}::int)
            RETURNING distinct_id`;
          if (!gone.length) return 0;
          const ids = gone.map((g) => g.distinct_id);
          await tx.$executeRaw`DELETE FROM cohort_members m USING cohorts c WHERE m.cohort_id = c.id AND c.project_id = ${p.id}::uuid AND m.distinct_id = ANY(${ids}::text[])`;
          total.links += await tx.$executeRaw`DELETE FROM identity_links WHERE project_id = ${p.id}::uuid AND (distinct_id = ANY(${ids}::text[]) OR anonymous_id = ANY(${ids}::text[]))`;
          return ids.length;
        });
        total.links += await batched((tx) => tx.$executeRaw`
          DELETE FROM identity_links WHERE ctid IN (
            SELECT l.ctid FROM identity_links l WHERE l.project_id = ${p.id}::uuid AND l.linked_at < ${cutoff}
              AND NOT EXISTS (SELECT 1 FROM persons x WHERE x.project_id = l.project_id AND x.distinct_id = l.distinct_id) LIMIT ${PERSON_BATCH}::int)`);
        total.issues += await batched((tx) => tx.$executeRaw`
          DELETE FROM issues WHERE ctid IN (SELECT ctid FROM issues WHERE project_id = ${p.id}::uuid AND last_seen < ${cutoff} LIMIT ${PERSON_BATCH}::int)`);
        total.summaries += await batched((tx) => tx.$executeRaw`
          DELETE FROM replay_ai_summaries WHERE ctid IN (SELECT ctid FROM replay_ai_summaries WHERE project_id = ${p.id}::uuid AND created_at < ${replayCutoff} LIMIT ${PERSON_BATCH}::int)`);
      });
    }
    if (total.persons || total.links || total.issues || total.summaries) {
      this.log.log(`purged ${total.persons} person(s), ${total.links} identity link(s), ${total.issues} issue(s), ${total.summaries} replay summary(ies)`);
    }
    return total;
  }

  /**
   * Audit entries past the retention of their organization: `AUDIT_LOG_RETENTION_DAYS`, or the longer duration of the
   * `audit_log_advanced` module when the edition provides one (0 = forever). An organization whose duration cannot be
   * decided (the module check failed) is skipped and retried at the next run, never cut to the base duration.
   */
  async purgeAuditLog(now = new Date()): Promise<number> {
    let total = 0;
    for (const { id } of await this.prisma.organization.findMany({ select: { id: true } })) {
      try {
        const days = this.auditRetention ? await this.auditRetention.daysFor(id) : config.auditLog.retentionDays;
        if (days <= 0) continue;
        const cutoff = new Date(now.getTime() - days * DAY);
        total += await this.prisma.deleteBatched(id, 'audit_log', 'id', Prisma.sql`organization_id = ${id}::uuid AND ts < ${cutoff}`, 5_000);
      } catch (err) {
        this.log.error(`audit log purge of organization ${id} failed, retried at the next run: ${(err as Error).message}`);
      }
    }
    if (total) this.log.log(`purged ${total} audit log entr${total === 1 ? 'y' : 'ies'}`);
    return total;
  }

  /**
   * Operator (back office) audit entries older than OPERATOR_AUDIT_DAYS. The app role cannot DELETE that journal: a SECURITY DEFINER
   * function does it, and refuses a cutoff less than 365 days ago.
   */
  async purgeOperatorAudit(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - OPERATOR_AUDIT_DAYS * DAY);
    let total = 0;
    for (;;) {
      const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT purge_operator_audit_log(${cutoff}::timestamptz, 5000) AS n`;
      total += n;
      if (n < 5000) break;
    }
    if (total) this.log.log(`purged ${total} operator audit entr${total === 1 ? 'y' : 'ies'}`);
    return total;
  }

  /**
   * Invitations INVITATION_KEEP_DAYS after they expired, accepted or not: an e-mail address with no use left. An expired one stays
   * listed (and can be sent again) until then; sending it again moves its expiry, so it is kept.
   */
  async purgeInvitations(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - INVITATION_KEEP_DAYS * DAY);
    const { count } = await this.prisma.invitation.deleteMany({ where: { expiresAt: { lt: cutoff } } });
    if (count) this.log.log(`purged ${count} expired invitation${count === 1 ? '' : 's'}`);
    return count;
  }

  /** FR-ORG-12: organizations whose grace period has elapsed. Blobs first, rows after; a failure is retried at the next run. */
  async deleteDueOrganizations(now = new Date()): Promise<number> {
    let done = 0, after: string | undefined;
    for (;;) { // keyset pages: a failed organization stays due, so it is skipped by the cursor, not re-read in a loop
      const page = await this.prisma.organization.findMany({
        where: { deletionScheduledAt: { lte: now }, ...(after ? { id: { gt: after } } : {}) }, select: { id: true }, orderBy: { id: 'asc' }, take: PROJECT_PAGE });
      for (const { id } of page) {
        done++;
        try {
          await this.purge.deleteOrganization(id);
          this.log.log(`organization ${id} deleted after its grace period`);
        } catch (e) {
          this.log.error(`organization ${id} deletion failed, retried at the next run: ${(e as Error).message}`); // the others still go
        }
      }
      if (page.length < PROJECT_PAGE) return done;
      after = page[page.length - 1].id;
    }
  }
}