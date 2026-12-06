import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_COOKIE } from './auth/auth.service.js';

/** Languages of the marketing site, in the order used when the browser names neither. */
export const SITE_LOCALES = ['fr', 'en'] as const;

/**
 * Files a site build must hold to be plugged in with FRONT_OFFICE=true and SITE_DIR
 * (the static export of the separate sheeptrack-site repository):
 *   fr/ and en/ (pages, each with an index.html), 404.html, _next/ (hashed bundles), _site/ (images), robots.txt, sitemap.xml.
 */
export const SITE_FILES = ['fr/index.html', 'en/index.html', '404.html', 'robots.txt', 'sitemap.xml'] as const;

/**
 * Serves the marketing site next to the dashboard. Only its own prefixes are served, so it never shadows
 * a dashboard route (/login, /overview…). `/` stays the dashboard for a signed-in browser; anyone else
 * is sent to the site in their language.
 * `skipHost`: a host the site is never served on, such as the replay player's (PLAYER_ORIGIN), which only isolates /player.
 */
export function frontOffice(dir: string | undefined, { skipHost }: { skipHost?: string } = {}): Router {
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
  for (const file of ['robots.txt', 'sitemap.xml']) {
    router.get(`/${file}`, (_req: Request, res: Response) => res.sendFile(file, { root: dir, maxAge: '1h' }));
  }
  return router;
}

/**
 * The site pages listed in its sitemap.xml, with the <title> of each page, as a markdown section for /llms.txt.
 * Empty when the build cannot be read: /llms.txt stays the install guide it was.
 */
export function siteLinksForLlms(dir: string | undefined): string {
  if (!dir) return '';
  try {
    const sitemap = readFileSync(join(dir, 'sitemap.xml'), 'utf8');
    const lines = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].flatMap(([, loc]) => {
      const path = URL.canParse(loc) ? new URL(loc).pathname : '';
      if (!/^\/(fr|en)\/([a-z0-9-]+\/)?$/.test(path)) return []; // a bad entry is skipped, not the whole list
      const file = join(dir, path, 'index.html');
      const title = existsSync(file) ? /<title>([^<]*)<\/title>/.exec(readFileSync(file, 'utf8'))?.[1] : undefined;
      return [`- [${decodeEntities(title ?? path)}](${loc})`];
    });
    return lines.length ? `\n## About SheepTrack (marketing site, French and English)\n\n${lines.join('\n')}\n` : '';
  } catch {
    return '';
  }
}

const decodeEntities = (s: string) =>
  s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
