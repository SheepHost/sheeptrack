// Typed postMessage contract with the sandboxed player (packages/player/src/messages.ts, SEC-07). Kept as a local copy:
// the dashboard does not depend on the player package. Times are ms since `first_ts` of chunk 0.
export const SPEEDS = [0.5, 1, 2, 4, 8] as const;
export type MarkerKind = 'click' | 'error' | 'network' | 'custom' | 'rage' | 'dead' | 'errorclick' | 'comment';
export const MARKER_KINDS: readonly MarkerKind[] = ['click', 'error', 'network', 'custom', 'rage', 'dead', 'errorclick', 'comment'];
export interface Marker { t: number; kind: MarkerKind; label?: string }
export interface NetworkEntry { t: number; method: string; url: string; status: number; durationMs?: number; size?: number }
export interface ConsoleEntry { t: number; level: 'log' | 'info' | 'warn' | 'error' | 'debug'; text: string }
/** Phase of the session drawn under the player track (AI summary). */
export interface Segment { startMs: number; endMs: number; tone: 'good' | 'bad' | 'neutral'; label?: string }
/** chunks[].checkpoint: playback can start from that chunk (the player seeks from the last one before the target). */
export interface LoadMeta { totalChunks: number; durationMs?: number; chunks?: { seq: number; first_ts: number; last_ts: number; checkpoint?: boolean }[]; base?: string }

export type ParentMessage =
  | { type: 'load'; mode: 'dom' | 'frames'; meta: LoadMeta }
  | { type: 'chunk'; seq: number; data: unknown } // seq = position 0..totalChunks-1, not the stored seq
  | { type: 'seek'; ms: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; value: (typeof SPEEDS)[number] }
  | { type: 'skipInactive'; value: boolean }
  | { type: 'theme'; value: 'light' | 'dark' }
  | { type: 'reducedMotion'; value: boolean }
  | { type: 'markers'; items: Marker[] }
  | { type: 'network'; items: NetworkEntry[] }
  | { type: 'console'; items: ConsoleEntry[] }
  | { type: 'view'; value: 'player' | 'page' } // 'page' = whole recorded document at the frame width, no controls (heatmaps)
  | { type: 'segments'; items: Segment[] }; // replaces the drawn segments, [] clears them

export type PlayerMessage =
  | { type: 'ready'; version: 1 }
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'time'; current: number; total: number; playing: boolean }
  | { type: 'markerClick'; marker: Marker }
  | { type: 'needChunk'; seq: number }
  | { type: 'skipInactive'; value: boolean }
  | { type: 'pageSize'; width: number; height: number }; // 'page' view: recorded document size in CSS px

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Trust boundary: the iframe is untrusted, so every incoming message is validated; null when invalid. */
export function parsePlayerMessage(data: unknown): PlayerMessage | null {
  if (!isObj(data)) return null;
  switch (data['type']) {
    case 'ready': return data['version'] === 1 ? { type: 'ready', version: 1 } : null;
    case 'progress': return num(data['loaded']) && num(data['total']) ? { type: 'progress', loaded: data['loaded'], total: data['total'] } : null;
    case 'time': return num(data['current']) && num(data['total']) && typeof data['playing'] === 'boolean' ? { type: 'time', current: data['current'], total: data['total'], playing: data['playing'] } : null;
    case 'pageSize': return num(data['width']) && num(data['height']) && data['width'] > 0 && data['height'] > 0 ? { type: 'pageSize', width: data['width'], height: data['height'] } : null;
    case 'needChunk': return Number.isInteger(data['seq']) && (data['seq'] as number) >= 0 ? { type: 'needChunk', seq: data['seq'] as number } : null;
    case 'skipInactive': return typeof data['value'] === 'boolean' ? { type: 'skipInactive', value: data['value'] } : null;
    case 'markerClick': {
      const m = data['marker'];
      return isObj(m) && num(m['t']) && MARKER_KINDS.includes(m['kind'] as MarkerKind) ? { type: 'markerClick', marker: { t: m['t'], kind: m['kind'] as MarkerKind, label: typeof m['label'] === 'string' ? m['label'] : undefined } } : null;
    }
    default: return null;
  }
}
