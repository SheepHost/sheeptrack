import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { runLocked } from '../retention/lock.js';

const KEY_RE = /^o\/([0-9a-f-]{36})\/p\/([0-9a-f-]{36})\/(s\/.+)$/;
const ANY_RE = /^o\/([0-9a-f-]{36})\/p\/([0-9a-f-]{36})\//;
const MIN_AGE_MS = 24 * 3_600_000; // a blob is written before its row, and a row is committed before the blob is listed

/**
 * Daily S3 <-> database reconciliation (blob lifecycle): blobs without a row are deleted, rows without a blob are removed.
 * Objects younger than 24 h are ignored (ingestion in flight). Nothing is deleted if the bucket listing fails midway.
 * shortcut: the key set of the whole bucket is held in memory (fine up to a few million chunks).
 */
@Injectable()
export class ReconcileService {
  private readonly log = new Logger('Reconcile');

  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service) {}

  @Cron('0 3 * * *')
  tick() {
    return runLocked(this.log, 'reconcile', async () => void (await this.run()));
  }

  async run(now = new Date()): Promise<{ orphanBlobs: number; orphanRows: number }> {
    const present = new Map<string, Set<string>>(); // "org|project" -> every replay key in the bucket
    const old = new Map<string, string[]>(); // same, keys older than MIN_AGE_MS
    const projectsSeen = new Set<string>();
    for await (const o of this.s3.list('o/')) {
      const any = ANY_RE.exec(o.key);
      if (!any) continue;
      projectsSeen.add(`${any[1]}|${any[2]}`);
      if (!KEY_RE.test(o.key)) continue; // sourcemaps & co: only the project's existence matters
      const k = `${any[1]}|${any[2]}`;
      (present.get(k) ?? present.set(k, new Set()).get(k)!).add(o.key);
      if (now.getTime() - o.lastModified.getTime() > MIN_AGE_MS) (old.get(k) ?? old.set(k, []).get(k)!).push(o.key);
    }

    const projects = await this.prisma.project.findMany({ select: { id: true, organizationId: true } });
    const known = new Set(projects.map((p) => `${p.organizationId}|${p.id}`));
    let orphanBlobs = 0;
    let orphanRows = 0;

    // 1. Blobs without a row. A project that no longer exists loses its whole prefix.
    for (const k of projectsSeen) {
      if (known.has(k)) continue;
      const [org, project] = k.split('|');
      orphanBlobs += await this.s3.deletePrefix(`o/${org}/p/${project}/`);
    }
    for (const p of projects) {
      const keys = old.get(`${p.organizationId}|${p.id}`) ?? [];
      for (let i = 0; i < keys.length; i += 1000) {
        const slice = keys.slice(i, i + 1000);
        const rows = await this.prisma.withOrg(p.organizationId, (tx) => tx.replayChunk.findMany({ where: { projectId: p.id, s3Key: { in: slice } }, select: { s3Key: true } }));
        const have = new Set(rows.map((r) => r.s3Key));
        const orphans = slice.filter((key) => !have.has(key));
        await this.s3.deleteKeys(orphans);
        orphanBlobs += orphans.length;
      }

      // 2. Rows without a blob.
      const keys2 = present.get(`${p.organizationId}|${p.id}`) ?? new Set<string>();
      const before = new Date(now.getTime() - MIN_AGE_MS);
      let cursor: { projectId_sessionId_seq: { projectId: string; sessionId: string; seq: number } } | undefined;
      for (;;) {
        const page = await this.prisma.withOrg(p.organizationId, (tx) => tx.replayChunk.findMany({
          where: { projectId: p.id, createdAt: { lt: before } }, orderBy: [{ sessionId: 'asc' }, { seq: 'asc' }], take: 1000,
          ...(cursor ? { cursor, skip: 1 } : {}), select: { sessionId: true, seq: true, s3Key: true },
        }));
        if (!page.length) break;
        cursor = { projectId_sessionId_seq: { projectId: p.id, sessionId: page.at(-1)!.sessionId, seq: page.at(-1)!.seq } };
        const gone = page.filter((r) => !keys2.has(r.s3Key));
        if (gone.length) {
          const sessionIds = [...new Set(gone.map((r) => r.sessionId))];
          await this.prisma.withOrg(p.organizationId, async (tx) => {
            await tx.replayChunk.deleteMany({ where: { projectId: p.id, OR: gone.map((r) => ({ sessionId: r.sessionId, seq: r.seq })) } });
            await tx.$executeRaw`UPDATE sessions SET has_replay = false WHERE project_id = ${p.id}::uuid AND id = ANY(${sessionIds}::text[])
              AND NOT EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = sessions.project_id AND c.session_id = sessions.id)`;
          });
          orphanRows += gone.length;
        }
      }
    }
    if (orphanBlobs || orphanRows) this.log.warn(`reconciliation: ${orphanBlobs} blob(s) without row removed, ${orphanRows} row(s) without blob removed`);
    return { orphanBlobs, orphanRows };
  }
}
