import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { cachedSiteLinks, canonicalPath, frontOffice, listSitePages, siteLinksForLlms } from './front-office.js';

/** The build's own sitemap: it pairs the fr and en versions of a page (the legal page has no English version). */
const BUILD_SITEMAP = `<urlset>
<url><loc>https://build.example/fr/</loc><xhtml:link rel="alternate" hreflang="fr" href="https://build.example/fr/"/><xhtml:link rel="alternate" hreflang="en" href="https://build.example/en/"/></url>
<url><loc>https://build.example/en/</loc><xhtml:link rel="alternate" hreflang="fr" href="https://build.example/fr/"/><xhtml:link rel="alternate" hreflang="en" href="https://build.example/en/"/></url>
</urlset>`;

/** A tiny export with the files the server expects, and a dashboard SPA fallback behind it like in app.ts. */
async function serve(opts: Partial<Parameters<typeof frontOffice>[1]> = {}, { sitemap = true }: { sitemap?: boolean } = {}) {
  // Inside a dot-folder, as a deployed volume can be: the files must still be served.
  const dir = join(mkdtempSync(join(tmpdir(), 'site-')), '.build');
  for (const [file, body] of [
    ['fr/index.html', 'home-fr'],
    ['en/index.html', 'home'],
    ['fr/mentions-legales/index.html', 'mentions'],
    ['404.html', 'not-found'],
    ['_next/static/app.js', 'js'],
    ['_site/og.png', 'png'],
    ['robots.txt', 'User-agent: *\nAllow: /\nSitemap: https://build.example/sitemap.xml\n'],
    ...(sitemap ? [['sitemap.xml', BUILD_SITEMAP]] : []),
  ]) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  const app = express();
  app.use(cookieParser());
  app.use(frontOffice(dir, { publicUrl: 'https://t.example', ...opts }));
  app.get('/llms.txt', (_req, res) => res.send('llms'));
  app.use((req, res) => res.send(`dashboard ${req.path}`));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  /** node:http sends the path as written: fetch would collapse `%2e%2e` before the server sees it. */
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    new Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>((resolve, reject) => {
      // agent: false opens a fresh socket per request. With the keep-alive default agent, a slow runner
      // can reuse a socket the server is closing, and the request fails with ECONNRESET.
      request({ host: '127.0.0.1', port, path, headers, method, agent: false }, (res) => {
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
    for (const [path, body] of [['/fr/', 'home-fr'], ['/en/', 'home'], ['/fr/mentions-legales/', 'mentions'], ['/_next/static/app.js', 'js'], ['/_site/og.png', 'png']]) {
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
      assert.equal(await r.text(), 'not-found', path);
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
    assert.equal(await (await s.get('/fr/', { host: 'player.example.evil' })).text(), 'home-fr');
  } finally {
    s.close();
  }
});

test('front office: refuses to start without a built site', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-empty-'));
  assert.throws(() => frontOffice(dir, { publicUrl: 'https://t.example' }), /FRONT_OFFICE=true but .*fr\/index\.html is missing/);
  assert.throws(() => frontOffice(undefined, { publicUrl: 'https://t.example' }), /FRONT_OFFICE=true needs SITE_DIR/);
});


const lastmods = (xml: string) => [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

test('sitemap.xml: generated from the build pages, on the instance URL, with real lastmod and hreflang pairs', async () => {
  const s = await serve({ publicUrl: 'https://track.example/', cacheMs: 0 });
  try {
    mkdirSync(join(s.dir, 'fr', '404'), { recursive: true });
    writeFileSync(join(s.dir, 'fr', '404', 'index.html'), 'x'); // an error page is not a sitemap entry
    const when = new Date('2026-03-04T05:06:07Z');
    utimesSync(join(s.dir, 'fr', 'mentions-legales', 'index.html'), when, when);
    const r = await s.get('/sitemap.xml');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/xml; charset=utf-8');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=3600');
    const xml = await r.text();
    assert.deepEqual(locs(xml), ['https://track.example/fr/', 'https://track.example/fr/mentions-legales/', 'https://track.example/en/']);
    assert.ok(xml.includes('<loc>https://track.example/fr/mentions-legales/</loc><lastmod>2026-03-04T05:06:07.000Z</lastmod></url>'), 'lone page: no hreflang');
    assert.ok(!xml.includes('build.example'), 'the URL frozen in the build is not used');
    assert.ok(!xml.includes('/404'));
    assert.ok(xml.includes('<loc>https://track.example/en/</loc>'));
    assert.ok(xml.includes('<xhtml:link rel="alternate" hreflang="fr" href="https://track.example/fr/"/>'));
    assert.ok(xml.includes('<xhtml:link rel="alternate" hreflang="en" href="https://track.example/en/"/>'));
    assert.ok(xml.includes('<xhtml:link rel="alternate" hreflang="x-default" href="https://track.example/fr/"/>'));
    assert.equal(lastmods(xml).length, 3);
    for (const d of lastmods(xml)) assert.ok(!Number.isNaN(Date.parse(d)), d);
  } finally {
    s.close();
  }
});

test('sitemap.xml: works without a sitemap in the build (no hreflang except the two home pages), and HEAD has no body', async () => {
  const s = await serve({}, { sitemap: false });
  try {
    const xml = await (await s.get('/sitemap.xml')).text();
    assert.ok(xml.includes('hreflang="en" href="https://t.example/en/"'), 'the two home pages stay paired');
    assert.ok(xml.includes('<loc>https://t.example/fr/mentions-legales/</loc>'));
    assert.ok(!/mentions-legales\/<\/loc><lastmod>[^<]*<\/lastmod><xhtml/.test(xml));
    const head = await s.get('/sitemap.xml', {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'application/xml; charset=utf-8');
    assert.equal(await head.text(), '');
    const robots = await s.get('/robots.txt', {}, 'HEAD');
    assert.equal(robots.status, 200);
  } finally {
    s.close();
  }
});

test('sitemap.xml: an unreadable build sitemap does not fail it; an empty page list gives a valid empty urlset', async () => {
  const s = await serve();
  try {
    writeFileSync(join(s.dir, 'sitemap.xml'), '<urlset><url><loc>https://x/fr/</loc><xhtml:link href="%E0%A4%A"/>');
    const xml = await (await s.get('/sitemap.xml')).text();
    assert.ok(xml.includes('<loc>https://t.example/fr/</loc>'));
    rmSync(join(s.dir, 'fr'), { recursive: true });
    rmSync(join(s.dir, 'en'), { recursive: true });
    const empty = await serve({ cacheMs: 0 });
    rmSync(join(empty.dir, 'fr'), { recursive: true });
    rmSync(join(empty.dir, 'en'), { recursive: true });
    const r = await empty.get('/sitemap.xml');
    empty.close();
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<urlset [^>]*><\/urlset>/);
  } finally {
    s.close();
  }
});

test('sitemap.xml: a page added after start shows up once the cache has expired, not before', async () => {
  for (const cacheMs of [0, 60_000]) {
    const s = await serve({ cacheMs });
    try {
      mkdirSync(join(s.dir, 'en', 'pricing'), { recursive: true });
      writeFileSync(join(s.dir, 'en', 'pricing', 'index.html'), 'p');
      const has = (await (await s.get('/sitemap.xml')).text()).includes('https://t.example/en/pricing/');
      assert.equal(has, cacheMs === 0, `cacheMs=${cacheMs}`);
    } finally {
      s.close();
    }
  }
});

test('sitemap.xml: public URL with a path or trailing slashes, special characters escaped', async () => {
  const s = await serve({ publicUrl: 'https://t.example/base//', cacheMs: 0 });
  try {
    mkdirSync(join(s.dir, 'fr', "a&b'c d"), { recursive: true });
    writeFileSync(join(s.dir, 'fr', "a&b'c d", 'index.html'), 'p');
    const xml = await (await s.get('/sitemap.xml')).text();
    assert.ok(xml.includes('<loc>https://t.example/base/fr/</loc>'));
    assert.ok(xml.includes('<loc>https://t.example/base/fr/a%26b&apos;c%20d/</loc>'), xml);
    assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml), 'every & is escaped');
    const robots = await (await s.get('/robots.txt')).text();
    assert.ok(robots.endsWith('Sitemap: https://t.example/base/sitemap.xml\n'));
  } finally {
    s.close();
  }
});

