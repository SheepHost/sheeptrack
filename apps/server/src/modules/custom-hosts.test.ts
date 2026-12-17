import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import express from 'express';
import { CUSTOM_DOMAIN_GRACE_DAYS, type CustomHostEntry, customHostMiddleware, customHostOf, graceOver, INVALID_HOST, normalizeHost } from './custom-hosts.js';

test('normalizeHost: lower case, no port, no trailing dot; IPv6 literals and junk never match a custom host', () => {
  assert.equal(normalizeHost('Stats.Example.COM'), 'stats.example.com');
  assert.equal(normalizeHost('stats.example.com.'), 'stats.example.com');
  assert.equal(normalizeHost('stats.example.com.:443'), 'stats.example.com');
  assert.equal(normalizeHost('stats.example.com:'), 'stats.example.com');
  assert.equal(normalizeHost('[::1]:3000'), '::1');
  assert.equal(normalizeHost(undefined), '');
  // Whatever follows the last colon goes, as the proxy ignores it too; what is left must be a host name.
  assert.equal(normalizeHost('stats.example.com:abc'), 'stats.example.com');
  assert.equal(normalizeHost('stats.example.com:' + '0'.repeat(400)), 'stats.example.com');
  assert.equal(normalizeHost('::1'), '::1');
  assert.equal(normalizeHost('sheeptrack_app:3000'), 'sheeptrack_app');
  for (const junk of ['x'.repeat(254), 'a b.com', 'stats.example.com/x', '[::1', '[]', '[zz]:80', ':443', '.', 'é.com']) assert.equal(normalizeHost(junk), INVALID_HOST, junk);
  assert.equal(normalizeHost('a'.repeat(253)), 'a'.repeat(253));
  assert.equal(normalizeHost('stats.example.com...'), 'stats.example.com');
  assert.equal(normalizeHost('...'), INVALID_HOST);
});

test('normalizeHost: a hostile Host header of dots or dashes is answered in linear time', () => {
  // The old /\.+$/ took seconds on these; a Host header can be this long (Node allows 16 KB of headers, proxies more).
  for (const [raw, want] of [
    ['.'.repeat(100_000) + 'x', INVALID_HOST],
    ['a' + '.'.repeat(100_000), 'a'],
    ['stats.example.com' + '.'.repeat(100_000), 'stats.example.com'],
    ['-'.repeat(100_000) + '.com', INVALID_HOST],
    ['.'.repeat(50_000) + ':' + '.'.repeat(50_000) + 'x', INVALID_HOST],
  ] as const) {
    const t = performance.now();
    assert.equal(normalizeHost(raw), want);
    assert.ok(performance.now() - t < 500, `${raw.length} characters took ${performance.now() - t} ms`);
  }
});

test('graceOver: 30 days after the module was lost, not before', () => {
  const now = Date.parse('2026-12-17T00:00:00Z');
  const lost = (days: number) => ({ moduleLostAt: new Date(now - days * 86_400_000) });
  assert.equal(CUSTOM_DOMAIN_GRACE_DAYS, 30);
  assert.equal(graceOver({ moduleLostAt: null }, now), false);
  assert.equal(graceOver(lost(29.99), now), false);
  assert.equal(graceOver(lost(30), now), false);
  assert.equal(graceOver(lost(30.01), now), true);
});

