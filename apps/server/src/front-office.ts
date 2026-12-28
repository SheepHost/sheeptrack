import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_COOKIE } from './auth/auth.service.js';
import { compressible } from './core/compress.js';
import { normalizeHost } from './modules/custom-hosts.js';

/** Languages of the marketing site, in the order used when the browser names neither. */
export const SITE_LOCALES = ['fr', 'en'] as const;

/**
 * Files a site build must hold to be plugged in with FRONT_OFFICE=true and SITE_DIR
 * (the static export of the separate sheeptrack-site repository):
 *   fr/ and en/ (pages, each with an index.html), 404.html, _next/ (hashed bundles), _site/ (images), robots.txt.
 *
 * /sitemap.xml and /robots.txt are NOT served as files: they are generated per request from the build and the
 * server's PUBLIC_URL, so the instance can change domain without rebuilding the site.
 *   - sitemap.xml lists every `fr/**\/index.html` and `en/**\/index.html` of the build (404 pages excluded), with the
 *     `lastmod` of the page in the build's own sitemap.xml (the file's modification time, which every deploy changes,
 *     only when it has none). The hreflang pairs between the fr and en versions of a page come from there too.
 *     That file is optional: without it, or when it is unreadable, entries are listed without hreflang rather than
 *     failing; only the two home pages are paired.
 *   - robots.txt is the build's, with its `Sitemap:` lines replaced by one pointing at PUBLIC_URL.
 *   - The page list is cached for `cacheMs` (60 s): a page added to SITE_DIR shows up within a minute, no restart.
 */
export const SITE_FILES = ['fr/index.html', 'en/index.html', '404.html', 'robots.txt'] as const;

/**
 * Serves the marketing site next to the dashboard. Only its own prefixes are served, so it never shadows
 * a dashboard route (/login, /overview…). `/` stays the dashboard for a signed-in browser; anyone else
 * is sent to the site in their language.
 * `skipHost`: a host the site is never served on, such as the replay player's (PLAYER_ORIGIN), which only isolates /player.
 * `publicUrl`: the instance's PUBLIC_URL, used in the generated sitemap.xml and robots.txt.
 * `cacheMs`: how long the page list behind sitemap.xml is kept (see SITE_FILES).
 */
export function frontOffice(
  dir: string | undefined,
  { skipHost, publicUrl, cacheMs = 60_000 }: { skipHost?: string; publicUrl: string; cacheMs?: number },
): Router {
  if (!dir) throw new Error('FRONT_OFFICE=true needs SITE_DIR: the folder of the site build (see SITE_FILES in front-office.ts)');
  for (const file of SITE_FILES) {
    if (!existsSync(join(dir, file))) throw new Error(`FRONT_OFFICE=true but ${join(dir, file)} is missing: SITE_DIR must hold a site build`);
  }
  // `root` rather than an absolute path: send refuses absolute paths that cross a dot-folder.
  const notFound = (_req: Request, res: Response) => {
    compressible(res);
    res.status(404).sendFile('404.html', { root: dir, acceptRanges: false }); // a byte range would turn the 404 into a 206
  };
  const getOnly = (handler: (req: Request, res: Response) => void) => (req: Request, res: Response, next: NextFunction) =>
    req.method === 'GET' || req.method === 'HEAD' ? handler(req, res) : next();
  const router = express.Router();
  const skip = skipHost && normalizeHost(skipHost);
  if (skip) router.use((req: Request, _res: Response, next: NextFunction) => next(normalizeHost(req.hostname) === skip ? 'router' : undefined));

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Vary', 'Cookie, Accept-Language');
    if (req.cookies?.[SESSION_COOKIE]) return next(); // the dashboard SPA, as without the site
    const lang = req.acceptsLanguages(...SITE_LOCALES) || SITE_LOCALES[0];
    res.setHeader('Cache-Control', 'private, no-store');
    res.redirect(302, `/${lang}/`);
  });

  const pages = cached(cacheMs, () => listSitePages(dir));
  // One address per page: /FR/ and /fr/index.html would otherwise serve the same page as /fr/.
  router.use((req: Request, res: Response, next: NextFunction) => {
    const to = req.method === 'GET' || req.method === 'HEAD' ? canonicalPath(req.path) : undefined;
    if (!to) return next();
    // /FR/tarifs: straight to /fr/tarifs/, without a second hop for the slash.
    const target = !to.endsWith('/') && pages().some((p) => p.path === `${decodeURIComponent(to)}/`) ? `${to}/` : to;
    const query = req.originalUrl.indexOf('?');
    res.redirect(301, query < 0 ? target : target + req.originalUrl.slice(query));
  });
  for (const lang of SITE_LOCALES) {
    router.use(`/${lang}`, express.static(join(dir, lang), { maxAge: '10m', setHeaders: compressible }), getOnly(notFound));
  }
  // Hashed bundles never change; images and icons may. A missing file is a plain 404, not the dashboard.
  const plain404 = getOnly((_req, res) => res.status(404).type('text/plain').send('Not found'));
  router.use('/_next', express.static(join(dir, '_next'), { maxAge: '1y', immutable: true, setHeaders: compressible }), plain404);
  router.use('/_site', express.static(join(dir, '_site'), { maxAge: '1d', setHeaders: compressible }), plain404);
  router.get('/sitemap.xml', (_req: Request, res: Response) => {
    compressible(res);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(sitemapXml(pages(), publicUrl));
  });
  router.get('/robots.txt', (_req: Request, res: Response) => {
    compressible(res);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(robotsTxt(dir, publicUrl));
  });
  return router;
}

