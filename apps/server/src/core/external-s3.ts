import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { assertPublicUrl, pinnedLookup } from './ssrf.js';
import { multipartPut } from './s3.service.js';

/** A bucket the tenant brought: any S3-compatible store, reached with the tenant's own credentials. */
export interface ExternalS3Target {
  /** Empty = Amazon S3 for `region`. */
  endpoint?: string | null;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export type ExternalS3Reason = 'endpoint_rejected' | 'unreachable' | 'access_denied' | 'invalid_credentials' | 'no_such_bucket' | 'failed';

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;

/** Field-level refusals of a target, thrown before any network call. */
export class ExternalS3ConfigError extends Error {
  constructor(readonly field: 'endpoint' | 'region' | 'bucket', message: string) { super(message); }
}

/**
 * Checks the parts of a target that do not need the network and returns the normalized endpoint (origin only, no trailing slash) or null.
 * An endpoint is an https origin without credentials, path, query or fragment; plain http only where private endpoints are allowed.
 */
export function normalizeTarget(t: Pick<ExternalS3Target, 'endpoint' | 'region' | 'bucket'>, allowPrivate: boolean): string | null {
  if (!REGION_RE.test(t.region)) throw new ExternalS3ConfigError('region', 'Region must be lower case letters, digits and dashes');
  if (!BUCKET_RE.test(t.bucket) || t.bucket.includes('..') || isIP(t.bucket)) throw new ExternalS3ConfigError('bucket', 'Not a valid bucket name');
  const raw = t.endpoint?.trim();
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { throw new ExternalS3ConfigError('endpoint', 'Endpoint must be a URL such as https://s3.example.com'); }
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new ExternalS3ConfigError('endpoint', 'Endpoint must use https');
  if (u.username || u.password) throw new ExternalS3ConfigError('endpoint', 'Endpoint must not contain credentials');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new ExternalS3ConfigError('endpoint', 'Endpoint must be a host only, without path or query');
  return u.origin;
}

/** Same checks plus the SSRF guard: every address of the host must be public (unless the operator allowed private endpoints). */
export async function assertExternalEndpoint(t: Pick<ExternalS3Target, 'endpoint' | 'region' | 'bucket'>, allowPrivate: boolean): Promise<string | null> {
  const endpoint = normalizeTarget(t, allowPrivate);
  if (endpoint && !allowPrivate) {
    try { await assertPublicUrl(endpoint); } catch (e) { throw new ExternalS3ConfigError('endpoint', (e as Error).message); }
  }
  return endpoint;
}

/** Maps an SDK or network failure to a short code, so a caller never relays the raw message of a tenant-chosen host. */
export function classifyExternalS3Error(e: unknown): ExternalS3Reason {
  if (e instanceof ExternalS3ConfigError) return 'endpoint_rejected';
  const x = (e ?? {}) as { name?: string; code?: string; message?: string; $metadata?: { httpStatusCode?: number }; cause?: { code?: string; message?: string } };
  const code = x.code ?? x.cause?.code ?? '';
  const msg = `${x.message ?? ''} ${x.cause?.message ?? ''}`;
  if (/is not public|Cannot resolve/.test(msg)) return 'endpoint_rejected';
  if (x.name === 'NoSuchBucket') return 'no_such_bucket';
  if (x.name === 'InvalidAccessKeyId' || x.name === 'SignatureDoesNotMatch' || x.name === 'CredentialsProviderError') return 'invalid_credentials';
  if (x.name === 'AccessDenied' || x.name === 'Forbidden' || x.$metadata?.httpStatusCode === 403) return 'access_denied';
  if (x.name === 'NotFound') return 'no_such_bucket'; // HeadBucket answers a bare 404
  if (/^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR)/.test(code) || /TimeoutError|ECONN|ENOTFOUND|socket hang up|fetch failed/i.test(`${x.name ?? ''} ${msg}`)) return 'unreachable';
  return 'failed';
}

const CONNECT_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 120_000;
const QUICK_TIMEOUT_MS = 10_000;

/**
 * Client for a tenant-supplied S3 endpoint. The socket only ever connects to addresses validated at connection time (DNS rebinding),
 * redirects are never followed and credentials are the tenant's, never the instance's.
 */
export class ExternalS3 {
  private readonly client: S3Client;
  readonly bucket: string;

  /** `quick`: short timeouts and no retry, for a connection test or a best-effort note (the default suits a long upload). */
  constructor(target: ExternalS3Target, opts: { allowPrivate?: boolean; quick?: boolean } = {}) {
    const endpoint = normalizeTarget(target, !!opts.allowPrivate);
    this.bucket = target.bucket;
    const lookup = opts.allowPrivate ? undefined : (pinnedLookup() as never);
    this.client = new S3Client({
      endpoint: endpoint ?? undefined,
      region: target.region,
      forcePathStyle: !!endpoint,
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestChecksumCalculation: 'WHEN_REQUIRED',
      maxAttempts: opts.quick ? 1 : 3,
      credentials: { accessKeyId: target.accessKeyId, secretAccessKey: target.secretAccessKey },
      requestHandler: {
        connectionTimeout: opts.quick ? QUICK_TIMEOUT_MS : CONNECT_TIMEOUT_MS,
        requestTimeout: opts.quick ? QUICK_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
        httpAgent: new HttpAgent({ lookup, keepAlive: false }),
        httpsAgent: new HttpsAgent({ lookup, keepAlive: false }),
      },
    });
  }

  /** Streaming write (multipart past 8 MiB). Returns the bytes written. */
  putStream(key: string, body: AsyncIterable<Buffer | string>, contentType: string): Promise<number> {
    return multipartPut(this.client, this.bucket, key, body, contentType);
  }

  async put(key: string, body: Buffer | string, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async get(key: string): Promise<Buffer> {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) keys.push(o.Key!);
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  /** The bucket exists and these credentials can see it. */
  async head(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  /** Dev and test tooling only: production buckets are the customer's. */
  async createBucket(): Promise<void> {
    await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
  }

  /** Dev and test tooling only: empties then deletes the bucket. */
  async deleteBucketWithContents(): Promise<void> {
    for (const key of await this.list('')) await this.remove(key);
    await this.client.send(new DeleteBucketCommand({ Bucket: this.bucket }));
  }

  destroy() { this.client.destroy(); }
}
