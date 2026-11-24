import { BadRequestException } from '@nestjs/common';

export type IssueSort = 'lastSeen' | 'firstSeen' | 'count';

/**
 * Keyset cursor of the issue list: the sort value and the id of the last row of a page, so the next page is "strictly after
 * that row" in the (sort value, id) order instead of "after the row with this id" (which breaks as soon as that row moves,
 * and `lastSeen` moves with every new occurrence). Opaque to clients: base64url of `[sort, value, id]`.
 * The sort values are the ones Prisma returns: dates with millisecond precision (ingestion writes them from JS dates), `count` as digits.
 */
export interface IssueCursor { value: Date | bigint; id: string }

type Row = { id: string; lastSeen: Date; firstSeen: Date; count: bigint | number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DIGITS = /^\d{1,18}$/;
const MAX_CURSOR_CHARS = 200;

const invalid = () => new BadRequestException('Invalid cursor');

export function encodeCursor(sort: IssueSort, row: Row): string {
  const value = sort === 'count' ? String(row.count) : row[sort].toISOString();
  return Buffer.from(JSON.stringify([sort, value, row.id])).toString('base64url');
}

/** Strict: anything that is not exactly what `encodeCursor` produces for this sort is a 400. */
export function decodeCursor(raw: string, sort: IssueSort): IssueCursor {
  if (raw.length > MAX_CURSOR_CHARS || !/^[A-Za-z0-9_-]+$/.test(raw)) throw invalid();
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.toString('base64url') !== raw) throw invalid(); // non-canonical padding bits
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw invalid(); }
  if (!Array.isArray(parsed) || parsed.length !== 3) throw invalid();
  const [s, v, id] = parsed as unknown[];
  if (s !== sort || typeof v !== 'string' || typeof id !== 'string' || !UUID.test(id)) throw invalid();
  if (sort === 'count') {
    if (!DIGITS.test(v)) throw invalid();
    return { value: BigInt(v), id };
  }
  const d = new Date(v);
  if (!ISO_MS.test(v) || Number.isNaN(d.getTime()) || d.toISOString() !== v) throw invalid();
  return { value: d, id };
}

/** Where clause for "strictly after the cursor row" in `sort desc, id desc` order. */
export function afterCursor(sort: IssueSort, c: IssueCursor) {
  return { OR: [{ [sort]: { lt: c.value } }, { [sort]: c.value, id: { lt: c.id } }] };
}