/**
 * Where a second address of a site page redirects to, or undefined when the path is already the canonical one or is not the site's:
 * lower-case language, no `index.html`, no repeated slash. The result is `/` or starts with `/fr/` or `/en/`, so it never leaves the
 * instance, and applying it twice changes nothing, so it never loops.
 */
export function canonicalPath(path: string): string | undefined {
  if (path.toLowerCase() === '/index.html') return '/';
  const [, first, ...rest] = path.split('/');
  const lang = SITE_LOCALES.find((l) => l === first?.toLowerCase());
  if (!lang) return undefined;
  let last = rest.at(-1) ?? '';
  try {
    last = decodeURIComponent(last);
    // A path that climbs is no page: left as it is, for the site's 404.
    if (rest.some((s) => /^\.\.?$/.test(decodeURIComponent(s)))) return undefined;
  } catch {
    return undefined; // a bad percent escape
  }
  const folder = rest.length === 0 || last === '' || last === 'index.html';
  const segments = (folder ? rest.slice(0, -1) : rest).filter(Boolean);
  const to = `/${[lang, ...segments].join('/')}${folder ? '/' : ''}`;
  return to === path ? undefined : to;
}

export interface SitePage {
  /** URL path as on disk, such as `/fr/` or `/en/pricing/` (not percent-encoded). */
  path: string;
  /** `<lastmod>` of the page in the build's sitemap.xml, else the modification time of its index.html. */
  lastmod: Date;
  /** The same page in each language it exists in (always includes this page itself when there is more than one). */
  alternates: Partial<Record<(typeof SITE_LOCALES)[number], string>>;
}

const MAX_PAGES = 5000;
const MAX_DEPTH = 6;

/** Every `<lang>/**\/index.html` of the build, 404 pages excluded, fr before en then by path. Empty when the build is unreadable. */
export function listSitePages(dir: string): SitePage[] {
  const pages: SitePage[] = [];
  const { groups: pairs, lastmods } = readBuildSitemap(dir);
  const walk = (lang: string, segments: string[]) => {
    if (pages.length >= MAX_PAGES) return;
    const folder = join(dir, lang, ...segments);
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === 'index.html' && e.isFile())) {
      try {
        const path = `/${[lang, ...segments].join('/')}/`;
        pages.push({ path, lastmod: lastmods.get(path) ?? statSync(join(folder, 'index.html')).mtime, alternates: {} });
      } catch {
        /* removed while scanning: skip it */
      }
    }
    if (segments.length >= MAX_DEPTH) return;
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // Real folders only (no symlink out of the build); `_x` and `.x` are build internals; `404` is the error page.
      if (e.isDirectory() && !/^[_.]/.test(e.name) && e.name !== '404') walk(lang, [...segments, e.name]);
    }
  };
  for (const lang of SITE_LOCALES) walk(lang, []);

  const known = new Set(pages.map((p) => p.path));
  const byPath = new Map<string, SitePage>(pages.map((p) => [p.path, p]));
  const link = (a: string, b: string) => {
    const page = byPath.get(a);
    const lang = langOf(b);
    if (page && lang && known.has(b)) page.alternates[lang] = b;
  };
  for (const group of [...pairs, SITE_LOCALES.map((l) => `/${l}/`)]) {
    for (const a of group) for (const b of group) link(a, b);
  }
  for (const p of pages) {
    const own = langOf(p.path);
    if (own) p.alternates[own] = p.path;
    if (Object.keys(p.alternates).length < 2) p.alternates = {}; // a page alone in its language has nothing to alternate with
  }
  return pages;
}

const langOf = (path: string) => SITE_LOCALES.find((l) => path.startsWith(`/${l}/`));

/**
 * The language groups of the build's own sitemap.xml: for each `<url>`, its `<loc>` and its `xhtml:link` hrefs,
 * as decoded paths; and the date of each `<loc>`. Missing or unreadable file: neither (the entries are then listed without
 * hreflang, dated by their file).
 */
