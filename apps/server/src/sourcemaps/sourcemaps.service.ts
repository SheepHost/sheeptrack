import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { SourceMapConsumer, type RawSourceMap } from 'source-map';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service, objectKey } from '../core/s3.service.js';
import { Lru, clampStack, frameUrls, mapStack, parseR8, pickMapFile, retrace, safeFileName, safeRelease, type PositionLookup, type R8Mapping } from './sourcemaps.lib.js';

type Consumer = SourceMapConsumer & PositionLookup & { destroy?: () => void };
export const R8_FILE = 'mapping.txt';
/** Concurrent uploads of the same file race on the unique row: the loser retries as an update (twice is already a stretch). */
const UPSERT_ATTEMPTS = 3;
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === 'P2002';
/**
 * How long an object that could not be loaded (gone from the bucket, S3 timeout, unreadable map) is not asked for again. Without it a row
 * whose object disappeared costs one GetObject per stack, for ever; kept short so that a transient failure heals by itself.
 */
export const NEGATIVE_TTL_MS = 30_000;
/** What a stack lookup needs of an uploaded file. */
export type SourcemapFile = { file: string; s3Key: string };

@Injectable()
export class SourcemapsService {
  // Parsed maps by S3 key (invalidated on re-upload). Promises are cached so concurrent stacks load a map once.
  private readonly maps = new Lru<string, Promise<Consumer | null>>(30, (p) => void p.then((c) => c?.destroy?.()));
  private readonly r8 = new Lru<string, Promise<R8Mapping | null>>(5);
  /** S3 key -> instant until which a failed load is not retried (see NEGATIVE_TTL_MS). Keys are never reused (one per upload), so a new upload is never masked by it. */
  private readonly missed = new Lru<string, number>(500);
  /** Clock of the negative cache; only tests replace it. */
  clock: () => number = () => Date.now();

