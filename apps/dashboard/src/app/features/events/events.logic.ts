import { Params } from '@angular/router';
import { Bounds, EventRow, ObserveApi, PropFilter } from '../../core/api-observe';
import { Filters } from '../../core/filters';

export const OPS: PropFilter['op'][] = ['eq', 'neq', 'contains', 'set', 'not_set'];

export interface EventFilters { name: string | null; user: string | null; session: string | null; props: PropFilter[] }

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** `props` is a JSON array in the URL; anything malformed is dropped rather than breaking the page. */
export function parsePropFilters(raw: unknown): PropFilter[] {
  if (typeof raw !== 'string') return [];
  try {
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a.filter((p) => p && typeof p.key === 'string' && p.key && OPS.includes(p.op)).slice(0, 10).map((p) => ({ key: p.key, op: p.op, ...(typeof p.value === 'string' ? { value: p.value } : {}) })) : [];
  } catch { return []; }
}

export const parseEventFilters = (q: Params): EventFilters => ({ name: str(q['name']), user: str(q['user']), session: str(q['session']), props: parsePropFilters(q['props']) });
export const serializeEventFilters = (f: EventFilters): Params => ({ name: f.name, user: f.user, session: f.session, props: f.props.length ? JSON.stringify(f.props) : null });

export function toEventsQuery(f: EventFilters, g: Pick<Filters, 'env' | 'version'>, b: Bounds, cursor?: string | null) {
  return { ...ObserveApi.filters(b, g.env, g.version), name: f.name ?? undefined, distinctId: f.user ?? undefined, sessionId: f.session ?? undefined, properties: f.props.length ? JSON.stringify(f.props) : undefined, cursor: cursor ?? undefined, limit: 50 };
}

/** "plan=pro, url=/x": first properties, for the table. */
export function propsSummary(p: Record<string, unknown>, max = 3): string {
  return Object.entries(p).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object').slice(0, max).map(([k, v]) => `${k}=${String(v).slice(0, 40)}`).join(', ');
}

// ---- live feed (SSE) ----
/** One `event` message of the live stream. The server sends JSON in `data`; anything else is ignored. */
export function parseLiveEvent(data: unknown): EventRow | null {
  if (typeof data !== 'string') return null;
  try {
    const e = JSON.parse(data);
    return e && typeof e.id === 'string' && typeof e.name === 'string' && typeof e.ts === 'string' && typeof e.distinctId === 'string'
      ? { id: e.id, ts: e.ts, name: e.name, distinctId: e.distinctId, personId: String(e.personId ?? e.distinctId), sessionId: typeof e.sessionId === 'string' ? e.sessionId : null, environment: String(e.environment ?? ''), props: e.props && typeof e.props === 'object' ? e.props : {} }
      : null;
  } catch { return null; }
}

/** Animation budget of the live feed (CDC): none above `max` arrivals per `windowMs` or while the tab is hidden. */
export class AnimationGate {
  private arrivals: number[] = [];
  constructor(private readonly max = 5, private readonly windowMs = 1000) {}
  /** Registers one arrival and says whether it may animate. */
  allow(now: number, hidden: boolean): boolean {
    this.arrivals.push(now);
    this.arrivals = this.arrivals.filter((t) => now - t < this.windowMs);
    return !hidden && this.arrivals.length <= this.max;
  }
}

/** Newest first, de-duplicated by id (an SSE reconnect replays the latest events), bounded. */
export function mergeLive<T extends { id: string }>(rows: T[], incoming: T, cap = 200): T[] {
  return rows.some((r) => r.id === incoming.id) ? rows : [incoming, ...rows].slice(0, cap);
}