function readBuildSitemap(dir: string): { groups: string[][]; lastmods: Map<string, Date> } {
  try {
    const xml = readFileSync(join(dir, 'sitemap.xml'), 'utf8');
    const groups: string[][] = [];
    const lastmods = new Map<string, Date>();
    for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = /<loc>([^<]*)<\/loc>/.exec(block)?.[1];
      const page = loc && decodedPath(decodeEntities(loc.trim()));
      const date = w3cDate(/<lastmod>([^<]*)<\/lastmod>/.exec(block)?.[1]);
      if (page && date) lastmods.set(page, date);
      const hrefs = [loc, ...[...block.matchAll(/<xhtml:link\b[^>]*\bhref="([^"]*)"/g)].map((m) => m[1])];
      const paths = hrefs.flatMap((h) => {
        const path = h && decodedPath(decodeEntities(h));
        return path ? [path] : [];
      });
      if (paths.length) groups.push(paths);
    }
    return { groups, lastmods };
  } catch {
    return { groups: [], lastmods: new Map() };
  }
}

/** A sitemap date (`2026-12-01` or a full timestamp), or undefined: Date.parse alone also accepts texts such as "1", and reads February 30 as March 2. */
function w3cDate(text: string | undefined): Date | undefined {
  const s = text?.trim() ?? '';
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(s) ?? [];
  if (!day || Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()) return undefined;
  const date = new Date(s);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function decodedPath(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    return path.endsWith('/') ? path : `${path}/`;
  } catch {
    return undefined; // a bad percent escape
  }
}

/** `compute`, run again when its last value is older than `ms`; also run once now so a broken build shows at startup. */
function cached<T>(ms: number, compute: () => T): () => T {
  let at = Date.now();
  let value = compute();
  return () => {
    if (Date.now() - at >= ms) {
      value = compute();
      at = Date.now();
    }
    return value;
  };
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/** The public URL without trailing slashes; a path in it is kept (`https://x.example/app`). */
const baseOf = (publicUrl: string) => publicUrl.replace(/\/+$/, '');
const pageUrl = (publicUrl: string, path: string) => baseOf(publicUrl) + path.split('/').map(encodeURIComponent).join('/');

export function sitemapXml(pages: SitePage[], publicUrl: string): string {
  const entries = pages.map((p) => {
    const alts = Object.entries(p.alternates);
    const links = alts.length
      ? [...alts.map(([lang, path]) => [lang, path]), ['x-default', p.alternates[SITE_LOCALES[0]] ?? alts[0][1]]]
          .map(([lang, path]) => `<xhtml:link rel="alternate" hreflang="${lang}" href="${xmlEscape(pageUrl(publicUrl, path))}"/>`)
          .join('')
      : '';
    return `<url><loc>${xmlEscape(pageUrl(publicUrl, p.path))}</loc><lastmod>${p.lastmod.toISOString()}</lastmod>${links}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${entries.join('')}</urlset>\n`;
}

/** The build's robots.txt with its `Sitemap:` lines replaced by the instance's own. */
export function robotsTxt(dir: string, publicUrl: string): string {
  let body = 'User-agent: *\nAllow: /\n';
  try {
    body = readFileSync(join(dir, 'robots.txt'), 'utf8');
  } catch {
    /* the default above */
  }
  const kept = body.split(/\r?\n/).filter((l) => !/^\s*sitemap\s*:/i.test(l));
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  return `${kept.join('\n')}${kept.length ? '\n\n' : ''}Sitemap: ${baseOf(publicUrl)}/sitemap.xml\n`;
}

/**
 * The site pages (the same list as the generated sitemap.xml, on `publicUrl`), with the <title> of each page,
 * as a markdown section for /llms.txt. Empty when the build cannot be read: /llms.txt stays the install guide it was.
 */
export function siteLinksForLlms(dir: string | undefined, publicUrl: string): string {
  if (!dir) return '';
  try {
    const lines = listSitePages(dir).map((p) => {
      let title: string | undefined;
      try {
        title = /<title>([^<]*)<\/title>/.exec(readFileSync(join(dir, p.path, 'index.html'), 'utf8'))?.[1];
      } catch {
        /* the path is the title */
      }
      return `- [${decodeEntities(title ?? p.path).replace(/[[\]\r\n]+/g, ' ')}](${pageUrl(publicUrl, p.path)})`;
    });
    return lines.length ? `\n## About SheepTrack (marketing site, French and English)\n\n${lines.join('\n')}\n` : '';
  } catch {
    return '';
  }
}

/** siteLinksForLlms(), kept for `ms` like the page list of sitemap.xml: a page added to the build is listed without a restart. */
export const cachedSiteLinks = (dir: string | undefined, publicUrl: string, ms = 60_000): (() => string) => cached(ms, () => siteLinksForLlms(dir, publicUrl));

const decodeEntities = (s: string) =>
  s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
