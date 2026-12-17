import type { NextFunction, Request, Response } from 'express';
import { trimEndChar } from '../core/trim.js';

/**
 * What the core knows of customer tracking domains (paid module `custom_domain`, in ee/). The host middleware of app.ts asks this token
 * for the Host of every request; nothing provides it in the community edition, so every host then serves the whole application as before.
 */
export const CUSTOM_HOSTS = Symbol.for('sheeptrack.custom-hosts');

/** A host name a customer pointed at the instance, as the host routing sees it. */
export interface CustomHostEntry {
  id: string;
  hostname: string;
  orgId: string;
  /** null: a removed domain (or its project was deleted). The host stays closed (404) while the proxy may still route it. */
  projectId: string | null;
  /** When the organization was first seen without the module (null = it has it). */
  moduleLostAt: Date | null;
}

export interface CustomHosts {
  /** Synchronous, from memory: called for every request whose Host is not the instance's own. Normalized host name in. */
  lookup(hostname: string): CustomHostEntry | undefined;
  /** False until the host index has loaded once: customer hosts must not serve the whole application meanwhile. */
  ready(): boolean;
  /** The active custom host of a project (https://stats.example.com), if any and still usable: the install snippet points the SDK there. */
  activeHostFor(projectId: string): Promise<string | null>;
}

/** Days a domain keeps working after its organization lost the module. Ingestion on it then answers 402 `module_required`. */
export const CUSTOM_DOMAIN_GRACE_DAYS = 30;

export function graceOver(e: Pick<CustomHostEntry, 'moduleLostAt'>, now = Date.now()): boolean {
  return !!e.moduleLostAt && now - e.moduleLostAt.getTime() > CUSTOM_DOMAIN_GRACE_DAYS * 86_400_000;
}

/** What normalizeHost returns for a Host header that is no host name: never a customer host, and the middleware answers 404 to it. */
export const INVALID_HOST = '#invalid';

/** Lower case, no port, no trailing dot, no IPv6 brackets. Empty for a missing header, INVALID_HOST for one that is no host name. */
export function normalizeHost(raw: string | undefined): string {
  if (!raw) return '';
  let h = raw.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 1 && /^[0-9a-f:.]+$/.test(h.slice(1, end)) ? h.slice(1, end) : INVALID_HOST; // IPv6 literal: never a custom host
  }
  if (/^[0-9a-f:]+$/.test(h) && (h.match(/:/g)?.length ?? 0) > 1) return h; // bare IPv6
  const colon = h.lastIndexOf(':');
  if (colon >= 0) h = h.slice(0, colon); // whatever follows (a port, or garbage the proxy ignored too)
  h = trimEndChar(h, '.');
  return h.length > 0 && h.length <= 253 && /^[a-z0-9._-]+$/.test(h) ? h : INVALID_HOST;
}

/** A name that could be a customer's (has a dot, not an IP address): loopback, IPs and single-label service names stay open for health checks. */
const PUBLIC_NAME = (h: string) => h.includes('.') && !/^[0-9.]+$/.test(h) && !h.includes(':');

/** Path served on a custom host so the instance can prove end to end (DNS, proxy, certificate) that a host reaches it. */
export const DOMAIN_CHECK_PATH = '/.well-known/sheeptrack-domain';

/** Everything a customer domain serves: ingestion and the SDK files (the script loads its lazy chunks from the same folder). */
const ALLOWED = /^\/(i\/v1|sdk)(\/|$)/;

/** What the host middleware found, for the ingestion service (bound project, grace period). */
const FOUND = Symbol('sheeptrack.custom-host');
export const customHostOf = (req: Request): CustomHostEntry | undefined => (req as unknown as Record<symbol, CustomHostEntry | undefined>)[FOUND];

/**
 * First middleware of the app. On a customer host: only ingestion and the SDK, and the domain check path; everything else (dashboard, /api,
 * /mcp, auth, share links, the player, docs, health and metrics) answers a plain 404, so a customer domain can never show the login page.
 * Cookies are dropped on the way in and never set on the way out: nothing of the dashboard session can live on someone else's domain.
 * `own`: the instance's own host names (PUBLIC_URL, PLAYER_ORIGIN, the CNAME target), never looked up.
 */
export function customHostMiddleware(hosts: CustomHosts, own: readonly string[]) {
  const mine = new Set(own.map((h) => normalizeHost(h)).filter(Boolean));
  return (req: Request, res: Response, next: NextFunction) => {
    const host = normalizeHost(req.headers.host);
    if (!host || mine.has(host)) return next();
    if (host === INVALID_HOST) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    const entry = hosts.lookup(host);
    if (!entry) {
      // Index not loaded yet (database down at startup): a customer host would get the whole application. Closed until it loads.
      if (!hosts.ready() && PUBLIC_NAME(host)) {
        res.status(503).set('Retry-After', '30').type('text/plain').send('Starting');
        return;
      }
      return next();
    }
    (req as unknown as Record<symbol, CustomHostEntry>)[FOUND] = entry;
    delete req.headers.cookie;
    const setHeader = res.setHeader.bind(res);
    res.setHeader = ((name: string, value: unknown) => (name.toLowerCase() === 'set-cookie' ? res : setHeader(name, value as string))) as typeof res.setHeader;
    if (req.path === DOMAIN_CHECK_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ hostname: entry.hostname, id: entry.id });
      return;
    }
    if (entry.projectId && ALLOWED.test(req.path)) return next();
    res.status(404).type('text/plain').send('Not found');
  };
}
