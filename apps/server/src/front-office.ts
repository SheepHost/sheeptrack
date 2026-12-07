import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_COOKIE } from './auth/auth.service.js';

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
 *     real modification time of each file as `lastmod`. The hreflang pairs between the fr and en versions of a page
 *     come from the build's own sitemap.xml (optional: without it, or when it is unreadable, entries are listed
 *     without hreflang rather than failing; only the two home pages are paired).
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
  const notFound = (_req: Request, res: Response) => res.status(404).sendFile('404.html', { root: dir });
  const getOnly = (handler: (req: Request, res: Response) => void) => (req: Request, res: Response, next: NextFunction) =>
    req.method === 'GET' || req.method === 'HEAD' ? handler(req, res) : next();
  const router = express.Router();
  const skip = skipHost?.toLowerCase();
  if (skip) router.use((req: Request, _res: Response, next: NextFunction) => next(req.hostname?.toLowerCase() === skip ? 'router' : undefined));

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Vary', 'Cookie, Accept-Language');
    if (req.cookies?.[SESSION_COOKIE]) return next(); // the dashboard SPA, as without the site
    const lang = req.acceptsLanguages(...SITE_LOCALES) || SITE_LOCALES[0];
    res.setHeader('Cache-Control', 'private, no-store');
    res.redirect(302, `/${lang}/`);
  });

  for (const lang of SITE_LOCALES) {
    router.use(`/${lang}`, express.static(join(dir, lang), { maxAge: '10m' }), getOnly(notFound));
  }
  // Hashed bundles never change; images and icons may. A missing file is a plain 404, not the dashboard.
  const plain404 = getOnly((_req, res) => res.status(404).type('text/plain').send('Not found'));
  router.use('/_next', express.static(join(dir, '_next'), { maxAge: '1y', immutable: true }), plain404);
  router.use('/_site', express.static(join(dir, '_site'), { maxAge: '1d' }), plain404);
  const pages = cachedPages(dir, cacheMs);
  router.get('/sitemap.xml', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(sitemapXml(pages(), publicUrl));
  });
  router.get('/robots.txt', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(robotsTxt(dir, publicUrl));
  });
  return router;
}

export interface SitePage {
  /** URL path as on disk, such as `/fr/` or `/en/pricing/` (not percent-encoded). */
  path: string;
  /** Modification time of the page's index.html. */
  lastmod: Date;
  /** The same page in each language it exists in (always includes this page itself when there is more than one). */
  alternates: Partial<Record<(typeof SITE_LOCALES)[number], string>>;
}

const MAX_PAGES = 5000;
const MAX_DEPTH = 6;

/** Every `<lang>/**\/index.html` of the build, 404 pages excluded, fr before en then by path. Empty when the build is unreadable. */
export function listSitePages(dir: string): SitePage[] {
  const pages: SitePage[] = [];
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
        pages.push({ path, lastmod: statSync(join(folder, 'index.html')).mtime, alternates: {} });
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
  const pairs = readAlternates(dir);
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
 * as decoded paths. Missing or unreadable file: no groups (the entries are then listed without hreflang).
 */
function readAlternates(dir: string): string[][] {
  try {
    const xml = readFileSync(join(dir, 'sitemap.xml'), 'utf8');
    const groups: string[][] = [];
    for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const hrefs = [/<loc>([^<]*)<\/loc>/.exec(block)?.[1], ...[...block.matchAll(/<xhtml:link\b[^>]*\bhref="([^"]*)"/g)].map((m) => m[1])];
      const paths = hrefs.flatMap((h) => {
        const path = h && decodedPath(decodeEntities(h));
        return path ? [path] : [];
      });
      if (paths.length) groups.push(paths);
    }
    return groups;
  } catch {
    return [];
  }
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

/** The page list, rebuilt when older than `ms`; also computed once now so a broken build shows at startup. */
function cachedPages(dir: string, ms: number): () => SitePage[] {
  let at = Date.now();
  let value = listSitePages(dir);
  return () => {
    if (Date.now() - at >= ms) {
      value = listSitePages(dir);
      at = Date.now();
    }
    return value;
  };
}

const xmlEscape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\'', '&apos;');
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

const decodeEntities = (s: string) =>
  s.replace(/&#x27;|&#39;/g, "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