  private readonly log = new Logger(SourcemapsService.name);

  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service) {}

  async upload(orgId: string, projectId: string, release: string, file: string, body: Buffer) {
    if (!safeRelease(release)) throw new BadRequestException('release must be 1..100 characters of A-Z a-z 0-9 _ . + @ -');
    if (!safeFileName(file)) throw new BadRequestException('Invalid file name');
    if (file === R8_FILE) {
      if (!body.length) throw new BadRequestException('Empty mapping file');
    } else if (file.endsWith('.map')) {
      try {
        const m = JSON.parse(body.toString('utf8'));
        if (m?.version !== 3 || typeof m.mappings !== 'string') throw new Error();
      } catch {
        throw new BadRequestException('Not a version 3 source map');
      }
    } else {
      throw new BadRequestException('Only *.map source maps and mapping.txt (R8) are accepted');
    }
    // One key per upload: two uploads never share an object, so one deleting "its predecessor" can never remove what another just wrote
    // (with a content-addressed key, B replacing X by Y deleted KX while a concurrent upload of X had just put it and then pointed the row at it).
    // It also means a replica that still caches the previous map under the old key never serves it for the new row.
    // Orphans (an upload that fails after the put, an S3 delete that fails) are cleaned below when possible; what escapes stays in `sourcemaps/`,
    // a prefix that the daily reconciliation (gdpr/reconcile.service.ts, `s/` only) does not walk: wasted space, never a wrong answer.
    const s3Key = objectKey(orgId, projectId, `sourcemaps/${release}/${randomUUID()}/${file}`);
    await this.s3.put(s3Key, body, file.endsWith('.map') ? 'application/json' : 'text/plain');
    const where = { projectId_release_file: { projectId, release, file } };
    let saved: { prev: string | undefined; row: { id: string; release: string; file: string; createdAt: Date } } | undefined;
    for (let attempt = 1; !saved; attempt++) {
      try {
        // A failed statement aborts the transaction: each attempt is a fresh one.
        saved = await this.prisma.withOrg(orgId, async (tx) => {
          // Serializes the uploads of one file, the first ones included (FOR UPDATE below locks nothing when there is no row yet, so two first
          // uploads would both see "no previous object" and one of the two objects would stay orphaned). Released at commit or rollback.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.sourcemap:${projectId}:${release}:${file}`}))`;
          const [old] = await tx.$queryRaw<{ s3_key: string }[]>`SELECT s3_key FROM sourcemaps WHERE project_id = ${projectId}::uuid AND release = ${release} AND file = ${file} FOR UPDATE`;
          const prev = old?.s3_key;
          const row = await tx.sourcemap.upsert({
            where,
            create: { projectId, organizationId: orgId, release, file, s3Key },
            update: { s3Key, createdAt: new Date() },
            select: { id: true, release: true, file: true, createdAt: true },
          });
          return { prev, row };
        });
      } catch (e) {
        if (!isUniqueViolation(e) || attempt >= UPSERT_ATTEMPTS) {
          await this.discard(orgId, projectId, release, file, s3Key);
          throw e;
        }
      }
    }
    // The replaced version goes (never the key just written: it is unique to this upload, but the check costs nothing).
    if (saved.prev && saved.prev !== s3Key) await this.drop(saved.prev);
    return saved.row;
  }

  /**
   * The upload failed after its object was written: remove it, unless the row points at it after all (a commit whose acknowledgement was lost
   * is an error for us but a success for the database). When that cannot be told, the object stays: an orphan costs space, a row pointing at
   * nothing costs the source maps. Never throws (the caller rethrows the original error).
   */
  private async discard(orgId: string, projectId: string, release: string, file: string, s3Key: string) {
    try {
      const cur = await this.prisma.withOrg(orgId, (tx) => tx.sourcemap.findFirst({ where: { projectId, release, file }, select: { s3Key: true } }));
      if (cur?.s3Key === s3Key) return;
    } catch (e) {
      this.log.warn(`Source map object ${s3Key} kept after a failed upload (could not check the row): ${(e as Error).message}`);
      return;
    }
    await this.drop(s3Key);
  }

  /** Best effort: an object that cannot be deleted now is only wasted space, never a failed upload. */
  private async drop(s3Key: string) {
    this.maps.delete(s3Key);
    this.r8.delete(s3Key);
    this.missed.delete(s3Key);
    try {
      await this.s3.deleteKeys([s3Key]);
    } catch (e) {
      this.log.warn(`Unreferenced source map object ${s3Key} left in the bucket: ${(e as Error).message}`);
    }
  }

  /** [{ release, files, uploadedAt }], newest release first. */
  async releases(projectId: string) {
    const rows = await this.prisma.tenant((tx) => tx.sourcemap.findMany({ where: { projectId }, select: { release: true, file: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 5000 }));
    const by = new Map<string, { release: string; files: string[]; uploadedAt: Date }>();
    for (const r of rows) {
      const e = by.get(r.release) ?? { release: r.release, files: [], uploadedAt: r.createdAt };
      e.files.push(r.file);
      by.set(r.release, e);
    }
    return [...by.values()];
  }

  private async load(s3Key: string): Promise<Buffer | null> {
    try {
      const r = await this.s3.client.send(new GetObjectCommand({ Bucket: this.s3.bucket, Key: s3Key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch {
      return null;
    }
  }

  private recentlyMissed(s3Key: string): boolean {
    const until = this.missed.get(s3Key);
    if (until === undefined) return false;
    if (until > this.clock()) return true;
    this.missed.delete(s3Key);
    return false;
  }

  /** A failed load leaves the cache (so a later stack asks again) but is remembered for NEGATIVE_TTL_MS, so that "later" is not "every stack". */
  private forgetFailure<T>(cache: Lru<string, Promise<T | null>>, s3Key: string, p: Promise<T | null>) {
    const forget = () => {
      if (cache.get(s3Key) !== p) return;
      cache.delete(s3Key);
      this.missed.set(s3Key, this.clock() + NEGATIVE_TTL_MS);
    };
    void p.then((v) => { if (!v) forget(); }, forget);
  }

  private consumer(s3Key: string): Promise<Consumer | null> {
    let p = this.maps.get(s3Key);
    if (!p) {
      if (this.recentlyMissed(s3Key)) return Promise.resolve(null);
      p = this.load(s3Key).then((b) => (b ? (new SourceMapConsumer(JSON.parse(b.toString('utf8')) as RawSourceMap) as unknown as Promise<Consumer>) : null)).catch(() => null);
      this.maps.set(s3Key, p);
      this.forgetFailure(this.maps, s3Key, p);
    }
    return p;
  }

  private mapping(s3Key: string): Promise<R8Mapping | null> {
    let p = this.r8.get(s3Key);
    if (!p) {
      if (this.recentlyMissed(s3Key)) return Promise.resolve(null);
      p = this.load(s3Key).then((b) => (b ? parseR8(b.toString('utf8')) : null)).catch(() => null); // like consumer(): a mapping that cannot be read is no mapping, never a failed issue page
      this.r8.set(s3Key, p);
      this.forgetFailure(this.r8, s3Key, p);
    }
    return p;
  }

  /** Files uploaded for a release. `memo` (one per request, keyed by release) lets the stacks of one response share a single query. */
  private files(orgId: string, projectId: string, release: string, memo?: Map<string, Promise<SourcemapFile[]>>): Promise<SourcemapFile[]> {
    let p = memo?.get(release);
    if (!p) {
      p = this.prisma.withOrg(orgId, (tx) => tx.sourcemap.findMany({ where: { projectId, release }, select: { file: true, s3Key: true } }));
      memo?.set(release, p);
    }
    return p;
  }

  /**
   * De-obfuscates a stack of `release` with what was uploaded for it: R8 mapping.txt for Android-looking stacks
   * (`at a.b.c(SourceFile:12)`), source maps for JS ones. Returns null when nothing could be resolved.
   * `filesByRelease`: optional memo shared by the calls of one request (one query per release instead of one per stack).
   */
  async deobfuscate(orgId: string, projectId: string, release: unknown, stack: unknown, filesByRelease?: Map<string, Promise<SourcemapFile[]>>): Promise<string | null> {
    if (typeof release !== 'string' || typeof stack !== 'string' || !release || !stack) return null;
    const rows = await this.files(orgId, projectId, release, filesByRelease);
    if (!rows.length) return null;
    // Bounded copy (size and line count): what is scanned, rewritten and compared below. The caller's stack may be arbitrarily long.
    const input = clampStack(stack);
    let out = input;
    const r8 = rows.find((r) => r.file === R8_FILE);
    if (r8 && /^\s*at\s+[\w.$]+\.[\w$<>]+\([^)]*\)/m.test(input)) {
      const m = await this.mapping(r8.s3Key);
      if (m) out = retrace(out, m);
    }
    const urls = frameUrls(input);
    if (urls.length) {
      const loaded = new Map<string, Consumer>();
      for (const url of urls) {
        const f = pickMapFile(url, rows.map((r) => r.file));
        const row = f && rows.find((r) => r.file === f);
        const c = row && (await this.consumer(row.s3Key));
        if (c) loaded.set(url, c);
      }
      if (loaded.size) out = mapStack(out, (u) => loaded.get(u));
    }
    return out === input ? null : out;
  }
}
