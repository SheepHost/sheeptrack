import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExternalS3, ExternalS3ConfigError, assertExternalEndpoint, classifyExternalS3Error, normalizeTarget } from './external-s3.js';

const t = (over: Partial<{ endpoint: string; region: string; bucket: string }> = {}) => ({ endpoint: 'https://s3.example.com', region: 'eu-west-3', bucket: 'my-bucket', ...over });
const rejects = (fn: () => unknown, field: string) => assert.throws(fn, (e: unknown) => e instanceof ExternalS3ConfigError && e.field === field);

test('normalizeTarget keeps the origin only and accepts no endpoint (Amazon S3)', () => {
  assert.equal(normalizeTarget(t(), false), 'https://s3.example.com');
  assert.equal(normalizeTarget(t({ endpoint: 'https://s3.example.com/' }), false), 'https://s3.example.com');
  assert.equal(normalizeTarget(t({ endpoint: 'https://S3.Example.com:9000' }), false), 'https://s3.example.com:9000');
  assert.equal(normalizeTarget(t({ endpoint: '' }), false), null);
  assert.equal(normalizeTarget(t({ endpoint: '  ' }), false), null);
});

test('normalizeTarget refuses what is not a plain https origin', () => {
  for (const endpoint of ['ftp://s3.example.com', 'http://s3.example.com', 'javascript:alert(1)', 'not a url', '//s3.example.com']) rejects(() => normalizeTarget(t({ endpoint }), false), 'endpoint');
  rejects(() => normalizeTarget(t({ endpoint: 'https://user:pw@s3.example.com' }), false), 'endpoint');
  rejects(() => normalizeTarget(t({ endpoint: 'https://s3.example.com/bucket' }), false), 'endpoint');
  rejects(() => normalizeTarget(t({ endpoint: 'https://s3.example.com/?x=1' }), false), 'endpoint');
  rejects(() => normalizeTarget(t({ endpoint: 'https://s3.example.com/#x' }), false), 'endpoint');
});

test('plain http is accepted only where private endpoints are allowed', () => {
  assert.equal(normalizeTarget(t({ endpoint: 'http://localhost:9100' }), true), 'http://localhost:9100');
  rejects(() => normalizeTarget(t({ endpoint: 'http://localhost:9100' }), false), 'endpoint');
});

test('normalizeTarget validates region and bucket names at their limits', () => {
  rejects(() => normalizeTarget(t({ region: '' }), false), 'region');
  rejects(() => normalizeTarget(t({ region: 'EU West' }), false), 'region');
  assert.ok(normalizeTarget(t({ region: 'a'.repeat(31) }), false));
  rejects(() => normalizeTarget(t({ region: 'a'.repeat(32) }), false), 'region');
  for (const bucket of ['ab', 'UPPER', '-bad', 'bad-', 'a..b', '192.168.0.1', 'has space', 'a/b', 'a'.repeat(64)]) rejects(() => normalizeTarget(t({ bucket }), false), 'bucket');
  for (const bucket of ['abc', 'my.bucket-1', 'a'.repeat(63)]) assert.ok(normalizeTarget(t({ bucket }), false) !== undefined, bucket);
});

test('assertExternalEndpoint refuses internal addresses unless the operator allowed them', async () => {
  for (const endpoint of ['https://127.0.0.1', 'https://[::1]', 'https://10.0.0.5:9000', 'https://169.254.169.254', 'https://192.168.1.1', 'https://[::ffff:127.0.0.1]', 'https://0.0.0.0']) {
    await assert.rejects(assertExternalEndpoint(t({ endpoint }), false), (e: unknown) => e instanceof ExternalS3ConfigError && e.field === 'endpoint' && /not public/.test(e.message), endpoint);
  }
  assert.equal(await assertExternalEndpoint(t({ endpoint: 'https://127.0.0.1:9000' }), true), 'https://127.0.0.1:9000');
  assert.equal(await assertExternalEndpoint(t({ endpoint: '' }), false), null);
  assert.equal(await assertExternalEndpoint(t({ endpoint: 'https://8.8.8.8' }), false), 'https://8.8.8.8');
});

test('classifyExternalS3Error maps failures to short codes and never to a message', () => {
  assert.equal(classifyExternalS3Error(new ExternalS3ConfigError('endpoint', 'x')), 'endpoint_rejected');
  assert.equal(classifyExternalS3Error(new Error('Address of evil.test is not public')), 'endpoint_rejected');
  assert.equal(classifyExternalS3Error({ name: 'NoSuchBucket' }), 'no_such_bucket');
  assert.equal(classifyExternalS3Error({ name: 'NotFound' }), 'no_such_bucket');
  assert.equal(classifyExternalS3Error({ name: 'InvalidAccessKeyId' }), 'invalid_credentials');
  assert.equal(classifyExternalS3Error({ name: 'SignatureDoesNotMatch' }), 'invalid_credentials');
  assert.equal(classifyExternalS3Error({ name: 'AccessDenied' }), 'access_denied');
  assert.equal(classifyExternalS3Error({ name: 'Unknown', $metadata: { httpStatusCode: 403 } }), 'access_denied');
  assert.equal(classifyExternalS3Error(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), 'unreachable');
  assert.equal(classifyExternalS3Error({ name: 'TimeoutError', message: 'timed out' }), 'unreachable');
  assert.equal(classifyExternalS3Error(new Error('boom')), 'failed');
  assert.equal(classifyExternalS3Error(undefined), 'failed');
});

test('the connection itself refuses a host that resolves to a private address (checked at connect time, not only when saving)', async () => {
  const s3 = new ExternalS3({ endpoint: 'https://localhost:9', region: 'us-east-1', bucket: 'my-bucket', accessKeyId: 'k', secretAccessKey: 's' }, { quick: true });
  try {
    await assert.rejects(s3.put('x', 'y', 'text/plain'), (e: unknown) => classifyExternalS3Error(e) === 'endpoint_rejected');
  } finally { s3.destroy(); }
});
