import type { NextFunction, Request, Response } from 'express';

export interface SecurityHeaderOptions {
  /** PUBLIC_URL is https: the instance is served over TLS, so browsers are told to keep using it. */
  https: boolean;
}

/** Features no SheepTrack page uses; denied everywhere (a page that embeds the player cannot hand them on either). */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()';
/** Default policy of every response: no embedding by other sites, no plugins, no injected <base>. /player and /api/docs-style pages may replace it. */
export const BASE_CSP = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";
export const HSTS = 'max-age=15552000'; // 180 days, no includeSubDomains: other hosts of the domain are not ours to decide

/** Headers set on every response of the app (API, dashboard, front office, player, SDK). */
export function securityHeaders({ https }: SecurityHeaderOptions) {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', BASE_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    if (https) res.setHeader('Strict-Transport-Security', HSTS);
    next();
  };
}
