import { Params } from '@angular/router';
import { Bounds } from '../../core/api-observe';
import { Filters } from '../../core/filters';

export const SORTS = ['startedAt', 'durationMs', 'errorCount', 'frustrationScore'] as const;
export const TEXT_KEYS = ['country', 'platform', 'os', 'device', 'browser', 'url', 'event', 'errorText', 'distinctId', 'flag', 'clickedSelector', 'durMin', 'durMax'] as const;
export const TRI_KEYS = ['frustrated', 'viewed', 'hasError', 'rageClick', 'errorClick', 'hasReplay'] as const; // 'true' | 'false' | null
export type TextKey = (typeof TEXT_KEYS)[number];
export type TriKey = (typeof TRI_KEYS)[number];

/**
 * Session list filters, all kept in the URL (FR-RPW-07). Durations are in seconds in the URL, milliseconds for the API.
 * `playlist` (a collection id) scopes the list; it is context, not a filter, so it is not counted nor saved.
 */
export type SessionFilters = Record<TextKey, string | null> & Record<TriKey, 'true' | 'false' | null>
  & { sort: (typeof SORTS)[number]; order: 'asc' | 'desc'; playlist: string | null };

/** Same rule as the API's @IsUUID() (validator.js 'all'): versions 1 to 8 with the RFC variant, or the nil / max UUID. */
const UUID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const secs = (v: unknown) => (typeof v === 'string' && /^\d{1,7}$/.test(v) ? v : null);

export function parseSessionFilters(q: Params): SessionFilters {
  const f = { sort: 'startedAt', order: 'desc', playlist: null } as SessionFilters;
  for (const k of TEXT_KEYS) f[k] = k === 'durMin' || k === 'durMax' ? secs(q[k]) : str(q[k]);
  for (const k of TRI_KEYS) f[k] = q[k] === 'true' || q[k] === 'false' ? q[k] : null;
  if (SORTS.includes(q['sort'])) f.sort = q['sort'];
  if (q['order'] === 'asc') f.order = 'asc';
  if (typeof q['playlist'] === 'string' && UUID.test(q['playlist'])) f.playlist = q['playlist'];
  return f;
}

/** Query-param patch (null removes the key); defaults are omitted to keep URLs short. */
export function serializeSessionFilters(f: Partial<SessionFilters>): Params {
  const out: Params = {};
  for (const k of [...TEXT_KEYS, ...TRI_KEYS] as const) if (k in f) out[k] = f[k] ?? null;
  if ('sort' in f) out['sort'] = f.sort === 'startedAt' ? null : f.sort;
  if ('order' in f) out['order'] = f.order === 'desc' ? null : f.order;
  if ('playlist' in f) out['playlist'] = f.playlist ?? null;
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
    rageClick: f.rageClick ?? undefined, errorClick: f.errorClick ?? undefined, hasReplay: f.hasReplay ?? undefined,
    frustrated: f.frustrated ?? undefined, viewed: f.viewed ?? undefined, playlist: f.playlist ?? undefined, sort: f.sort, order: f.order, limit, cursor: cursor ?? undefined,
  };
}

/** URL params stored by a "saved filters" playlist: the active filters and the sort, without defaults nor the playlist. */
export function savedFilterParams(f: SessionFilters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(serializeSessionFilters({ ...f, playlist: null }))) if (typeof v === 'string') out[k] = v;
  return out;
}

/** Navigation params that replace every filter of the URL by the saved ones (and leave the collection scope). */
export function applySavedFilters(saved: Record<string, string>): Params {
  const clear = serializeSessionFilters({ ...Object.fromEntries([...TEXT_KEYS, ...TRI_KEYS].map((k) => [k, null])), sort: 'startedAt', order: 'desc', playlist: null });
  const f = parseSessionFilters(saved);
  return { ...clear, ...serializeSessionFilters(f), playlist: null };
}

/** Frustration level of a score, for the badge of a row (same threshold as the server's FRUSTRATED_MIN_SCORE). */
export const FRUSTRATED_MIN_SCORE = 5;
export function frustrationTone(score: number | undefined): 'danger' | 'warning' | null {
  if (!score) return null;
  return score >= FRUSTRATED_MIN_SCORE * 2 ? 'danger' : score >= FRUSTRATED_MIN_SCORE ? 'warning' : null;
}

/** Next session of the queue (list page or playlist) after `current`; null at the end. */
export function nextInQueue(ids: readonly string[], current: string): string | null {
  const i = ids.indexOf(current);
  return i >= 0 && i + 1 < ids.length ? ids[i + 1] : null;
}