test('robots.txt: the build rules with the Sitemap line of the instance', async () => {
  const s = await serve({ publicUrl: 'https://track.example' });
  try {
    const r = await s.get('/robots.txt');
    assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(await r.text(), 'User-agent: *\nAllow: /\n\nSitemap: https://track.example/sitemap.xml\n');
    // No Sitemap line, several, odd case, CRLF, or an empty file: always exactly one at the end.
    for (const body of ['User-agent: *\r\nDisallow: /x\r\nSITEMAP: https://a/s.xml\r\nsitemap : https://b/s.xml\r\n', 'User-agent: *', '']) {
      writeFileSync(join(s.dir, 'robots.txt'), body);
      const out = await (await s.get('/robots.txt')).text();
      assert.equal(out.match(/sitemap:/gi)?.length, 1, JSON.stringify(body));
      assert.ok(out.endsWith('Sitemap: https://track.example/sitemap.xml\n'));
      assert.ok(!out.includes('https://a/') && !out.includes('https://b/'));
    }
    rmSync(join(s.dir, 'robots.txt'));
    assert.match(await (await s.get('/robots.txt')).text(), /^User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/track\.example\/sitemap\.xml\n$/);
  } finally {
    s.close();
  }
});

test('/llms.txt: lists the same pages as the sitemap, on the instance URL, with their titles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-llms-'));
  mkdirSync(join(dir, 'fr', 'guide'), { recursive: true });
  mkdirSync(join(dir, 'fr', '404'), { recursive: true });
  writeFileSync(join(dir, 'fr', 'index.html'), '<html><head><title>Accueil &amp; replays</title></head></html>');
  writeFileSync(join(dir, 'fr', 'guide', 'index.html'), '<title>L&#x27;exemption [CNIL]</title>');
  writeFileSync(join(dir, 'fr', '404', 'index.html'), '<title>no</title>');
  const out = siteLinksForLlms(dir, 'https://t.example/');
  assert.match(out, /^\n## About SheepTrack/);
  assert.ok(out.includes('- [Accueil & replays](https://t.example/fr/)'));
  assert.ok(out.includes("- [L'exemption  CNIL ](https://t.example/fr/guide/)"));
  assert.ok(!out.includes('404'));
  assert.deepEqual(
    [...out.matchAll(/\((https:[^)]+)\)/g)].map((m) => m[1]),
    listSitePages(dir).map((p) => `https://t.example${p.path}`),
  );
  assert.equal(siteLinksForLlms(undefined, 'https://t.example'), '');
  assert.equal(siteLinksForLlms(join(dir, 'nope'), 'https://t.example'), '');
  rmSync(join(dir, 'fr'), { recursive: true });
  assert.equal(siteLinksForLlms(dir, 'https://t.example'), '');
});

