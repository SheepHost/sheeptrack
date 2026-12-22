// People outside the organization as report recipients (#198): what an address may look like, the confirmation token, and the limits
// that keep this from being a way to mail strangers.
import { randomBytes } from 'node:crypto';
import { CAPABILITIES, type Restriction } from '@sheeptrack/server/auth/capabilities.js';
import { sha256 } from '@sheeptrack/server/core/crypto.js';

export const MAX_EXTERNAL_PER_SCHEDULE = 10;
export const MAX_EXTERNAL_PER_ORG = 50;
/** Confirmation mails an organization may send in 24 hours, all addresses together. */
export const INVITES_PER_ORG_PER_DAY = 30;
/** Confirmation mails one address may get from one organization in 7 days (first one and resends, whatever the schedule). */
export const INVITES_PER_ADDRESS_PER_WEEK = 3;
/** Wait before the confirmation mail of an address can be sent again. */
export const RESEND_GAP_MS = 60 * 60_000;
export const CONFIRM_TTL_MS = 7 * 86_400_000;
export const KEEP_INVITES_MS = 30 * 86_400_000;

/**
 * The narrowest view: an external recipient has no role, so their report is built as for a member whose custom role removed every
 * capability (no breakdown, property filter or cohort that names people). Never null, never the server's rights.
 */
/**
 * Widget types an outside recipient may get, on top of the restriction: their rows are figures and the names of events or steps the
 * organization chose. Paths, correlations and attribution list page addresses, property values or campaign names, which can carry an
 * id or an e-mail, so they are left out; web analytics goes without its lists of pages and sources (see `forOutside`).
 */
export const EXTERNAL_WIDGET_TYPES: ReadonlySet<string> = new Set(['trends', 'funnel', 'retention', 'lifecycle', 'stickiness', 'web']);

export const EXTERNAL_RESTRICTION: Restriction = { roleId: 'external', name: 'Recipient outside the organization', baseRole: 'viewer', removed: [...CAPABILITIES] };

// One plain address and nothing else: no display name, no comment, no quotes, no comma or semicolon (a second recipient), no space or
// control character (a header line), no angle bracket. ASCII only: an internationalized address is refused rather than guessed at.
const LOCAL = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9_%+-])?$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A name someone in the organization wrote (their name, the organization's, the dashboard's), for a mail to a person who has not agreed
 * to anything yet. A colon followed by slashes becomes a space (one pass, which cannot form a new one), and every dot between two letters
 * or digits becomes a one-dot leader, so no mail client turns it into a link. "Acme Inc." stays as it is; "evil.example/login",
 * "https://x.y" or "http:http:////3639551848" cannot be clicked.
 */
export const unlinked = (s: string): string => s.replace(/:[\\/]+/g, ' ').replace(/(?<=[\p{L}\p{N}])\.(?=[\p{L}\p{N}])/gu, '\u2024');

/** The address in lower case, or null when it is not a single plain address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 254 || s.split('@').length !== 2) return null;
  const [local, domain] = s.split('@');
  if (!LOCAL.test(local) || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z]{2,63}$/.test(labels.at(-1)!)) return null;
  return s;
}

/**
 * Confirmation token: the organization and the recipient in clear (the public route has no tenant and the tables have row security), then
 * 32 random bytes. Only its sha256 is stored. Single purpose: it confirms one pending address and nothing else.
 */
export function confirmToken(orgId: string, recipientId: string): { token: string; hash: string } {
  const token = `c1.${orgId.replaceAll('-', '')}.${recipientId.replaceAll('-', '')}.${randomBytes(32).toString('base64url')}`;
  return { token, hash: sha256(token) };
}

const hexToUuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

/** The ids a confirmation token names, with the hash to look it up by; null for anything that is not shaped like one. */
export function readConfirmToken(token: unknown): { orgId: string; recipientId: string; hash: string } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const m = /^c1\.([0-9a-f]{32})\.([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return null;
  return { orgId: hexToUuid(m[1]), recipientId: hexToUuid(m[2]), hash: sha256(token) };
}

/** What the dashboard shows for an external recipient. */
export type ExternalState = 'pending' | 'expired' | 'confirmed' | 'unsubscribed';
export function externalState(r: { state: string; tokenExpiresAt: Date | null }, now = new Date()): ExternalState {
  if (r.state === 'pending') return r.tokenExpiresAt && r.tokenExpiresAt > now ? 'pending' : 'expired';
  return r.state === 'confirmed' ? 'confirmed' : 'unsubscribed';
}
