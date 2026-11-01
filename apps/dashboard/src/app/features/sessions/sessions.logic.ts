import { Params } from '@angular/router';
import { Bounds } from '../../core/api-observe';
import { Filters } from '../../core/filters';

export const SORTS = ['startedAt', 'durationMs', 'errorCount'] as const;
export const TEXT_KEYS = ['country', 'platform', 'os', 'device', 'browser', 'url', 'event', 'errorText', 'distinctId', 'flag', 'clickedSelector', 'durMin', 'durMax'] as const;
export const TRI_KEYS = ['hasError', 'rageClick', 'errorClick', 'hasReplay'] as const; // 'true' | 'false' | null
export type TextKey = (typeof TEXT_KEYS)[number];
export type TriKey = (typeof TRI_KEYS)[number];

/** Session list filters, all kept in the URL (FR-RPW-07). Durations are in seconds in the URL, milliseconds for the API. */
export type SessionFilters = Record<TextKey, string | null> & Record<TriKey, 'true' | 'false' | null> & { sort: (typeof SORTS)[number]; order: 'asc' | 'desc' };

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const secs = (v: unknown) => (typeof v === 'string' && /^\d{1,7}$/.test(v) ? v : null);

export function parseSessionFilters(q: Params): SessionFilters {
  const f = { sort: 'startedAt', order: 'desc' } as SessionFilters;
  for (const k of TEXT_KEYS) f[k] = k === 'durMin' || k === 'durMax' ? secs(q[k]) : str(q[k]);
  for (const k of TRI_KEYS) f[k] = q[k] === 'true' || q[k] === 'false' ? q[k] : null;
  if (SORTS.includes(q['sort'])) f.sort = q['sort'];
  if (q['order'] === 'asc') f.order = 'asc';
  return f;
}

/** Query-param patch (null removes the key); defaults are omitted to keep URLs short. */
export function serializeSessionFilters(f: Partial<SessionFilters>): Params {
  const out: Params = {};
  for (const k of [...TEXT_KEYS, ...TRI_KEYS] as const) if (k in f) out[k] = f[k] ?? null;
  if ('sort' in f) out['sort'] = f.sort === 'startedAt' ? null : f.sort;
  if ('order' in f) out['order'] = f.order === 'desc' ? null : f.order;
  return out;
}

export const activeCount = (f: SessionFilters) => [...TEXT_KEYS, ...TRI_KEYS].filter((k) => f[k] !== null).length;

/** API query of the list: session filters + the global period / environment / version. */
export function toSessionQuery(f: SessionFilters, g: Pick<Filters, 'env' | 'version'>, b: Bounds, cursor?: string | null, limit = 25) {
  const ms = (s: string | null) => (s === null ? undefined : Number(s) * 1000);
  return {
    from: b.from.toISOString(), to: b.to.toISOString(), environment: g.env ?? undefined, appVersion: g.version ?? undefined,
    durationMin: ms(f.durMin), durationMax: ms(f.durMax), country: f.country?.replaceAll(' ', ''), platform: f.platform ?? undefined, os: f.os ?? undefined,
    device: f.device ?? undefined, browser: f.browser ?? undefined, url: f.url ?? undefined, event: f.event ?? undefined, hasError: f.hasError ?? undefined,
    errorText: f.errorText ?? undefined, distinctId: f.distinctId ?? undefined, flag: f.flag ?? undefined, clickedSelector: f.clickedSelector ?? undefined,
    rageClick: f.rageClick ?? undefined, errorClick: f.errorClick ?? undefined, hasReplay: f.hasReplay ?? undefined, sort: f.sort, order: f.order, limit, cursor: cursor ?? undefined,
  };
}
