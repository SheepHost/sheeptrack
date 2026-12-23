// "What the visitor saw": only facts recorded around the latest occurrence, never a cause. Null when nothing can be said for certain.
import type { Tx } from '../core/prisma.service.js';
import { sql } from '../analytics/sql/common.js';
import { errorWhere, type ImpactPeriod } from './issues.impact.js';

export type Seen =
  /** Clicked again and again on something that changed nothing on screen, and the error came with a click. */
  | { kind: 'blocked'; button: boolean }
  /** A request of the page came back with an error status just before the error. */
  | { kind: 'request'; status: number; path: string; afterClick: boolean }
  /** Clicked several times in a row, and the error came with a click. */
  | { kind: 'repeated'; button: boolean }
  /** The error came with a click. */
  | { kind: 'click'; button: boolean };

export interface Around { name: string; ts: Date; props: Record<string, unknown> }

/** The SDK ties an error to a click made less than a second before it: a little more, for the clock of the event. */
const CLICK_MS = 1500;
const REQUEST_MS = 2000;
const RAGE_MS = 10_000;
/** A $deadclick is sent a second after its click. */
const DEAD_MS = 3000;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The last element of a CSS selector is a button. */
export const isButton = (selector: string): boolean => /^button(?![\w-])/i.test(selector.split(/[\s>]+/).pop() ?? '');

/** Path of a request, without origin, query or fragment: nothing that may identify a person is repeated in a sentence meant to be forwarded. */
export const requestPath = (url: string): string => (url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').split(/[?#]/)[0] || '/').slice(0, 200);

export function whatTheySaw(fingerprint: string, at: Date, around: Around[]): Seen | null {
  const t = at.getTime();
  const near = (e: Around, before: number, after: number, from = t) => e.ts.getTime() >= from - before && e.ts.getTime() <= from + after;
  const click = around.find((e) => e.name === '$errorclick' && e.props['fingerprint'] === fingerprint && near(e, CLICK_MS, CLICK_MS));
  const selector = click ? text(click.props['selector']) : '';
  const button = isButton(selector);
  const same = (name: string, after: number) => !!click && !!selector && around.some((e) => e.name === name && e.props['selector'] === selector && near(e, RAGE_MS, after, click.ts.getTime()));
  const rage = same('$rageclick', CLICK_MS);
  if (rage && same('$deadclick', DEAD_MS)) return { kind: 'blocked', button };
  const request = around
    .filter((e) => e.name === '$network' && typeof e.props['status'] === 'number' && e.props['status'] >= 400 && e.props['status'] < 600 && near(e, REQUEST_MS, 0))
    .sort((a, b) => b.ts.getTime() - a.ts.getTime())[0];
  if (request) return { kind: 'request', status: request.props['status'] as number, path: requestPath(text(request.props['url'])), afterClick: !!click && click.ts <= request.ts };
  if (rage) return { kind: 'repeated', button };
  return click ? { kind: 'click', button } : null;
}

/** For each issue, what happened around its latest occurrence of the period (one query for the whole page, by the session index). */
export async function seenByIssue(tx: Tx, projectId: string, q: ImpactPeriod, issues: { fingerprint: string; lastSeen: Date }[]): Promise<Map<string, Seen>> {
  const out = new Map<string, Seen>();
  if (!issues.length) return out;
  const rows = await tx.$queryRaw<{ fp: string; at: Date; name: string; ts: Date; props: Record<string, unknown> }[]>(sql`
    SELECT f.fp, o.ts AS at, x.name, x.ts, x.props
    FROM unnest(${issues.map((i) => i.fingerprint)}::text[], ${issues.map((i) => i.lastSeen.toISOString())}::timestamptz[]) AS f(fp, ls)
    CROSS JOIN LATERAL (
      SELECT e.ts, e.session_id FROM events e
      WHERE ${errorWhere(projectId, q)} AND e.props ->> 'fingerprint' = f.fp AND e.ts <= f.ls + interval '1 minute'
      ORDER BY e.ts DESC LIMIT 1) o
    CROSS JOIN LATERAL (
      SELECT x.name, x.ts, x.props FROM events x
      WHERE x.project_id = ${projectId}::uuid AND x.session_id = o.session_id
        AND x.ts BETWEEN o.ts - interval '12 seconds' AND o.ts + interval '5 seconds'
        AND (x.name IN ('$errorclick', '$rageclick', '$deadclick')
          OR (x.name = '$network' AND CASE WHEN jsonb_typeof(x.props -> 'status') = 'number' THEN (x.props ->> 'status')::numeric >= 400 END))
      ORDER BY abs(extract(epoch FROM x.ts - o.ts)) LIMIT 100) x`);
  const grouped = new Map<string, { at: Date; around: Around[] }>();
  for (const r of rows) {
    const g = grouped.get(r.fp) ?? { at: r.at, around: [] };
    g.around.push({ name: r.name, ts: r.ts, props: r.props });
    grouped.set(r.fp, g);
  }
  for (const [fp, g] of grouped) {
    const seen = whatTheySaw(fp, g.at, g.around);
    if (seen) out.set(fp, seen);
  }
  return out;
}
