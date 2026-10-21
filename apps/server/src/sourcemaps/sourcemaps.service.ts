import { BadRequestException, Injectable } from '@nestjs/common';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { SourceMapConsumer, type RawSourceMap } from 'source-map';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service, objectKey } from '../core/s3.service.js';
import { Lru, frameUrls, mapStack, parseR8, pickMapFile, retrace, safeFileName, safeRelease, type PositionLookup, type R8Mapping } from './sourcemaps.lib.js';

type Consumer = SourceMapConsumer & PositionLookup & { destroy?: () => void };
export const R8_FILE = 'mapping.txt';

@Injectable()
export class SourcemapsService {
  // Parsed maps by S3 key (invalidated on re-upload). Promises are cached so concurrent stacks load a map once.
  private readonly maps = new Lru<string, Promise<Consumer | null>>(30, (p) => void p.then((c) => c?.destroy?.()));
  private readonly r8 = new Lru<string, Promise<R8Mapping | null>>(5);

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
    const s3Key = objectKey(orgId, projectId, `sourcemaps/${release}/${file}`);
    await this.s3.put(s3Key, body, file.endsWith('.map') ? 'application/json' : 'text/plain');
    this.maps.delete(s3Key);
    this.r8.delete(s3Key);
    return this.prisma.withOrg(orgId, (tx) => tx.sourcemap.upsert({
      where: { projectId_release_file: { projectId, release, file } },
      create: { projectId, organizationId: orgId, release, file, s3Key },
      update: { s3Key, createdAt: new Date() },
      select: { id: true, release: true, file: true, createdAt: true },
    }));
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

  private consumer(s3Key: string): Promise<Consumer | null> {
    let p = this.maps.get(s3Key);
    if (!p) {
      p = this.load(s3Key).then((b) => (b ? (new SourceMapConsumer(JSON.parse(b.toString('utf8')) as RawSourceMap) as unknown as Promise<Consumer>) : null)).catch(() => null);
      this.maps.set(s3Key, p);
    }
    return p;
  }

  private mapping(s3Key: string): Promise<R8Mapping | null> {
    let p = this.r8.get(s3Key);
    if (!p) {
      p = this.load(s3Key).then((b) => (b ? parseR8(b.toString('utf8')) : null));
      this.r8.set(s3Key, p);
    }
    return p;
  }

  /**
   * De-obfuscates a stack of `release` with what was uploaded for it: R8 mapping.txt for Android-looking stacks
   * (`at a.b.c(SourceFile:12)`), source maps for JS ones. Returns null when nothing could be resolved.
   */
  async deobfuscate(orgId: string, projectId: string, release: unknown, stack: unknown): Promise<string | null> {
    if (typeof release !== 'string' || typeof stack !== 'string' || !release || !stack) return null;
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.sourcemap.findMany({ where: { projectId, release }, select: { file: true, s3Key: true } }));
    if (!rows.length) return null;
    let out = stack;
    const r8 = rows.find((r) => r.file === R8_FILE);
    if (r8 && /^\s*at\s+[\w.$]+\.[\w$<>]+\([^)]*\)/m.test(stack)) {
      const m = await this.mapping(r8.s3Key);
      if (m) out = retrace(out, m);
    }
    const urls = frameUrls(stack);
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
    return out === stack ? null : out;
  }
}
