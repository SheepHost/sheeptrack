import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../core/prisma.service.js';
import { ORG_ROOT, S3Service, objectKey, orgPrefix, projectsPrefix } from '../core/s3.service.js';
import { runLocked } from '../core/lock.js';

const UUID = '[0-9a-f-]{36}';
const ORG_PREFIX_RE = new RegExp(`^${orgPrefix(`(${UUID})`)}$`);
const PROJECT_PREFIX_RE = new RegExp(`^${objectKey(`(${UUID})`, `(${UUID})`)}$`);
const MIN_AGE_MS = 24 * 3_600_000; // a blob is written before its row, and a row is committed before the blob is listed
export const RECONCILE_BATCH = 1000; // keys / rows held in memory at a time (S3 list page and DeleteObjects limit)

type Row = { session_id: string; seq: number; s3_key: string; created_at: Date };
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b)); // S3 lists in UTF-8 byte order, and so does COLLATE "C"

/**
 * Daily S3 <-> database reconciliation (blob lifecycle): blobs without a row are deleted, rows without a blob are removed.
 * Objects younger than 24 h are ignored (ingestion in flight).
 * Memory is bounded (a few RECONCILE_BATCH-sized pages) whatever the bucket size: per project, the bucket listing and replay_chunks (index
 * (project_id, s3_key COLLATE "C")) are walked in the same key order and merged. Each deletion is decided from both sides at that key,
 * so a failure midway (S3 listing, database) just stops the run; what was already removed was orphaned, the rest is for the next run.
 */
