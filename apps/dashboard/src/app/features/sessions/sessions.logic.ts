import { Params } from '@angular/router';
import { Bounds } from '../../core/api-observe';
import { Filters } from '../../core/filters';

export const SORTS = ['startedAt', 'durationMs', 'errorCount', 'frustrationScore'] as const;
export const TEXT_KEYS = ['country', 'platform', 'os', 'device', 'browser', 'url', 'event', 'errorText', 'distinctId', 'flag', 'clickedSelector', 'durMin', 'durMax'] as const;
export const TRI_KEYS = ['frustrated', 'viewed', 'hasError', 'rageClick', 'errorClick', 'hasReplay', 'live'] as const; // 'true' | 'false' | null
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
  if (f.live === 'false') f.live = null; // "not live" is every other visit: not a filter
  // A minimum above the maximum matches nothing: the bounds are put back in order (as for the date range).
  if (f.durMin !== null && f.durMax !== null && Number(f.durMin) > Number(f.durMax)) [f.durMin, f.durMax] = [f.durMax, f.durMin];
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

/** Longest playlist name the API takes (CreatePlaylistDto). */
export const PLAYLIST_NAME_MAX = 100;

/**
 * API query of the list: session filters + the global period / environment / version / cohorts. A collection is a choice made by hand: it is listed
 * whole, whatever the global filters (a session older than the period would vanish from it without a word). Live visits are the ones
 * happening now: the period, which ends when the page was opened, does not apply.
 */
export function toSessionQuery(f: SessionFilters, g: Pick<Filters, 'env' | 'version' | 'cohort' | 'notCohort'>, b: Bounds, cursor?: string | null, limit = 25) {
  const ms = (s: string | null) => (s === null ? undefined : Number(s) * 1000);
  const period = f.live ? {} : { from: b.from.toISOString(), to: b.to.toISOString() };
  const global = f.playlist ? {} : { ...period, environment: g.env ?? undefined, appVersion: g.version ?? undefined, cohortIds: g.cohort ?? undefined, excludeCohortIds: g.notCohort ?? undefined };
  return {
    ...global,
    durationMin: ms(f.durMin), durationMax: ms(f.durMax), country: f.country?.replaceAll(' ', ''), platform: f.platform ?? undefined, os: f.os ?? undefined,
    device: f.device ?? undefined, browser: f.browser ?? undefined, url: f.url ?? undefined, event: f.event ?? undefined, hasError: f.hasError ?? undefined,
    errorText: f.errorText ?? undefined, distinctId: f.distinctId ?? undefined, flag: f.flag ?? undefined, clickedSelector: f.clickedSelector ?? undefined,
    rageClick: f.rageClick ?? undefined, errorClick: f.errorClick ?? undefined, hasReplay: f.hasReplay ?? undefined,
    frustrated: f.frustrated ?? undefined, viewed: f.viewed ?? undefined, live: f.live ?? undefined, playlist: f.playlist ?? undefined, sort: f.sort, order: f.order, limit, cursor: cursor ?? undefined,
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

// ---------- dropdown / chip helpers of the filter panel ----------

export interface Opt { value: string; label: string }

/** `options` plus the current value when it is not among them (a link, a saved filter or a rarer value stays visible and selectable). */
export function withCurrent(options: Opt[], current: string | null, label = current ?? ''): Opt[] {
  return current && !options.some((o) => o.value === current) ? [...options, { value: current, label }] : options;
}

/** Duration presets, in seconds. The API compares inclusively on both ends, so the labels say "or less" / "or more" and a session of exactly 30 s is in both neighbouring presets. */
export const DURATIONS = [
  { key: 'lt30', min: null, max: 30 }, { key: '30to300', min: 30, max: 300 }, { key: 'gt300', min: 300, max: null }, { key: 'gt900', min: 900, max: null },
] as const;
export type DurationKey = (typeof DURATIONS)[number]['key'];
/** Key of the preset matching (durMin, durMax), '' for none set, `custom` for any other combination (kept, never silently dropped). */
export function durationKey(f: Pick<SessionFilters, 'durMin' | 'durMax'>): string {
  if (f.durMin === null && f.durMax === null) return '';
  const hit = DURATIONS.find((d) => String(d.min ?? '') === (f.durMin ?? '') && String(d.max ?? '') === (f.durMax ?? ''));
  return hit ? hit.key : 'custom';
}
/** URL patch for a preset key ('' clears both ends). `custom` leaves the filters as they are. */
export function durationPatch(key: string): Partial<SessionFilters> {
  if (key === 'custom') return {};
  const d = DURATIONS.find((x) => x.key === key);
  return { durMin: d?.min != null ? String(d.min) : null, durMax: d?.max != null ? String(d.max) : null };
}

/** Yes/no filters as tri-state chips: off -> first state -> second state -> off. `viewed` starts on "not viewed", the others on "yes"; `live` is only on or off. */
const TRI_ORDER: Record<TriKey, ['true' | 'false', 'true' | 'false']> = {
  frustrated: ['true', 'false'], viewed: ['false', 'true'], hasError: ['true', 'false'], rageClick: ['true', 'false'], errorClick: ['true', 'false'], hasReplay: ['true', 'false'], live: ['true', 'true'],
};
export function nextTri(key: TriKey, current: 'true' | 'false' | null): 'true' | 'false' | null {
  const [a, b] = TRI_ORDER[key];
  return current === null ? a : current === a && b !== a ? b : null;
}

/**
 * Codes the browser names although no visit carries them: retired ones, shown under the name of the country that replaced them (DD =
 * Germany, FX = France, SU = Russia...), and groupings or test regions. Each would be a second entry of the list that finds nothing.
 */
const NOT_COUNTRIES = new Set('AN BU CS DD DY EU EZ FX HV NH QO RH SU TP UK UN VD XA XB YD YU ZR ZZ'.split(' '));

/** Every country name the browser knows, sorted by name: a closed list for the country filter (codes are what the API takes). */
export function countryOptions(lang: string): Opt[] {
  let names: Intl.DisplayNames;
  try { names = new Intl.DisplayNames([lang], { type: 'region' }); } catch { return []; }
  const out: Opt[] = [];
  for (let i = 65; i <= 90; i++) for (let j = 65; j <= 90; j++) {
    const code = String.fromCharCode(i, j);
    if (NOT_COUNTRIES.has(code)) continue;
    let name: string | undefined;
    try { name = names.of(code); } catch { name = undefined; }
    if (name && name !== code) out.push({ value: code, label: name });
  }
  return out.sort((x, y) => x.label.localeCompare(y.label, lang));
}

/** "key=value" choices of the flag filter, from the project's flags: on / off, or one per variant plus off for a multivariate flag. */
export function flagFilterOptions(flags: { key: string; variants: { key: string }[] | null }[], on: string, off: string): Opt[] {
  const out: Opt[] = [];
  for (const fl of [...flags].sort((a, b) => a.key.localeCompare(b.key))) {
    if (fl.variants?.length) {
      for (const v of fl.variants) out.push({ value: `${fl.key}=${v.key}`, label: `${fl.key} · ${v.key}` });
      out.push({ value: `${fl.key}=false`, label: `${fl.key} · ${off}` }); // disabled: the SDK reports enabled=false and no variant
    }
    else { out.push({ value: `${fl.key}=true`, label: `${fl.key} · ${on}` }, { value: `${fl.key}=false`, label: `${fl.key} · ${off}` }); }
  }
  return out;
}
