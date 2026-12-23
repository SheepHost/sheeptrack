// Unsubscribe link of a report: a signed token naming the schedule, the recipient and the organization, so the link works without being signed in
// and a link cannot be edited into someone else's. No expiry on purpose: an old mail must still be able to stop the reports.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '@sheeptrack/server/config.js';

const VERSION = 'u1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_VERSION = 'x1';
export interface UnsubscribeClaims { orgId: string; scheduleId: string; userId: string }
/** Unsubscribe link of someone outside the organization: names their recipient row, not a user. */
export interface ExternalUnsubscribeClaims { orgId: string; scheduleId: string; recipientId: string }

/** A key of its own, derived from the instance secret: a signature made here cannot be replayed as a session or another kind of token. */
const key = () => createHmac('sha256', config.jwtSecret).update('sheeptrack.report-unsubscribe.v1').digest();
const sign = (payload: string) => createHmac('sha256', key()).update(payload).digest('base64url');

export function signUnsubscribe(c: UnsubscribeClaims): string {
  const payload = `${VERSION}.${c.orgId}.${c.scheduleId}.${c.userId}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

export function signExternalUnsubscribe(c: ExternalUnsubscribeClaims): string {
  const payload = `${EXTERNAL_VERSION}.${c.orgId}.${c.scheduleId}.${c.recipientId}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

/** The three ids of a token this instance signed, with its version; `null` for anything else (wrong signature, malformed, truncated). */
function verified(token: unknown): { version: string; ids: [string, string, string] } | null {
  if (typeof token !== 'string' || token.length > 400) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const payload = Buffer.from(body, 'base64url').toString('utf8');
  const given = Buffer.from(mac, 'base64url'), want = Buffer.from(sign(payload), 'base64url');
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const [version, a, b, c, ...rest] = payload.split('.');
  if (rest.length || ![a, b, c].every((x) => UUID.test(x ?? ''))) return null;
  return { version, ids: [a.toLowerCase(), b.toLowerCase(), c.toLowerCase()] };
}

/** The claims of a member's token that this instance signed, `null` for anything else (wrong signature, malformed, truncated, other version). */
export function verifyUnsubscribe(token: unknown): UnsubscribeClaims | null {
  const v = verified(token);
  if (v?.version !== VERSION) return null;
  const [orgId, scheduleId, userId] = v.ids;
  return { orgId, scheduleId, userId };
}

/** Same for the token of an external recipient: a member's token is never read as one, nor the other way round. */
export function verifyExternalUnsubscribe(token: unknown): ExternalUnsubscribeClaims | null {
  const v = verified(token);
  if (v?.version !== EXTERNAL_VERSION) return null;
  const [orgId, scheduleId, recipientId] = v.ids;
  return { orgId, scheduleId, recipientId };
}