/** An app with the middleware in front of stand-ins for every kind of route, sent requests with a real Host header. */
async function app(entries: CustomHostEntry[], ready = true) {
  const a = express();
  const byHost = new Map(entries.map((e) => [e.hostname, e]));
  a.use(customHostMiddleware({ lookup: (h) => byHost.get(h), ready: () => ready, activeHostFor: async () => null }, ['analytics.example.io', 'ingest.example.io']));
  a.use((req, res) => {
    res.cookie('st_session', 'x');
    res.json({ path: req.path, cookie: req.headers.cookie ?? null, bound: customHostOf(req)?.projectId ?? null });
  });
  const server = createServer(a);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const send = (host: string, path: string, method = 'GET') => new Promise<{ status: number; body: string; setCookie: string[] | undefined }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host, cookie: 'st_session=secret' } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body, setCookie: res.headers['set-cookie'] }));
    });
    req.on('error', reject);
    req.end();
  });
  return { send, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const live: CustomHostEntry = { id: 'd1', hostname: 'stats.acme.com', orgId: 'o1', projectId: 'p1', moduleLostAt: null };
const gone: CustomHostEntry = { id: 'd2', hostname: 'old.acme.com', orgId: 'o1', projectId: null, moduleLostAt: null };

test('custom host: only ingestion, the SDK and the check path; everything else is a plain 404, without cookies either way', async () => {
  const a = await app([live, gone]);
  try {
    for (const host of ['stats.acme.com', 'STATS.ACME.COM', 'stats.acme.com.', 'stats.acme.com:443', 'Stats.Acme.Com.:8443', 'stats.acme.com:abc', `stats.acme.com:${'0'.repeat(400)}`]) {
      const ok = await a.send(host, '/i/v1/events', 'POST');
      assert.equal(ok.status, 200, host);
      assert.deepEqual(JSON.parse(ok.body), { path: '/i/v1/events', cookie: null, bound: 'p1' }, `${host}: cookies are dropped, the project is bound`);
      assert.equal(ok.setCookie, undefined, `${host}: no Set-Cookie`);
    }
    for (const path of ['/sdk/sheeptrack.js', '/sdk/replay.js', '/i/v1/doctor?key=pk_x', '/i/v1', '/sdk']) {
      assert.equal((await a.send('stats.acme.com', path)).status, 200, path);
    }
    for (const path of ['/', '/login', '/api/v1/auth/login', '/API/v1/projects', '/mcp', '/player/index.html', '/share/abc', '/s/abc', '/healthz', '/readyz', '/metrics', '/llms.txt',
      '/api/docs', '/fr/', '/_next/x.js', '/sdkx', '/i/v2/events', '//api/v1/projects', '/index.html', '/favicon.ico']) {
      const r = await a.send('stats.acme.com', path);
      assert.equal(r.status, 404, path);
      assert.equal(r.body, 'Not found', path);
      assert.equal(r.setCookie, undefined, path);
    }
    const check = await a.send('stats.acme.com', '/.well-known/sheeptrack-domain');
    assert.deepEqual([check.status, JSON.parse(check.body)], [200, { hostname: 'stats.acme.com', id: 'd1' }]);
    // A removed domain stays closed, ingestion included; the check path still answers (the proxy may still route it).
    assert.equal((await a.send('old.acme.com', '/i/v1/events', 'POST')).status, 404);
    assert.equal((await a.send('old.acme.com', '/sdk/sheeptrack.js')).status, 404);
    assert.equal((await a.send('old.acme.com', '/login')).status, 404);
  } finally { await a.close(); }
});

test('custom host: the instance\'s own names and unknown hosts are untouched (cookies kept)', async () => {
  const a = await app([live]);
  try {
    for (const host of ['analytics.example.io', 'ANALYTICS.example.io.:443', 'ingest.example.io', 'localhost:3000', '127.0.0.1', '[::1]:3000', 'other.acme.com', '']) {
      const r = await a.send(host, '/login');
      assert.equal(r.status, 200, host);
      assert.equal(JSON.parse(r.body).cookie, 'st_session=secret', host);
      assert.ok(r.setCookie?.length, host);
    }
  } finally { await a.close(); }
});

test('custom host: a Host header that is no host name gets a 404, not the application', async () => {
  const a = await app([live]);
  try {
    for (const host of ['a b.example.com', 'x'.repeat(300), '[::1', 'stats.acme.com/x']) {
      const r = await a.send(host, '/login');
      assert.equal(r.status, 404, host);
      assert.equal(r.setCookie, undefined, host);
    }
  } finally { await a.close(); }
});

test('custom host: until the index has loaded, public names get 503; the own names, loopback, IPs and service names stay open', async () => {
  const a = await app([], false);
  try {
    for (const host of ['stats.acme.com', 'other.example.org:443']) assert.deepEqual([(await a.send(host, '/login')).status], [503], host);
    for (const host of ['analytics.example.io', 'localhost:3000', '127.0.0.1:3000', '10.0.0.5', '[::1]:3000', 'app:3000', '']) assert.equal((await a.send(host, '/login')).status, 200, host);
  } finally { await a.close(); }
});
