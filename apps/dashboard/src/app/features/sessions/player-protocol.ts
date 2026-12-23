// Typed postMessage contract with the sandboxed player (packages/player/src/messages.ts, SEC-07). Kept as a local copy:
// the dashboard does not depend on the player package. Times are ms since `first_ts` of chunk 0.
export const SPEEDS = [0.5, 1, 2, 4, 8] as const;
export type MarkerKind = 'click' | 'error' | 'network' | 'custom' | 'rage' | 'dead' | 'errorclick' | 'comment';
export const MARKER_KINDS: readonly MarkerKind[] = ['click', 'error', 'network', 'custom', 'rage', 'dead', 'errorclick', 'comment'];
export interface Marker { t: number; kind: MarkerKind; label?: string }
export interface NetworkEntry { t: number; method: string; url: string; status: number; durationMs?: number; size?: number }
export interface ConsoleEntry { t: number; level: 'log' | 'info' | 'warn' | 'error' | 'debug'; text: string }
/** chunks[].checkpoint: playback can start from that chunk (the player seeks from the last one before the target). */
export interface ChunkEntry { seq: number; first_ts: number; last_ts: number; checkpoint?: boolean }
/** live: the visit is still going on, the player starts at its latest moment and follows it. */
export interface LoadMeta { totalChunks: number; durationMs?: number; chunks?: ChunkEntry[]; live?: boolean; base?: string }
/** A page of the visit on the progress bar: [start, end] in player time, labelled with its path (plain text, max 80 chars). `url`: its address, shown above the replay. */
export interface Segment { start: number; end: number; label: string; url?: string }
/** Text of a clicked element, read by the player in the recorded page at time `t` (plain text, max LABEL_MAX chars, masked text stays masked); '' = a click on something without a text. */
export interface ClickLabel { t: number; text: string }
export const LABEL_MAX = 80;
/** Most labels kept from one message: a busy session has a few thousand clicks at most (the SDK caps them). */
export const LABELS_MAX = 5000;

export type ParentMessage =
  | { type: 'load'; v?: number; mode: 'dom' | 'frames'; meta: LoadMeta }
  | { type: 'chunk'; seq: number; data: unknown } // seq = position 0..totalChunks-1, not the stored seq
  | { type: 'chunks'; items: ChunkEntry[] } // live visit: what follows the index sent so far
  | { type: 'live'; value: boolean } // the visit ended, or its visitor came back
  | { type: 'seek'; ms: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; value: (typeof SPEEDS)[number] }
  | { type: 'skipInactive'; value: boolean }
  | { type: 'theme'; value: 'light' | 'dark' }
  | { type: 'reducedMotion'; value: boolean }
  | { type: 'lang'; value: 'fr' | 'en' } // the player's own texts (an older player ignores it and uses the browser's language)
  | { type: 'markers'; items: Marker[] } // replaces the markers sent before (a deleted comment loses its marker)
  | { type: 'segments'; items: Segment[] } // replaces the page segments drawn on the progress bar
  | { type: 'network'; items: NetworkEntry[] }
  | { type: 'console'; items: ConsoleEntry[] }
  | { type: 'view'; value: 'player' | 'page' }; // 'page' = whole recorded document at the frame width, no controls (heatmaps)


export type PlayerMessage =
  | { type: 'ready'; version: 1 }
  | { type: 'error'; code: 'unsupported_version'; message: string }
  | { type: 'labels'; items: ClickLabel[] } // new labels; one for a time already sent replaces it
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'time'; current: number; total: number; playing: boolean }
  | { type: 'markerClick'; marker: Marker }
  | { type: 'live'; following: boolean; idleMs: number } // live visit: does the viewer follow it, and since when the recording shows no gesture
  | { type: 'needChunk'; seq: number }
  | { type: 'skipInactive'; value: boolean }
  | { type: 'pageSize'; width: number; height: number }; // CSS px: recorded document ('page' view), or recorded window ('player' view, once per load)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Label text from the untrusted frame, made plain: no control characters, whitespace collapsed, at most LABEL_MAX characters
 * (whole characters, never half of an emoji). Shown with interpolation only, never as HTML.
 */
export function plainLabel(v: unknown): string {
  if (typeof v !== 'string') return '';
  const flat = v.slice(0, 4 * LABEL_MAX).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > LABEL_MAX ? chars.slice(0, LABEL_MAX - 1).join('').trimEnd() + '…' : flat;
}

/** Trust boundary: the iframe is untrusted, so every incoming message is validated; null when invalid. */
export function parsePlayerMessage(data: unknown): PlayerMessage | null {
  if (!isObj(data)) return null;
  switch (data['type']) {
    case 'ready': return data['version'] === 1 ? { type: 'ready', version: 1 } : null;
    case 'progress': return num(data['loaded']) && num(data['total']) ? { type: 'progress', loaded: data['loaded'], total: data['total'] } : null;
    case 'time': return num(data['current']) && num(data['total']) && typeof data['playing'] === 'boolean' ? { type: 'time', current: data['current'], total: data['total'], playing: data['playing'] } : null;
    case 'pageSize': return num(data['width']) && num(data['height']) && data['width'] > 0 && data['height'] > 0 ? { type: 'pageSize', width: data['width'], height: data['height'] } : null;
    case 'needChunk': return Number.isInteger(data['seq']) && (data['seq'] as number) >= 0 ? { type: 'needChunk', seq: data['seq'] as number } : null;
    case 'live': return typeof data['following'] === 'boolean' && num(data['idleMs']) && data['idleMs'] >= 0 ? { type: 'live', following: data['following'], idleMs: data['idleMs'] } : null;
    case 'skipInactive': return typeof data['value'] === 'boolean' ? { type: 'skipInactive', value: data['value'] } : null;
    case 'error': return data['code'] === 'unsupported_version' && typeof data['message'] === 'string' ? { type: 'error', code: 'unsupported_version', message: data['message'].slice(0, 500) } : null;
    case 'labels': {
      if (!Array.isArray(data['items'])) return null;
      const items: ClickLabel[] = [];
      for (const x of data['items'].slice(0, LABELS_MAX)) {
        if (!isObj(x) || !num(x['t']) || x['t'] < 0 || typeof x['text'] !== 'string') continue;
        items.push({ t: x['t'], text: plainLabel(x['text']) });
      }
      return { type: 'labels', items };
    }
    case 'markerClick': {
      const m = data['marker'];
      return isObj(m) && num(m['t']) && MARKER_KINDS.includes(m['kind'] as MarkerKind) ? { type: 'markerClick', marker: { t: m['t'], kind: m['kind'] as MarkerKind, label: typeof m['label'] === 'string' ? m['label'] : undefined } } : null;
    }
    default: return null;
  }
}
