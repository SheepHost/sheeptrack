import { ChunkInfo, SessionComment, TimelineEvent } from '../../core/api-observe';
import { ConsoleEntry, LoadMeta, Marker, MarkerKind, NetworkEntry } from './player-protocol';

export type ItemKind = Exclude<MarkerKind, 'comment'> | 'page';
export interface TimelineItem { id: string; t: number; kind: ItemKind; label: string }

/** Replay origin: epoch ms of the first chunk (all player times are relative to it). Falls back to the session start. */
export const replayOrigin = (chunks: ChunkInfo[], sessionStart: string): number => Date.parse(chunks[0]?.firstTs ?? sessionStart);

/** Absolute URL of the recorded page (first page view): base for the relative URLs older SDKs recorded. */
export const pageBase = (events: TimelineEvent[]): string | undefined =>
  events.map((e) => e.props?.['url']).find((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));

export function loadMeta(chunks: ChunkInfo[], fallbackDuration: number, base?: string): LoadMeta {
  const last = chunks[chunks.length - 1];
  return {
    totalChunks: chunks.length,
    durationMs: last ? Math.max(0, Date.parse(last.lastTs) - Date.parse(chunks[0].firstTs)) : fallbackDuration,
    // seq = position: the player wants 0..N-1, stored seqs can have gaps (a lost upload).
    chunks: chunks.map((c, i) => ({ seq: i, first_ts: Date.parse(c.firstTs), last_ts: Date.parse(c.lastTs), ...(c.hasFullSnapshot ? { checkpoint: true } : {}) })),
    base,
  };
}

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const failed = (status: unknown) => typeof status === 'number' && (status >= 400 || status === 0);

/** Session events -> timeline entries (clicks, errors, failed requests, rage/dead clicks, custom events, page views). */
export function buildTimeline(events: TimelineEvent[], origin: number): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const e of events) {
    const t = Math.max(0, Date.parse(e.ts) - origin), p = e.props ?? {};
    const add = (kind: ItemKind, label: string) => out.push({ id: e.id, t, kind, label });
    switch (e.name) {
      case '$autocapture': add('click', str(p['selector']) || str(p['tag']) || 'click'); break;
      case '$rageclick': add('rage', 'rage click'); break;
      case '$deadclick': add('dead', 'dead click'); break;
      case '$errorclick': add('errorclick', str(p['type']) || 'error click'); break;
      case '$error': add('error', str(p['message'])); break;
      case '$network': if (failed(p['status'])) add('network', `${str(p['method'], 16)} ${str(p['url'])} ${p['status']}`.trim()); break;
      case '$pageview': case '$screen': add('page', str(p['url']) || str(p['screen'])); break;
      default: if (!e.name.startsWith('$')) add('custom', e.name);
    }
  }
  return out;
}

/** Markers sent to the player: everything but page views. */
export const toMarkers = (items: TimelineItem[]): Marker[] => items.filter((i): i is TimelineItem & { kind: MarkerKind } => i.kind !== 'page').map((i) => ({ t: i.t, kind: i.kind, label: i.label || undefined }));

/** Comments shown on the progress bar (kind 'comment'), labelled "author: text". */
export const commentMarkers = (comments: SessionComment[]): Marker[] =>
  comments.map((c) => ({ t: c.offsetMs, kind: 'comment' as const, label: `${c.author ? c.author.name + ': ' : ''}${c.text}`.slice(0, 200) }));

/** The player reports the end of the replay: it was playing and stopped within half a second of the end. */
export const reachedEnd = (wasPlaying: boolean, m: { current: number; total: number; playing: boolean }): boolean =>
  wasPlaying && !m.playing && m.total > 0 && m.current >= m.total - 500;

export function buildNetwork(events: TimelineEvent[], origin: number): NetworkEntry[] {
  return events.filter((e) => e.name === '$network').map((e) => {
    const p = e.props ?? {}; // an event without props (null from the server) is still an entry
    return {
      t: Math.max(0, Date.parse(e.ts) - origin), method: str(p['method'], 16) || 'GET', url: str(p['url'], 2000),
      status: typeof p['status'] === 'number' ? p['status'] : 0, durationMs: typeof p['duration_ms'] === 'number' ? p['duration_ms'] : undefined,
      size: typeof p['size'] === 'number' && p['size'] >= 0 ? p['size'] : undefined,
    };
  });
}

const LEVELS = ['log', 'info', 'warn', 'error', 'debug'];
export function buildConsole(events: TimelineEvent[], origin: number): ConsoleEntry[] {
  return events.filter((e) => e.name === '$console').map((e) => {
    const p = e.props ?? {};
    return { t: Math.max(0, Date.parse(e.ts) - origin), level: (LEVELS.includes(str(p['level'])) ? str(p['level']) : 'log') as ConsoleEntry['level'], text: str(p['message'], 5000) };
  });
}

const SKIP_KEY = 'st.replay.skipInactive';
/** Viewer preference: skip inactivity during replay. On unless the viewer turned it off (like PostHog). */
export const skipInactivePref = (get: (k: string) => string | null): boolean => get(SKIP_KEY) !== 'false';
export const saveSkipInactivePref = (set: (k: string, v: string) => void, on: boolean): void => set(SKIP_KEY, String(on));

/** Jump target (`?at=`): a plain number is a ms offset, anything else an ISO timestamp of an event. */
export function jumpTarget(at: string | null | undefined, origin: number): number | null {
  if (!at) return null;
  const v = /^\d+$/.test(at) ? Number(at) : Date.parse(at) - origin;
  return Number.isFinite(v) ? Math.max(0, v) : null;
}

/**
 * How to embed the player (SEC-07). allow-same-origin is required for rrweb's inner iframe to be reachable, and is only
 * safe when the player lives on another origin than the dashboard; otherwise stay on the safe (but blank) opaque origin.
 */
export function playerEmbed(playerOrigin: string | null | undefined, pageOrigin: string): { src: string; external: boolean } {
  try {
    if (playerOrigin && new URL(playerOrigin).origin !== pageOrigin) return { src: new URL('/player/index.html', playerOrigin).href, external: true };
  } catch { /* invalid URL: fall through */ }
  return { src: '/player/index.html', external: false };
}
