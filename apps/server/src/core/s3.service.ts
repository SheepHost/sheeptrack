import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectsCommand, GetObjectCommand, HeadBucketCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client, UploadPartCommand, type CompletedPart,
} from '@aws-sdk/client-s3';
import { config, type S3Settings } from '../config.js';

/** Bucket layout (FR-ORG-04), spelled only here: `o/{org}/p/{project}/{path}`, organization exports under `exports/{org}/`. */
export const ORG_ROOT = 'o/';
export const orgPrefix = (orgId: string) => `${ORG_ROOT}${orgId}/`;
export const projectsPrefix = (orgId: string) => `${orgPrefix(orgId)}p/`;
export const objectKey = (orgId: string, projectId: string, path = '') => `${projectsPrefix(orgId)}${projectId}/${path}`;
export const exportKey = (orgId: string, file = '') => `exports/${orgId}/${file}`;

const PART_SIZE = 8 * 1024 * 1024;

/**
 * Streaming write: memory is bounded by one part (`partSize` + one chunk) whatever the body size. A body that fits in one part is a plain PUT,
 * otherwise a multipart upload (aborted on failure). Returns the bytes written.
 * shortcut: S3 allows 10 000 parts, so 8 MiB parts cap an object at ~80 GB; raise `partSize` beyond that.
 */
export async function multipartPut(client: S3Client, Bucket: string, key: string, body: AsyncIterable<Buffer | string>, contentType: string, partSize = PART_SIZE): Promise<number> {
  let chunks: Buffer[] = [];
  let held = 0;
  let total = 0;
  let uploadId: string | undefined;
  const parts: CompletedPart[] = [];
  const flush = async () => {
    uploadId ??= (await client.send(new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }))).UploadId!;
    const part = Buffer.concat(chunks, held);
    chunks = [];
    held = 0;
    const PartNumber = parts.length + 1;
    parts.push({ PartNumber, ETag: (await client.send(new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber, Body: part }))).ETag });
  };
  try {
    for await (const c of body) {
      const b = Buffer.from(c);
      chunks.push(b);
      held += b.length;
      total += b.length;
      if (held >= partSize) await flush();
    }
    if (!uploadId) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: Buffer.concat(chunks, held), ContentType: contentType }));
      return total;
    }
    if (held) await flush();
    await client.send(new CompleteMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts } }));
    return total;
  } catch (e) {
    if (uploadId) await client.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId })).catch(() => undefined);
    throw e;
  }
}

/** One bucket on one S3 endpoint. The live store is `S3Service`; the database dumps can use a second one (BACKUP_S3_*). */
export class S3Store {
  readonly bucket: string;
  readonly client: S3Client;

  constructor(s: S3Settings) {
    this.bucket = s.bucket;
    this.client = new S3Client({
      endpoint: s.endpoint,
      region: s.region,
      forcePathStyle: true, // RustFS / MinIO
      // Without these the SDK waits forever on a store that accepts the connection and then stalls.
      requestHandler: {
        connectionTimeout: s.connectTimeoutMs,
        requestTimeout: s.requestTimeoutMs,
        throwOnRequestTimeout: true, // the default only logs a warning and keeps waiting
        httpAgent: { maxSockets: s.maxSockets, keepAlive: true },
        httpsAgent: { maxSockets: s.maxSockets, keepAlive: true },
      },
      // A proxy in front of the store (Caddy) may inflate objects stored with Content-Encoding: gzip; their stored CRC then never matches.
      // Readers of such objects accept both forms (ReplayService.chunkGzip, HeatmapsService.hasFullSnapshot).
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
    });
  }

  /** `signal`: aborting it cancels the request (the promise rejects; the object may or may not have been written). */
  put(key: string, body: Buffer, contentType: string, contentEncoding?: string, signal?: AbortSignal) {
    return this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ContentEncoding: contentEncoding }), { abortSignal: signal });
  }

  async get(key: string): Promise<Buffer> {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  /** Streaming read: the body is consumed by the caller, never buffered here. */
  async getStream(key: string): Promise<{ body: Readable; size?: number }> {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return { body: r.Body as Readable, size: r.ContentLength };
  }

  /** Streaming write to this bucket, see multipartPut. */
  async putStream(key: string, body: AsyncIterable<Buffer | string>, contentType: string, partSize = PART_SIZE): Promise<number> {
    return multipartPut(this.client, this.bucket, key, body, contentType, partSize);
  }

  /** Immediate "sub-directories" of `prefix` (keys cut at the next `/`, trailing slash kept), page by page. */
  async *listPrefixes(prefix: string): AsyncGenerator<string> {
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token }));
      for (const p of r.CommonPrefixes ?? []) yield p.Prefix!;
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
  }

  /** Lists objects under `prefix` in key (UTF-8 byte) order, page by page. */
  async *list(prefix: string): AsyncGenerator<{ key: string; size: number; lastModified: Date }> {
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) yield { key: o.Key!, size: o.Size ?? 0, lastModified: o.LastModified ?? new Date() };
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
  }

  /** Deletes keys (missing keys are fine); throws if the store reports a failure so callers keep their DB rows and retry. */
  async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const r = await this.client.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      if (r.Errors?.length) throw new Error(`S3 delete failed for ${r.Errors.length} object(s): ${r.Errors[0].Code}`);
    }
  }

  async deletePrefix(prefix: string): Promise<number> {
    let n = 0;
    let batch: string[] = [];
    for await (const o of this.list(prefix)) {
      batch.push(o.key);
      if (batch.length >= 1000) { await this.deleteKeys(batch); n += batch.length; batch = []; }
    }
    await this.deleteKeys(batch);
    return n + batch.length;
  }

  async ready(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}

/** The live store (replays, blobs, exports), configured by S3_*. */
@Injectable()
export class S3Service extends S3Store {
  constructor() {
    super(config.s3);
  }
}