@Injectable()
export class ReconcileService {
  private readonly log = new Logger('Reconcile');
  /** Page size on both sides; only tests change it, to cross page boundaries with a few rows. */
  batch = RECONCILE_BATCH;

  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service) {}

  @Cron('0 3 * * *')
  tick() {
    return runLocked(this.log, 'reconcile', async () => { await this.run(); });
  }

  async run(now = new Date()): Promise<{ orphanBlobs: number; orphanRows: number }> {
    let orphanBlobs = await this.deleteUnknownProjects();
    let orphanRows = 0;
    for await (const p of this.projects()) {
      const r = await this.reconcileProject(p, now);
      orphanBlobs += r.orphanBlobs;
      orphanRows += r.orphanRows;
    }
    if (orphanBlobs || orphanRows) this.log.warn(`reconciliation: ${orphanBlobs} blob(s) without row removed, ${orphanRows} row(s) without blob removed`);
    return { orphanBlobs, orphanRows };
  }

  private async *projects(): AsyncGenerator<{ id: string; organizationId: string }> {
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const page = await this.prisma.project.findMany({ where: { id: { gt: after } }, orderBy: { id: 'asc' }, take: 500, select: { id: true, organizationId: true } });
      yield* page;
      if (page.length < 500) return;
      after = page.at(-1)!.id;
    }
  }

  /** A project that no longer exists loses its whole prefix, whatever the age of its objects. Only the prefixes are listed (orgs, then projects). */
  private async deleteUnknownProjects(): Promise<number> {
    let deleted = 0;
    let batch: { org: string; project: string }[] = [];
    const flush = async () => {
      const rows = await this.prisma.project.findMany({ where: { id: { in: batch.map((b) => b.project) } }, select: { id: true, organizationId: true } });
      const known = new Set(rows.map((r) => `${r.organizationId}|${r.id}`));
      for (const b of batch) if (!known.has(`${b.org}|${b.project}`)) deleted += await this.s3.deletePrefix(objectKey(b.org, b.project));
      batch = [];
    };
    for await (const orgPrefix of this.s3.listPrefixes(ORG_ROOT)) {
      const org = ORG_PREFIX_RE.exec(orgPrefix)?.[1];
      if (!org) continue;
      for await (const projectPrefix of this.s3.listPrefixes(projectsPrefix(org))) {
        const m = PROJECT_PREFIX_RE.exec(projectPrefix);
        if (!m) continue;
        batch.push({ org: m[1], project: m[2] });
        if (batch.length >= this.batch) await flush();
      }
    }
    if (batch.length) await flush();
    return deleted;
  }

  /** replay_chunks of a project in S3 key (byte) order, one page at a time. */
  private async *chunkRows(orgId: string, projectId: string): AsyncGenerator<Row> {
    let after = '';
    for (;;) {
      const page = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<Row[]>`
        SELECT session_id, seq, s3_key, created_at FROM replay_chunks
        WHERE project_id = ${projectId}::uuid AND s3_key COLLATE "C" > ${after} ORDER BY s3_key COLLATE "C" LIMIT ${this.batch}`);
      yield* page;
      if (page.length < this.batch) return;
      after = page.at(-1)!.s3_key;
    }
  }

  /**
 * Merge of the project's replay blobs (`s/` prefix; sourcemaps & co are not replay) with its rows: a key on one side only is an orphan.
 * Not covered: `sourcemaps/` (an object of an upload whose cleanup failed stays there; SourcemapsService deletes what it can at once and
 * logs the rest). Walking it would be the same merge against `sourcemaps.s3_key`, but the fake bucket of `streaming.test.ts` asserts that
 * `s/` is the only prefix listed, so it needs that test (and the compliance e2e counts) extended in the same change.
 */
  private async reconcileProject(p: { id: string; organizationId: string }, now: Date) {
    const before = now.getTime() - MIN_AGE_MS;
    const bi = this.s3.list(objectKey(p.organizationId, p.id, 's/'));
    const ri = this.chunkRows(p.organizationId, p.id);
    let orphanBlobs = 0;
    let orphanRows = 0;
    let blobKeys: string[] = [];
    let goneRows: Row[] = [];
    const flushBlobs = async () => {
      await this.s3.deleteKeys(blobKeys);
      orphanBlobs += blobKeys.length;
      blobKeys = [];
    };
    const flushRows = async () => {
      if (!goneRows.length) return;
      const gone = goneRows;
      goneRows = [];
      const sessionIds = [...new Set(gone.map((r) => r.session_id))];
      await this.prisma.withOrg(p.organizationId, async (tx) => {
        await tx.replayChunk.deleteMany({ where: { projectId: p.id, OR: gone.map((r) => ({ sessionId: r.session_id, seq: r.seq })) } });
        // The blobs of these sessions were lost from the bucket: the session page says so (partial when some chunks are left,
        // otherwise no replay). Not replay_purged_at: that one means the retention removed the replay on purpose.
        await tx.$executeRaw`UPDATE sessions SET replay_refused = 'storage_missing' WHERE project_id = ${p.id}::uuid AND id = ANY(${sessionIds}::text[])`;
        await tx.$executeRaw`UPDATE sessions SET has_replay = false WHERE project_id = ${p.id}::uuid AND id = ANY(${sessionIds}::text[])
          AND NOT EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = sessions.project_id AND c.session_id = sessions.id)`;
      });
      orphanRows += gone.length;
    };

    let b = await bi.next();
    let r = await ri.next();
    while (!b.done || !r.done) {
      const order = b.done ? 1 : r.done ? -1 : byteOrder(b.value.key, r.value.s3_key);
      if (order === 0) { // both sides know the key
        b = await bi.next();
        r = await ri.next();
      } else if (order < 0) { // blob without row
        if (b.value!.lastModified.getTime() < before) {
          blobKeys.push(b.value!.key);
          if (blobKeys.length >= this.batch) await flushBlobs();
        }
        b = await bi.next();
      } else { // row without blob
        if (r.value!.created_at.getTime() < before) {
          goneRows.push(r.value!);
          if (goneRows.length >= this.batch) await flushRows();
        }
        r = await ri.next();
      }
    }
    await flushBlobs();
    await flushRows();
    return { orphanBlobs, orphanRows };
  }
}
