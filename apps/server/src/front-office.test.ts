import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { frontOffice, siteLinksForLlms } from './front-office.js';

/** A tiny export with the files the server expects, and a dashboard SPA fallback behind it like in app.ts. */
async function serve(opts: Parameters<typeof frontOffice>[1] = {}) {
  // Inside a dot-folder, as a deployed volume can be: the files must still be served.
  const dir = join(mkdtempSync(join(tmpdir(), 'site-')), '.build');
  for (const [file, body] of [
    ['fr/index.html', 'accueil'],
    ['en/index.html', 'home'],
    ['fr/mentions-legales/index.html', 'mentions'],
    ['404.html', 'introuvable'],
    ['_next/static/app.js', 'js'],
    ['_site/og.png', 'png'],
    ['robots.txt', 'robots'],
    ['sitemap.xml', '<urlset/>'],
  ]) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  const app = express();
  app.use(cookieParser());
  app.use(frontOffice(dir, opts));
  app.get('/llms.txt', (_req, res) => res.send('llms'));
  app.use((req, res) => res.send(`dashboard ${req.path}`));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  /** node:http sends the path as written: fetch would collapse `%2e%2e` before the server sees it. */
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const h = (name: string) => { const v = res.headers[name.toLowerCase()]; return v === undefined ? null : String(v); };
          resolve({ status: res.statusCode ?? 0, headers: { get: h }, text: async () => body });
        });
      }).on('error', reject).end();
    });
  return { get, close: () => server.close(), dir };
}

test('front office: / sends a signed-out visitor to the site in their language', async () => {
  const s = await serve();
  try {
    for (const [accept, to] of [['fr-FR,fr;q=0.9,en;q=0.8', '/fr/'], ['en-US,en;q=0.9', '/en/'], ['de-DE,en;q=0.5', '/en/'], ['de-DE', '/fr/'], ['', '/fr/']]) {
      const r = await s.get('/', accept ? { 'accept-language': accept } : {});
      assert.equal(r.status, 302, accept);
      assert.equal(r.headers.get('location'), to, accept);
      assert.match(r.headers.get('vary') ?? '', /Cookie/);
      assert.match(r.headers.get('cache-control') ?? '', /no-store/);
    }
  } finally {
    s.close();
  }
});

test('front office: / stays the dashboard for a signed-in browser', async () => {
  const s = await serve();
  try {
    const r = await s.get('/', { cookie: 'st_session=abc', 'accept-language': 'en' });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'dashboard /');
  } finally {
    s.close();
  }
});

test('front office: serves its pages, assets, robots.txt and sitemap.xml', async () => {
  const s = await serve();
  try {
    for (const [path, body] of [['/fr/', 'accueil'], ['/en/', 'home'], ['/fr/mentions-legales/', 'mentions'], ['/_next/static/app.js', 'js'], ['/_site/og.png', 'png'], ['/robots.txt', 'robots'], ['/sitemap.xml', '<urlset/>']]) {
      const r = await s.get(path);
      assert.equal(r.status, 200, path);
      assert.equal(await r.text(), body, path);
    }
    assert.match((await s.get('/_next/static/app.js')).headers.get('cache-control') ?? '', /immutable/);
    const bare = await s.get('/fr');
    assert.equal(bare.status, 301);
    assert.equal(bare.headers.get('location'), '/fr/');
  } finally {
    s.close();
  }
});

test('front office: an unknown site page is a 404 of the site, an unknown asset a plain 404', async () => {
  const s = await serve();
  try {
    // Paths that try to climb out of fr/ to a real file of the build (robots.txt) get the 404 page, never the file.
    for (const path of ['/fr/nope/', '/en/x', '/fr/../robots.txt', '/fr/%2e%2e/robots.txt', '/fr/..%2frobots.txt', '/en/%2e%2e%2f404.html']) {
      const r = await s.get(path);
      assert.equal(r.status, 404, path);
      assert.equal(await r.text(), 'introuvable', path);
    }
    assert.equal((await s.get('/_next/missing.js')).status, 404);
    assert.equal((await s.get('/_site/missing.png')).status, 404);
  } finally {
    s.close();
  }
});

test('front office: leaves every dashboard and API route alone', async () => {
  const s = await serve();
  try {
    for (const path of ['/login', '/overview', '/sessions/42', '/french', '/llms.txt', '/api/v1/x']) {
      const r = await s.get(path);
      assert.equal(r.status, 200, path);
      assert.equal(await r.text(), path === '/llms.txt' ? 'llms' : `dashboard ${path}`, path);
    }
  } finally {
    s.close();
  }
});

test('front office: never served on the player host (PLAYER_ORIGIN), whatever the case or port', async () => {
  const s = await serve({ skipHost: 'Player.Example' });
  try {
    for (const host of ['player.example', 'PLAYER.example:8443']) {
      for (const path of ['/', '/fr/', '/en/x', '/_next/static/app.js', '/robots.txt', '/sitemap.xml']) {
        const r = await s.get(path, { host });
        assert.equal(r.status, 200, `${host}${path}`);
        assert.equal(await r.text(), `dashboard ${path}`, `${host}${path}`);
      }
    }
    // Any other host still gets the site.
    assert.equal((await s.get('/', { host: 'tracking.example' })).status, 302);
    assert.equal(await (await s.get('/fr/', { host: 'player.example.evil' })).text(), 'accueil');
  } finally {
    s.close();
  }
});

test('front office: refuses to start without a built site', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-empty-'));
  assert.throws(() => frontOffice(dir), /FRONT_OFFICE=true but .*fr\/index\.html is missing/);
  assert.throws(() => frontOffice(undefined), /FRONT_OFFICE=true needs SITE_DIR/);
});

test('front office: /llms.txt lists the site pages from its sitemap, with their titles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-llms-'));
  mkdirSync(join(dir, 'fr', 'guide'), { recursive: true });
  writeFileSync(join(dir, 'fr', 'index.html'), '<html><head><title>Accueil &amp; replays</title></head></html>');
  writeFileSync(join(dir, 'fr', 'guide', 'index.html'), '<title>L&#x27;exemption CNIL</title>');
  writeFileSync(
    join(dir, 'sitemap.xml'),
    '<urlset><url><loc>https://t.example/fr/</loc></url><url><loc>https://t.example/fr/guide/</loc></url><url><loc>https://t.example/fr/missing/</loc></url><url><loc>https://t.example/../../etc/</loc></url><url><loc>not a url</loc></url></urlset>',
  );
  const out = siteLinksForLlms(dir);
  assert.match(out, /^\n## About SheepTrack/);
  assert.ok(out.includes('- [Accueil & replays](https://t.example/fr/)'));
  assert.ok(out.includes("- [L'exemption CNIL](https://t.example/fr/guide/)"));
  assert.ok(out.includes('- [/fr/missing/](https://t.example/fr/missing/)'));
  assert.ok(!out.includes('etc'));
  assert.equal(siteLinksForLlms(undefined), '');
  assert.equal(siteLinksForLlms(join(dir, 'nope')), '');
  writeFileSync(join(dir, 'sitemap.xml'), '<urlset></urlset>');
  assert.equal(siteLinksForLlms(dir), '');
});
