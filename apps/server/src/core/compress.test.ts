import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import express from 'express';
import { compressible, compressPublic } from './compress.js';

const BIG = 'é compress me. '.repeat(500);
const STORED = gzipSync(BIG);

async function serve() {
  const dir = mkdtempSync(join(tmpdir(), 'st-gz-'));
  for (const name of ['app.js', 'style.css', 'page.html', 'icon.svg', 'photo.png']) writeFileSync(join(dir, name), BIG);
  writeFileSync(join(dir, 'under.js'), 'x'.repeat(1023));
  writeFileSync(join(dir, 'at.js'), 'x'.repeat(1024));
  writeFileSync(join(dir, 'empty.js'), '');
  const app = express();
  app.use(compressPublic());
  app.use(express.static(dir, { setHeaders: compressible }));
  app.get('/api/secret', (_req, res) => { res.json({ secret: BIG }); });
  app.get('/chunk', (_req, res) => { res.setHeader('Content-Encoding', 'gzip'); res.type('json').send(STORED); });
  app.get('/marked-chunk', (_req, res) => { compressible(res); res.setHeader('Content-Encoding', 'gzip'); res.type('json').send(STORED); });
  app.get('/live', (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${BIG}\n\n`); // never ended: a buffering middleware would hold it back
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as AddressInfo;
  const open = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    new Promise<IncomingMessage>((resolve, reject) => { request({ host: '127.0.0.1', port, path, headers, method, agent: false }, resolve).on('error', reject).end(); });
  const get = async (...args: Parameters<typeof open>) => {
    const res = await open(...args);
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
  };
  return { open, get, close: () => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const BROWSER = { 'accept-encoding': 'gzip, deflate, br, zstd' };

test('public files: brotli when offered, else gzip, else plain; the bytes are the same once decoded', async () => {
  const s = await serve();
  try {
    for (const path of ['/app.js', '/style.css', '/page.html', '/icon.svg']) {
      const br = await s.get(path, BROWSER);
      assert.equal(br.headers['content-encoding'], 'br', path);
      assert.equal(brotliDecompressSync(br.body).toString(), BIG, path);
      assert.ok(br.body.length < Buffer.byteLength(BIG) / 4, path);
      assert.equal(br.headers['content-length'], undefined, path);
      assert.match(br.headers.vary ?? '', /accept-encoding/i, path);
    }
    const gz = await s.get('/app.js', { 'accept-encoding': 'gzip' });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(gz.body).toString(), BIG);
    for (const accept of [undefined, 'identity', 'zstd', 'br;q=0, gzip;q=0']) {
      const plain = await s.get('/app.js', accept === undefined ? {} : { 'accept-encoding': accept });
      assert.equal(plain.headers['content-encoding'], undefined, accept);
      assert.equal(plain.body.toString(), BIG, accept);
      assert.match(plain.headers.vary ?? '', /accept-encoding/i, 'a shared cache must keep the plain copy apart');
    }
  } finally {
    s.close();
  }
});

test('public files: not compressed when small, an image, a byte range, a HEAD or a 304', async () => {
  const s = await serve();
  try {
    for (const [path, encoding, size] of [['/empty.js', undefined, 0], ['/under.js', undefined, 1023], ['/at.js', 'br', undefined], ['/photo.png', undefined, Buffer.byteLength(BIG)]] as const) {
      const r = await s.get(path, BROWSER);
      assert.equal(r.status, 200, path);
      assert.equal(r.headers['content-encoding'], encoding, path);
      if (size !== undefined) assert.equal(r.body.length, size, path);
    }
    const range = await s.get('/app.js', { ...BROWSER, range: 'bytes=0-1999' });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-encoding'], undefined);
    assert.deepEqual(range.body, Buffer.from(BIG).subarray(0, 2000));
    const head = await s.get('/app.js', BROWSER, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    const etag = (await s.get('/app.js', BROWSER)).headers.etag ?? '';
    const again = await s.get('/app.js', { ...BROWSER, 'if-none-match': etag });
    assert.equal(again.status, 304);
    assert.equal(again.headers['content-encoding'], undefined);
    assert.equal(again.body.length, 0);
  } finally {
    s.close();
  }
});

test('anything not marked goes through untouched: API answers, stored gzip chunks, event streams', async () => {
  const s = await serve();
  try {
    const api = await s.get('/api/secret', BROWSER);
    assert.equal(api.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(api.body.toString()).secret, BIG);
    for (const path of ['/chunk', '/marked-chunk']) {
      const chunk = await s.get(path, BROWSER);
      assert.equal(chunk.headers['content-encoding'], 'gzip', path);
      assert.deepEqual(chunk.body, STORED, `${path}: not compressed twice`);
    }
    const live = await s.open('/live', BROWSER);
    assert.equal(live.headers['content-encoding'], undefined);
    const first = await Promise.race([
      new Promise<string>((resolve) => { live.once('data', (d: Buffer) => resolve(d.toString())); }),
      new Promise<string>((_, reject) => { setTimeout(() => reject(new Error('the first event is held back')), 3000).unref(); }),
    ]);
    assert.match(first, /^data: /);
    live.destroy();
  } finally {
    s.close();
  }
});
