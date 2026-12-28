// What crawlers and browsers get from the whole application with the marketing site plugged in: compression, noindex, 404s, redirects.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { brotliDecompressSync, gzipSync } from 'node:zlib';
import { dropConsent, signup, start, uuid7, type Harness } from './harness.js';

const root = mkdtempSync(join(tmpdir(), 'st-public-'));
const big = (name: string) => `<title>${name}</title>${'lorem ipsum '.repeat(300)}`;
for (const file of ['dash/index.html', 'dash/main.js', 'sdk/sheeptrack.js', 'player/index.html', 'site/fr/index.html', 'site/en/index.html', 'site/404.html', 'site/_next/app.js']) {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), big(file));
}
writeFileSync(join(root, 'site/robots.txt'), 'User-agent: *\nAllow: /\n');
Object.assign(process.env, {
  DASHBOARD_DIR: join(root, 'dash'), SDK_DIR: join(root, 'sdk'), PLAYER_DIR: join(root, 'player'), SITE_DIR: join(root, 'site'), FRONT_OFFICE: 'true', PLAYER_ORIGIN: 'https://player.example',
});

let h: Harness;
before(async () => { h = await start(); });
after(async () => { await h?.close(); rmSync(root, { recursive: true, force: true }); });

const open = (path: string, headers: Record<string, string> = {}, method = 'GET', body?: string | Buffer) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    request(h.base + path, { method, headers: { 'accept-encoding': 'gzip, deflate, br', accept: '*/*', ...headers }, agent: false }, resolve).on('error', reject).end(body);
  });
const get = async (...args: Parameters<typeof open>) => {
  const res = await open(...args);
  const chunks: Buffer[] = [];
  for await (const c of res) chunks.push(c as Buffer);
  return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
};

test('pages, scripts, sitemap and llms.txt are compressed', async () => {
  for (const [path, file] of [['/fr/', 'site/fr/index.html'], ['/fr/nope/', 'site/404.html'], ['/_next/app.js', 'site/_next/app.js'], ['/login', 'dash/index.html'], ['/main.js', 'dash/main.js'], ['/sdk/sheeptrack.js', 'sdk/sheeptrack.js'], ['/player/', 'player/index.html']]) {
    const r = await get(path);
    assert.equal(r.headers['content-encoding'], 'br', path);
    assert.equal(brotliDecompressSync(r.body).toString(), big(file), path);
  }
  const llms = await get('/llms.txt');
  assert.equal(llms.headers['content-encoding'], 'br');
  assert.match(brotliDecompressSync(llms.body).toString(), /\[site\/fr\/index\.html\]\(/);
  assert.equal((await get('/sitemap.xml')).status, 200);
});

test('API, MCP, ingestion, live feed and replay chunks are not', async () => {
  const A = await signup(h.base, 'public-pages');
  const project = (await A.client.req('POST', '/api/v1/projects', { name: `gz-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, project.id);
  const cookie = [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  for (const path of ['/api/v1/openapi.json', '/API/v1/openapi.json', '/api/v1/projects', '/api/docs-json', '/healthz', '/api/v1/nope']) {
    const r = await get(path, { cookie, accept: 'application/json' });
    assert.equal(r.headers['content-encoding'], undefined, path);
  }
  assert.ok((await get('/api/v1/openapi.json')).body.length > 1024, 'large enough to be compressed if it were allowed');
  const mcp = await get('/mcp', { 'content-type': 'application/json' }, 'POST', '{}');
  assert.equal(mcp.headers['content-encoding'], undefined);

  const sid = uuid7();
  const stored = gzipSync(JSON.stringify({ distinct_id: 'anon_1', consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4, pad: 'x'.repeat(5000) }] }));
  const sent = await get(`/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=0`, { origin: 'https://shop.example.com', 'content-type': 'text/plain' }, 'POST', stored);
  assert.equal(sent.status, 202, sent.body.toString());
  assert.equal(sent.headers['content-encoding'], undefined);
  const chunk = await fetch(`${h.base}/api/v1/projects/${project.id}/sessions/${sid}/replay/0`, { headers: { cookie } });
  assert.equal(chunk.headers.get('content-encoding'), 'gzip');
  assert.equal(((await chunk.json()) as { events: unknown[] }).events.length, 1, 'gzipped once');

  const live = await open(`/api/v1/projects/${project.id}/live`, { cookie, accept: 'text/event-stream' });
  assert.equal(live.statusCode, 200);
  assert.match(live.headers['content-type'] ?? '', /text\/event-stream/);
  assert.equal(live.headers['content-encoding'], undefined);
  live.destroy();
});

test('the dashboard page and the player host are noindex, site pages are not; unknown addresses are 404s', async () => {
  for (const [path, status] of [['/login', 200], ['/signup', 200], ['/blog/tonte-2026', 404]] as const) {
    const r = await get(path);
    assert.equal(r.status, status, path);
    assert.equal(r.headers['x-robots-tag'], 'noindex', path);
  }
  for (const path of ['/fr/', '/en/', '/sitemap.xml', '/robots.txt', '/llms.txt', '/sdk/sheeptrack.js']) assert.equal((await get(path)).headers['x-robots-tag'], undefined, path);
  assert.equal((await get('/player/')).headers['x-robots-tag'], 'noindex');
  for (const path of ['/', '/fr/', '/login', '/robots.txt', '/player/', '/llms.txt', '/sdk/sheeptrack.js']) assert.equal((await get(path, { host: 'player.example' })).headers['x-robots-tag'], 'noindex', path);
  assert.doesNotMatch((await get('/robots.txt')).body.toString(), /login/);
});

test('duplicate addresses of a site page redirect once', async () => {
  for (const path of ['/FR/', '/fr/index.html', '/FR/index.html']) {
    const r = await get(path);
    assert.equal(r.status, 301, path);
    assert.equal(r.headers.location, '/fr/', path);
  }
});
