import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { compressible } from './core/compress.js';
import { normalizeHost } from './modules/custom-hosts.js';

/**
 * First path segment of every dashboard route (apps/dashboard/src/app/app.routes.ts; dashboard-shell.test.ts checks that both lists match).
 * Any other address still gets the dashboard page, which shows its own "not found" screen, but with status 404: search engines
 * reported such addresses as soft 404s. A route missing here therefore keeps working in the browser.
 */
export const DASHBOARD_ROUTES: ReadonlySet<string> = new Set([
  'login', 'signup', 'verify-email', 'unavailable', '2fa', 'invitation', 'invitations', 'share', 'legal',
  'trends', 'overview', 'sessions', 'events', 'funnels', 'retention', 'paths', 'cohorts', 'heatmaps', 'flags', 'experiments', 'consent',
  'errors', 'dashboards', 'alerts', 'settings', 'organization', 'account', 'help', 'projects', 'admin',
]);

/** True when the dashboard has a page for this path, going by its first segment (Angular compares it decoded and with its case). */
export function isDashboardRoute(path: string): boolean {
  if (path === '/') return true;
  try {
    return DASHBOARD_ROUTES.has(decodeURIComponent(/^\/([^/;]*)/.exec(path)?.[1] ?? ''));
  } catch {
    return false; // a bad percent escape
  }
}

/** Keeps a response out of search results. Not done in robots.txt: a crawler that may not fetch a page never sees that it is noindex. */
export function noindex(res: Response): void {
  res.setHeader('X-Robots-Tag', 'noindex');
}

/** Everything on this host is noindex: the replay player's (PLAYER_ORIGIN) serves the same application as the main one. */
export function noindexHost(host: string) {
  const name = normalizeHost(host);
  return (req: Request, res: Response, next: NextFunction) => {
    if (normalizeHost(req.hostname) === name) noindex(res);
    next();
  };
}

/** Paths answered by the server itself, never by the dashboard page. */
const SERVER_PATHS = /^\/(api|i|player|sdk|mcp|scim)(\/|$)|^\/(healthz|readyz|metrics|llms\.txt)$/;

/** The dashboard's files, then its index.html for every other address that a browser opens. */
export function dashboardShell(dir: string): Router {
  const router = express.Router();
  router.use(express.static(dir, {
    index: false,
    setHeaders: (res: Response, file) => {
      compressible(res);
      if (file.endsWith('.html')) noindex(res);
    },
  }));
  router.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || SERVER_PATHS.test(req.path) || !req.accepts('html')) return next();
    compressible(res);
    noindex(res);
    if (!isDashboardRoute(req.path)) res.status(404);
    // With a root, a dot folder above it (an install under ~/.local, say) does not turn into a 404. No byte ranges: a 206 would replace the 404.
    res.sendFile('index.html', { root: dir, acceptRanges: false });
  });
  return router;
}
