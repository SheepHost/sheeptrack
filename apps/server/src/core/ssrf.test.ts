import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { boundedFetch } from './ssrf.js';

// A local fake identity provider. boundedFetch is tested with the plain fetch: the SSRF address check
// (covered in auth.test.ts) would refuse a loopback server.
const plain = boundedFetch((i, init) => fetch(i, init), { maxBytes: 1000, timeoutMs: 10_000 });
/** For the tests of the deadline only: a busy machine can take 300 ms to answer the others. */
const hurried = boundedFetch((i, init) => fetch(i, init), { maxBytes: 1000, timeoutMs: 300 });

async function withServer(handler: Parameters<typeof createServer>[1], fn: (url: string) => Promise<void>) {
  const srv: Server = createServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`); }
  finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
}

test('body of exactly maxBytes is accepted, one more byte is refused (chunked)', async () => {
  await withServer((_q, res) => { res.write('x'.repeat(1000)); res.end(); }, async (u) => {
    assert.equal((await (await plain(u)).text()).length, 1000);
  });
  await withServer((_q, res) => { res.write('x'.repeat(1000)); res.write('y'); res.end(); }, async (u) => {
    await assert.rejects(async () => (await plain(u)).text(), /exceeds 1000 bytes/);
  });
});

test('a declared content-length above the limit is refused before reading', async () => {
  await withServer((_q, res) => { res.setHeader('content-length', '1001'); res.write('x'); }, async (u) => {
    await assert.rejects(() => plain(u), /exceeds 1000 bytes/);
  });
});

test('an endless body is cut off while streaming', async () => {
  let closed = false;
  await withServer((_q, res) => {
    res.on('close', () => { closed = true; });
    const t = setInterval(() => res.write('x'.repeat(400)), 5);
    res.on('close', () => clearInterval(t));
  }, async (u) => {
    await assert.rejects(async () => (await plain(u)).text(), /exceeds 1000 bytes/);
    for (let i = 0; !closed && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(closed, 'connection is released');
  });
});

test('empty body and no-body responses pass through', async () => {
  await withServer((_q, res) => { res.end(); }, async (u) => assert.equal(await (await plain(u)).text(), ''));
  await withServer((_q, res) => { res.statusCode = 204; res.end(); }, async (u) => assert.equal((await plain(u)).status, 204));
});

test('a server that never answers hits the deadline', async () => {
  await withServer(() => undefined, async (u) => {
    const t0 = Date.now();
    await assert.rejects(() => hurried(u), /timed out/);
    assert.ok(Date.now() - t0 < 5000);
  });
});

test('a body that trickles past the deadline is aborted', async () => {
  await withServer((_q, res) => {
    res.write('x');
    const t = setInterval(() => res.write('x'), 50);
    res.on('close', () => clearInterval(t));
  }, async (u) => {
    await assert.rejects(async () => (await hurried(u)).text(), /timed out/);
  });
});

test('the caller signal still aborts, and the deadline is released after a full read', async () => {
  await withServer(() => undefined, async (u) => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error('caller gave up')), 30);
    await assert.rejects(() => plain(u, { signal: ac.signal }), /caller gave up/);
  });
  await withServer((_q, res) => { res.end('ok'); }, async (u) => {
    assert.equal(await (await boundedFetch((i, init) => fetch(i, init), { maxBytes: 1000, timeoutMs: 2000 })(u)).text(), 'ok');
    await new Promise((r) => setTimeout(r, 2200)); // past timeoutMs: nothing may fire afterwards
  });
});
