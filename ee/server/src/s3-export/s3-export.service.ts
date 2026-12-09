import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { BadRequestException, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { decrypt, encrypt } from '@sheeptrack/server/core/crypto.js';
import {
  ExternalS3, ExternalS3ConfigError, assertExternalEndpoint, classifyExternalS3Error, type ExternalS3Reason, type ExternalS3Target,
} from '@sheeptrack/server/core/external-s3.js';
import { withAdvisoryLock } from '@sheeptrack/server/core/lock.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { Principal } from '@sheeptrack/server/core/tenant-context.js';
import { Prisma } from '@sheeptrack/server/generated/prisma/client.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import type { PersonErasureHook } from '@sheeptrack/server/modules/person-erasure.js';
import {
  addDays, connectionTestKey, dayStart, erasureKey, eventLine, eventsKey, normalizePrefix, pendingDays, sameStore, sessionLine, sessionsKey, utcDay,
  type EventRow, type SessionRow,
} from './export-format.js';

/** Rows read per database page: one page in memory at a time, whatever the size of the day. */
const PAGE = 5000;
const ERASURE_NOTE_TIMEOUT_MS = 15_000;
const TICK_MS = 15 * 60_000;

export interface S3ExportInput {
  endpoint?: string; region?: string; bucket?: string; prefix?: string; accessKeyId?: string; secretAccessKey?: string;
  includeSessions?: boolean; enabled?: boolean; backfillDays?: number;
}
export type S3ExportFailure = ExternalS3Reason | 'module_required';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const bad = (message: string, reason: string, field?: string) => new BadRequestException({ statusCode: 400, message, reason, field });

/** Organization > Export: daily NDJSON.gz files of the organization's events (and optionally sessions) sent to the customer's own S3 bucket. */
@Injectable()
export class S3ExportService implements PersonErasureHook, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('S3Export');
  private readonly running = new Set<string>();
  private ticking = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  // A plain timer rather than @nestjs/schedule: ee/ declares no dependency on it, and the lock per organization already keeps replicas apart.
  onModuleInit() { this.timer = setInterval(() => void this.tick(), TICK_MS); this.timer.unref(); }
  onModuleDestroy() { clearInterval(this.timer); }

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  private readonly allowPrivate = () => config.s3Export.allowPrivateEndpoints;

  private load(orgId: string) { return this.prisma.withOrg(orgId, (tx) => tx.s3ExportConfig.findUnique({ where: { organizationId: orgId } })); }

  async view(orgId: string) {
    const [c, org] = await Promise.all([this.load(orgId), this.prisma.organization.findUnique({ where: { id: orgId }, select: { s3ExportEnabled: true } })]);
    if (!c) return { configured: false as const };
    return {
      configured: true as const, enabled: org?.s3ExportEnabled ?? false, endpoint: c.endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix,
      accessKeyHint: c.accessKeyHint, includeSessions: c.includeSessions, startDate: utcDay(c.startDate), cursorDate: c.cursorDate ? utcDay(c.cursorDate) : null,
      lastRunAt: c.lastRunAt, lastSuccessAt: c.lastSuccessAt, lastError: c.lastError, running: this.running.has(orgId),
    };
  }

  private credentials(enc: string): Pick<ExternalS3Target, 'accessKeyId' | 'secretAccessKey'> {
    return JSON.parse(decrypt(enc)) as { accessKeyId: string; secretAccessKey: string };
  }

  /** Validated target for a request: the body's fields over the stored ones, the stored secret when none is sent and the store is unchanged. */
  private async resolve(orgId: string, dto: S3ExportInput) {
    const existing = await this.load(orgId);
    const region = dto.region?.trim(), bucket = dto.bucket?.trim();
    if (!region || !bucket) throw bad('Region and bucket are required', 'invalid', !region ? 'region' : 'bucket');
    let prefix: string;
    try { prefix = normalizePrefix(dto.prefix); } catch (e) { throw bad((e as Error).message, 'invalid', 'prefix'); }
    const hasId = !!dto.accessKeyId?.trim(), hasSecret = !!dto.secretAccessKey?.trim();
    if (hasId !== hasSecret) throw bad('Send the access key and its secret together', 'invalid', hasId ? 'secretAccessKey' : 'accessKeyId');
    let endpoint: string | null;
    try { endpoint = await assertExternalEndpoint({ endpoint: dto.endpoint, region, bucket }, this.allowPrivate()); }
    catch (e) {
      if (e instanceof ExternalS3ConfigError) throw bad(e.message, 'invalid', e.field);
      throw e;
    }
    let creds: Pick<ExternalS3Target, 'accessKeyId' | 'secretAccessKey'>;
    if (hasId) creds = { accessKeyId: dto.accessKeyId!.trim(), secretAccessKey: dto.secretAccessKey!.trim() };
    else if (!existing) throw bad('Access key and secret are required', 'invalid', 'accessKeyId');
    // The stored keys only follow the destination they were saved for: a new endpoint, region or bucket needs the keys sent again.
    else if (!sameStore(existing, { endpoint, region, bucket })) throw bad('Enter the access key and its secret again when the endpoint, region or bucket changes', 'credentials_required', 'accessKeyId');
    else creds = this.credentials(existing.credentialsEnc);
    return { existing, target: { endpoint, region, bucket, ...creds } satisfies ExternalS3Target, prefix, newCredentials: hasId };
  }

  async save(orgId: string, principal: Principal | undefined, dto: S3ExportInput) {
    const { existing, target, prefix, newCredentials } = await this.resolve(orgId, dto);
    const destinationChanged = !existing || existing.endpoint !== target.endpoint || existing.region !== target.region || existing.bucket !== target.bucket || existing.prefix !== prefix;
    // A field left out keeps what is stored (a client that only changes the folder must not pause the export or drop the session files).
    const currentFlag = existing ? (await this.prisma.organization.findUnique({ where: { id: orgId }, select: { s3ExportEnabled: true } }))?.s3ExportEnabled : undefined;
    const enabled = dto.enabled ?? currentFlag ?? true;
    const includeSessions = dto.includeSessions ?? existing?.includeSessions ?? false;
    const backfill = dto.backfillDays ?? 0;
    const data = {
      endpoint: target.endpoint, region: target.region, bucket: target.bucket, prefix, includeSessions,
      ...(newCredentials || !existing ? { credentialsEnc: encrypt(JSON.stringify({ accessKeyId: target.accessKeyId, secretAccessKey: target.secretAccessKey })), accessKeyHint: target.accessKeyId.slice(-4) } : {}),
      // A new destination has no history: it starts over from the chosen day instead of silently skipping what the old one received.
      ...(destinationChanged ? { startDate: new Date(`${addDays(utcDay(new Date()), -backfill)}T00:00:00Z`), cursorDate: null, lastError: null, lastRunAt: null, lastSuccessAt: null } : {}),
    };
    await this.prisma.withOrg(orgId, async (tx) => {
      if (existing) await tx.s3ExportConfig.update({ where: { organizationId: orgId }, data, select: { organizationId: true } });
      else await tx.s3ExportConfig.create({ data: { organizationId: orgId, ...data, credentialsEnc: data.credentialsEnc!, accessKeyHint: data.accessKeyHint!, startDate: data.startDate! }, select: { organizationId: true } });
      await tx.organization.update({ where: { id: orgId }, data: { s3ExportEnabled: enabled }, select: { id: true } });
      await this.audit.log(orgId, principal, 's3_export.configure', orgId, {
        bucket: target.bucket, region: target.region, host: target.endpoint ? new URL(target.endpoint).host : 'amazon', prefix, includeSessions, enabled, destinationChanged,
      }, tx);
    });
    return this.view(orgId);
  }

  async remove(orgId: string, principal: Principal | undefined) {
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.s3ExportConfig.deleteMany({ where: { organizationId: orgId } });
      await tx.organization.update({ where: { id: orgId }, data: { s3ExportEnabled: false }, select: { id: true } });
      await this.audit.log(orgId, principal, 's3_export.remove', orgId, {}, tx);
    });
    return this.view(orgId);
  }

  /** Writes and deletes a small object in the bucket: proves the endpoint is allowed, the credentials work and they may write. Never relays the raw error. */
  async test(orgId: string, dto: S3ExportInput): Promise<{ ok: true } | { ok: false; reason: ExternalS3Reason | 'invalid' | 'credentials_required'; field?: string }> {
    let resolved;
    try { resolved = await this.resolve(orgId, dto); }
    catch (e) {
      if (e instanceof BadRequestException) {
        const body = e.getResponse() as { field?: string; reason?: string };
        if (body.reason === 'credentials_required') return { ok: false, reason: 'credentials_required', field: body.field };
        return { ok: false, reason: body.field === 'endpoint' ? 'endpoint_rejected' : 'invalid', field: body.field };
      }
      throw e;
    }
    const s3 = new ExternalS3(resolved.target, { allowPrivate: this.allowPrivate(), quick: true });
    try {
      const key = connectionTestKey(resolved.prefix);
      await s3.put(key, 'ok', 'text/plain');
      await s3.remove(key).catch(() => undefined); // a write-only key may not delete: the test still proved what the export needs
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: classifyExternalS3Error(e) };
    } finally { s3.destroy(); }
  }

  /** Starts a run now without waiting for it; the dashboard polls the view. */
  runNow(orgId: string): { started: boolean } {
    if (this.running.has(orgId)) return { started: false };
    void this.exportOrg(orgId).catch((e: Error) => this.log.error(`run for ${orgId} failed: ${e.message}`));
    return { started: true };
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const orgs = await this.prisma.organization.findMany({ where: { s3ExportEnabled: true, status: 'active', deletionRequestedAt: null }, select: { id: true } });
      for (const { id } of orgs) {
        try { await this.exportOrg(id); } catch (e) { this.log.error(`export of ${id} failed: ${(e as Error).message}`); }
      }
    } finally { this.ticking = false; }
  }

  private async record(orgId: string, data: { lastError?: string | null; cursorDate?: Date; lastSuccessAt?: Date; lastRunAt?: Date }) {
    await this.prisma.withOrg(orgId, (tx) => tx.s3ExportConfig.updateMany({ where: { organizationId: orgId }, data }));
  }

  /**
   * Writes the days that ended and are not exported yet, oldest first, one file per day. The cursor moves after each file is complete,
   * so a failure leaves it on the last good day and the next run resumes there; a day rewritten after a crash gets the same key (idempotent).
   * Under an advisory lock per organization: two replicas, or a run started by hand during the schedule, never write the same day twice at once.
   */
  async exportOrg(orgId: string, now = new Date()): Promise<'done' | 'busy' | 'nothing'> {
    if (this.running.has(orgId)) return 'busy';
    this.running.add(orgId);
    try {
      let outcome: 'done' | 'nothing' = 'nothing';
      const got = await withAdvisoryLock(`s3-export.${orgId}`, async () => { outcome = await this.runLocked(orgId, now); });
      return got ? outcome : 'busy';
    } finally { this.running.delete(orgId); }
  }

  private async runLocked(orgId: string, now: Date): Promise<'done' | 'nothing'> {
    const c = await this.load(orgId);
    if (!c) return 'nothing';
    const days = pendingDays(utcDay(c.startDate), c.cursorDate ? utcDay(c.cursorDate) : null, now);
    if (!days.length) return 'nothing';
    if (!(await this.gate.has(orgId, 's3_export'))) {
      await this.record(orgId, { lastError: 'module_required' satisfies S3ExportFailure });
      return 'nothing';
    }
    await this.record(orgId, { lastRunAt: new Date() });
    let s3: ExternalS3 | undefined;
    try {
      s3 = new ExternalS3({ endpoint: c.endpoint, region: c.region, bucket: c.bucket, ...this.credentials(c.credentialsEnc) }, { allowPrivate: this.allowPrivate() });
      // The stored endpoint is checked again: a configuration saved before a rule changed must not keep reaching an address now refused.
      await assertExternalEndpoint({ endpoint: c.endpoint, region: c.region, bucket: c.bucket }, this.allowPrivate());
      for (const day of days) {
        await this.exportDay(orgId, s3, c.prefix, day, c.includeSessions);
        await this.record(orgId, { cursorDate: new Date(`${day}T00:00:00Z`), lastSuccessAt: new Date(), lastError: null });
      }
      return 'done';
    } catch (e) {
      const reason: S3ExportFailure = classifyExternalS3Error(e);
      this.log.warn(`export for ${orgId} stopped (${reason}): ${(e as Error).message}`);
      await this.record(orgId, { lastError: reason }).catch(() => undefined);
      return 'done';
    } finally { s3?.destroy(); }
  }

  private async exportDay(orgId: string, s3: ExternalS3, prefix: string, day: string, includeSessions: boolean) {
    const projects = (await this.prisma.project.findMany({ where: { organizationId: orgId }, select: { id: true }, orderBy: { id: 'asc' } })).map((p) => p.id);
    await s3.putStream(eventsKey(prefix, day), gzipped(this.eventLines(orgId, projects, day)), 'application/gzip');
    if (includeSessions) await s3.putStream(sessionsKey(prefix, day), gzipped(this.sessionLines(orgId, projects, day)), 'application/gzip');
  }

  /** Events received during the UTC day, project by project, keyset-paged on (received_at, ts, id) so no page depends on an offset. */
  private async *eventLines(orgId: string, projects: string[], day: string): AsyncGenerator<string> {
    const from = dayStart(day), to = dayStart(addDays(day, 1));
    for (const projectId of projects) {
      let after: { r: string; t: string; id: string } | null = null;
      for (;;) {
        const next = after ? Prisma.sql`AND (received_at, ts, id) > (${after.r}::timestamptz, ${after.t}::timestamptz, ${after.id}::uuid)` : Prisma.empty;
        const rows: (EventRow & { received_iso: string })[] = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<EventRow[]>`
          SELECT project_id::text, id::text, name, distinct_id, session_id, environment, props,
                 to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts_iso,
                 to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_iso
          FROM events
          WHERE project_id = ${projectId}::uuid AND received_at >= ${from}::timestamptz AND received_at < ${to}::timestamptz
            ${next}
          ORDER BY received_at, ts, id LIMIT ${PAGE}::int`, { statementTimeoutMs: 60_000, timeout: 90_000 });
        for (const r of rows) yield eventLine(r);
        if (rows.length < PAGE) break;
        const last = rows[rows.length - 1];
        after = { r: last.received_iso, t: last.ts_iso, id: last.id };
      }
    }
  }

  /** Sessions that started during the UTC day, as they were when the day was closed (they may have ended later). */
  private async *sessionLines(orgId: string, projects: string[], day: string): AsyncGenerator<string> {
    const from = dayStart(day), to = dayStart(addDays(day, 1));
    for (const projectId of projects) {
      let after: { s: string; id: string } | null = null;
      for (;;) {
        const next = after ? Prisma.sql`AND (started_at, id) > (${after.s}::timestamptz, ${after.id}::text)` : Prisma.empty;
        const rows: SessionRow[] = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<SessionRow[]>`
          SELECT project_id::text, id, distinct_id, environment, duration_ms, entry_url, platform, os, app_version, country, error_count, has_replay,
                 bytes::text AS bytes, rage_clicks, dead_clicks, error_clicks, frustration_score,
                 to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_iso,
                 to_char(ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ended_iso
          FROM sessions
          WHERE project_id = ${projectId}::uuid AND started_at >= ${from}::timestamptz AND started_at < ${to}::timestamptz
            ${next}
          ORDER BY started_at, id LIMIT ${PAGE}::int`, { statementTimeoutMs: 60_000, timeout: 90_000 });
        for (const r of rows) yield sessionLine(r);
        if (rows.length < PAGE) break;
        const last = rows[rows.length - 1];
        after = { s: last.started_iso, id: last.id };
      }
    }
  }

  /**
   * A person was erased from SheepTrack. Files already written to the customer's bucket are theirs and cannot be edited from here, so a note listing the
   * SHA-256 of the erased identifiers is left next to them, to let the customer erase their copies. Days not exported yet never contain the person
   * (the export reads the database). Best effort and bounded in time: a failure is logged and never blocks the erasure.
   */
  async onErased(orgId: string, projectId: string, distinctIds: string[]): Promise<void> {
    try {
      const c = await this.load(orgId);
      if (!c || (!c.cursorDate && !c.lastRunAt) || !(await this.gate.has(orgId, 's3_export'))) return; // nothing was ever written there
      const now = new Date();
      const s3 = new ExternalS3({ endpoint: c.endpoint, region: c.region, bucket: c.bucket, ...this.credentials(c.credentialsEnc) }, { allowPrivate: this.allowPrivate(), quick: true });
      try {
        await assertExternalEndpoint({ endpoint: c.endpoint, region: c.region, bucket: c.bucket }, this.allowPrivate());
        const note = JSON.stringify({
          erased_at: now.toISOString(), project_id: projectId, distinct_id_sha256: distinctIds.map(sha256),
          note: 'These people were erased from SheepTrack. Delete their rows (distinct_id whose SHA-256 is listed) from the exported files you keep.',
        });
        await Promise.race([
          s3.put(erasureKey(c.prefix, now, randomUUID()), note, 'application/json'),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ERASURE_NOTE_TIMEOUT_MS).unref()),
        ]);
      } finally { s3.destroy(); }
    } catch (e) {
      this.log.warn(`erasure note for ${orgId} not written: ${(e as Error).message}`);
    }
  }

}

/** NDJSON lines to a gzip stream; a failure of the source reaches the reader of the stream (and aborts the upload). */
function gzipped(lines: AsyncIterable<string>): Readable {
  const src = Readable.from(lines, { objectMode: false });
  const gz = createGzip();
  src.on('error', (e) => gz.destroy(e));
  return src.pipe(gz);
}
