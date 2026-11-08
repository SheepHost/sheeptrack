// Pure live-feed helpers (unit-tested in live.test.ts).
import type { Request } from 'express';
import { SESSION_COOKIE } from '../auth/auth.service.js';
import type { Principal } from '../core/tenant-context.js';

/** When the credentials of a stream stop being valid: session JWT exp, support grant end; API keys never expire. */
export function credentialsExpiry(req: Pick<Request, 'cookies'>, p: Principal): number {
  let exp = p.support?.expiresAt ?? Infinity;
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (p.kind === 'user' && typeof token === 'string') {
    try {
      exp = Math.min(exp, JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()).exp * 1000 || Infinity);
    } catch { /* signature and exp already verified by AuthService.authenticate */ }
  }
  return exp;
}