test('sitemap.xml: lastmod comes from the build sitemap, the file time only when it gives no usable date', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-lastmod-'));
  try {
    const mtime = new Date('2026-12-28T10:00:00Z'); // a deploy: every file has the same recent time
    const page = (name: string) => {
      mkdirSync(join(dir, 'fr', name), { recursive: true });
      writeFileSync(join(dir, 'fr', name, 'index.html'), 'x');
      utimesSync(join(dir, 'fr', name, 'index.html'), mtime, mtime);
    };
    const cases: [string, string, string][] = [
      ['full', '<lastmod>2026-03-04T05:06:07.000Z</lastmod>', '2026-03-04T05:06:07.000Z'],
      ['day', '<lastmod>\n 2026-03-04 </lastmod>', '2026-03-04T00:00:00.000Z'],
      ['zone', '<lastmod>2026-03-04T05:06:07+02:00</lastmod>', '2026-03-04T03:06:07.000Z'],
      ['none', '', mtime.toISOString()],
      ['empty', '<lastmod></lastmod>', mtime.toISOString()],
      ['text', '<lastmod>yesterday</lastmod>', mtime.toISOString()],
      ['number', '<lastmod>1</lastmod>', mtime.toISOString()],
      ['month13', '<lastmod>2026-13-40</lastmod>', mtime.toISOString()],
      ['feb30', '<lastmod>2026-02-30</lastmod>', mtime.toISOString()],
      ['feb29', '<lastmod>2028-02-29T00:30:00+02:00</lastmod>', '2028-02-28T22:30:00.000Z'],
      ["l'été", '<lastmod>2026-01-02</lastmod>', '2026-01-02T00:00:00.000Z'],
    ];
    for (const [name] of cases) page(name);
    page('absent');
    // The date belongs to its <loc>, not to the other language named in the same block; the domain of the build does not matter.
    const url = (name: string, lastmod: string) => `<url>\n<loc>https://build.example/fr/${encodeURIComponent(name).replace(/'/g, '&#39;')}/</loc>\n<xhtml:link rel="alternate" hreflang="fr" href="https://build.example/fr/absent/" />\n${lastmod}\n</url>`;
    writeFileSync(join(dir, 'sitemap.xml'), `<urlset>${cases.map(([name, tag]) => url(name, tag)).join('')}<url><loc>https://build.example/fr/gone/</loc><lastmod>2026-01-01</lastmod></url></urlset>`);
    const got = Object.fromEntries(listSitePages(dir).map((p) => [p.path, p.lastmod.toISOString()]));
    assert.deepEqual(got, Object.fromEntries([...cases.map(([name, , want]) => [`/fr/${name}/`, want]), ['/fr/absent/', mtime.toISOString()]]));
    rmSync(join(dir, 'sitemap.xml'));
    assert.ok(listSitePages(dir).every((p) => p.lastmod.getTime() === mtime.getTime()), 'no build sitemap: file times');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('/llms.txt: a page added after start is listed once the cache has expired, not before', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-llms-cache-'));
  try {
    mkdirSync(join(dir, 'fr'));
    writeFileSync(join(dir, 'fr', 'index.html'), '<title>Accueil</title>');
    const fresh = cachedSiteLinks(dir, 'https://t.example', 0);
    const kept = cachedSiteLinks(dir, 'https://t.example');
    mkdirSync(join(dir, 'fr', 'tarifs'));
    writeFileSync(join(dir, 'fr', 'tarifs', 'index.html'), '<title>Tarifs</title>');
    assert.ok(fresh().includes('- [Tarifs](https://t.example/fr/tarifs/)'));
    assert.ok(kept().includes('[Accueil]') && !kept().includes('Tarifs'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonicalPath: one hop, stays on the instance, and is stable', () => {
  const moves: [string, string][] = [
    ['/FR', '/fr/'], ['/fr', '/fr/'], ['/FR/', '/fr/'], ['/En/', '/en/'], ['/fr/index.html', '/fr/'], ['/FR/index.html', '/fr/'], ['/fr/index%2Ehtml', '/fr/'],
    ['/FR/tarifs/index.html', '/fr/tarifs/'], ['/fr//tarifs///', '/fr/tarifs/'], ['/fr//evil.example/index.html', '/fr/evil.example/'], ['/FR//evil.example', '/fr/evil.example'],
    ['/FR/\\evil.example', '/fr/\\evil.example'], ['/FR/a%26b/', '/fr/a%26b/'], ['/fr/index.html/index.html', '/fr/index.html/'], ['/index.html', '/'], ['/INDEX.html', '/'],
  ];
  for (const [from, to] of moves) {
    assert.equal(canonicalPath(from), to, from);
    assert.equal(canonicalPath(to), undefined, `${to} is final`);
    assert.match(to, /^\/($|(fr|en)\/)/, from);
  }
  for (const path of ['/', '/fr/', '/fr/tarifs/', '/fr/tarifs', '/french', '/FRENCH/index.html', '/login', '/_site/index.html', '//evil.example/index.html', '//FR/', '/FR/../robots.txt', '/FR/%2e%2e/x', '/FR/%', '/fr/index.html/', '/fr/index.htm']) {
    assert.equal(canonicalPath(path), undefined, path);
  }
});

test('front office: /FR/ and /index.html addresses are 301s to the page, with their query; other hosts and methods are left alone', async () => {
  const s = await serve({ skipHost: 'player.example' });
  try {
    for (const [from, to] of [
      ['/FR/', '/fr/'], ['/fr/index.html', '/fr/'], ['/EN/index.html?utm_source=a&b=%2F?c', '/en/?utm_source=a&b=%2F?c'], ['/FR/mentions-legales/index.html', '/fr/mentions-legales/'],
      ['/fr?next=//evil.example', '/fr/?next=//evil.example'], ['/index.html', '/'],
      ['/FR/mentions-legales', '/fr/mentions-legales/'], ['/fr//mentions%2Dlegales?a=1', '/fr/mentions%2Dlegales/?a=1'], ['/FR/nope', '/fr/nope'], ['/FR/robots.txt', '/fr/robots.txt'],
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const r = await s.get(from, {}, method);
        assert.equal(r.status, 301, from);
        assert.equal(r.headers.get('location'), to, from);
      }
    }
    assert.equal((await s.get('/fr/mentions-legales/')).status, 200);
    const evil = await s.get('//evil.example/index.html');
    assert.equal(evil.headers.get('location'), null);
    assert.equal((await s.get('/FR/../robots.txt')).status, 404);
    for (const range of ['bytes=0-1', 'bytes=999999-']) assert.equal((await s.get('/fr/nope/', { range })).status, 404, range);
    // Encoded slashes and dots: express.static redirects too, the two must not send a visitor round in circles.
    for (const [from, status] of [['/fr/mentions-legales%2F', 200], ['/FR/mentions-legales%2F', 200], ['/fr/mentions-legales/%2e', 200], ['/FR//%5Cevil.example', 404], ['/FR/%2Fevil.example', 404]] as const) {
      let path = from as string;
      let r = await s.get(path);
      for (let hops = 0; r.status === 301 && hops < 2; hops++) {
        path = r.headers.get('location') ?? '';
        assert.match(path, /^\/fr\//, from);
        r = await s.get(path);
      }
      assert.equal(r.status, status, `${from} ends at ${path}`);
    }
    assert.equal(await (await s.get('/FR/index.html', { host: 'player.example.' })).text(), 'dashboard /FR/index.html');
    assert.equal(await (await s.get('/FR/', {}, 'POST')).text(), 'dashboard /FR/');
    assert.equal(await (await s.get('/FR/index.html', { host: 'player.example' })).text(), 'dashboard /FR/index.html');
  } finally {
    s.close();
  }
});
