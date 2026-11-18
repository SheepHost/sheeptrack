import { Prisma } from '../generated/prisma/client.js';

/**
 * Frustration score of a session: weighted sum of the frustration signals captured by the SDKs. Kept in sync with the
 * migration 20261118200000_replay_workflow (backfill) and the ingestion upsert, which both use these weights.
 */
export const FRUSTRATION_WEIGHTS = { rage: 3, dead: 1, errorClick: 4, error: 2 } as const;
/** A session counts as "frustrated" from this score on (one rage click + one error, or one error click + anything). */
export const FRUSTRATED_MIN_SCORE = 5;

export interface FrustrationCounts { rage: number; dead: number; errorClick: number; errors: number }

export function frustrationScore(c: FrustrationCounts): number {
  const w = FRUSTRATION_WEIGHTS;
  return Math.min(2147483647, w.rage * c.rage + w.dead * c.dead + w.errorClick * c.errorClick + w.error * c.errors);
}

/** SQL of the score over four integer expressions (bigint maths, clamped to int). */
export function FRUSTRATION_SQL(rage: Prisma.Sql, dead: Prisma.Sql, errorClick: Prisma.Sql, errors: Prisma.Sql): Prisma.Sql {
  const w = FRUSTRATION_WEIGHTS;
  return Prisma.sql`LEAST(${w.rage}::bigint * (${rage}) + ${w.dead}::bigint * (${dead}) + ${w.errorClick}::bigint * (${errorClick}) + ${w.error}::bigint * (${errors}), 2147483647)::int`;
}

export const PLAYLIST_KINDS = ['filters', 'collection'] as const;
export type PlaylistKind = (typeof PLAYLIST_KINDS)[number];

/** Saved filters are the session list query params: short string values only, no pagination or project keys. */
const FILTER_KEY = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const DROPPED = new Set(['cursor', 'limit', 'project', 'playlist']);
export function sanitizeFilters(v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, 50)) {
    if (!FILTER_KEY.test(k) || DROPPED.has(k)) continue;
    if (typeof x === 'string' && x.length && x.length <= 500) out[k] = x;
    else if (typeof x === 'number' && Number.isFinite(x)) out[k] = String(x);
    else if (typeof x === 'boolean') out[k] = String(x);
  }
  return out;
}
