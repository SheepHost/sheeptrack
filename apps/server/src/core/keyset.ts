import { BadRequestException } from '@nestjs/common';
import { UUID_RE } from '../auth/auth.guard.js';
import { isIsoInstant } from './iso.js';

/** Where a page ended: the (ts, id) of its last row. `ts` keeps the microseconds PostgreSQL stores (JavaScript dates stop at the millisecond). */
export interface Keyset { ts: string; id: string }

/** The SQL expression that writes a timestamptz column the way a Keyset holds it. */
export const KEYSET_TS = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Keyset of a JavaScript date (annotations and the like are written from one, so nothing is lost). */
export const keysetOf = (ts: Date, id: string): Keyset => ({ ts: ts.toISOString().replace('Z', '000Z'), id });

export const encodeKeyset = (k: Keyset): string => Buffer.from(JSON.stringify([k.ts, k.id])).toString('base64url');

export function decodeKeyset(cursor: string): Keyset {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v[0]) && isIsoInstant(`${v[0].slice(0, 23)}Z`) && UUID_RE.test(v[1])) {
      const out = { ts: v[0], id: v[1].toLowerCase() };
      if (encodeKeyset(out) === cursor) return out; // canonical form only
    }
  } catch { /* falls through */ }
  throw new BadRequestException('Invalid cursor: pass the X-Next-Cursor value of the previous page as is');
}
