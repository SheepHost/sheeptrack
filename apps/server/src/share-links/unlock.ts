// Proof that someone typed the password of a share link: a signed, short-lived grant the dashboard sends back in a header
// (X-Share-Unlock) with every request of the link, so the password is checked once and never travels in a URL.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { sha256 } from '../core/crypto.js';

const VERSION = 'g1';
/** How long a grant opens the link (never past the link's own expiry). */
export const GRANT_MS = 12 * 3_600_000;
export const UNLOCK_HEADER = 'x-share-unlock';

/** A key of its own, derived from the instance secret: a grant cannot be replayed as a session or another signed token. */
const key = () => createHmac('sha256', config.jwtSecret).update('sheeptrack.share-unlock.v1').digest();
/** Bound to the link and to its password hash: a grant of one link opens no other. */
const mac = (linkId: string, exp: number, passwordHash: string) => createHmac('sha256', key()).update(`${VERSION}.${linkId}.${exp}.${sha256(passwordHash)}`).digest('base64url');

export function signGrant(linkId: string, passwordHash: string, linkExpiresAt: Date | null, now = Date.now()): { grant: string; expiresAt: Date } {
  const exp = Math.min(now + GRANT_MS, linkExpiresAt ? linkExpiresAt.getTime() : Infinity);
  return { grant: `${VERSION}.${exp}.${mac(linkId, exp, passwordHash)}`, expiresAt: new Date(exp) };
}

/** True only for an unexpired grant this instance signed for this very link and password. */
export function verifyGrant(grant: unknown, linkId: string, passwordHash: string, now = Date.now()): boolean {
  if (typeof grant !== 'string' || grant.length > 200) return false;
  const [version, expText, given, extra] = grant.split('.');
  if (version !== VERSION || !expText || !given || extra !== undefined || !/^\d{1,16}$/.test(expText)) return false;
  const exp = Number(expText);
  if (exp <= now) return false;
  const a = Buffer.from(given, 'base64url'), b = Buffer.from(mac(linkId, exp, passwordHash), 'base64url');
  return a.length === b.length && timingSafeEqual(a, b);
}
