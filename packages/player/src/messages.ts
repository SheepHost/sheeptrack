// postMessage contract between the dashboard (parent) and the sandboxed player iframe (SEC-07).
// Importable by the dashboard: `import type { ParentMessage } from '@sheeptrack/player/messages'`.
import type { DomChunk, FramesChunk } from '@sheeptrack/protocol';

/**
 * Version of this message contract (bumped when a message changes in a way an older player cannot follow). The dashboard may announce
 * the one it speaks in `load.v`; the player warns and reports an `error` when it is newer than this.
 */
export const PROTOCOL_VERSION = 1;
export const SPEEDS = [0.5, 1, 2, 4, 8] as const;
export type Speed = (typeof SPEEDS)[number];
export type PlayerMode = 'dom' | 'frames';
export type MarkerKind = 'click' | 'error' | 'network' | 'custom' | 'rage' | 'dead' | 'errorclick' | 'comment';
export const MARKER_KINDS: readonly MarkerKind[] = ['click', 'error', 'network', 'custom', 'rage', 'dead', 'errorclick', 'comment'];
export const LOG_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** `t` everywhere = ms since `first_ts` of chunk 0 (the replay origin). */
export interface Marker { t: number; kind: MarkerKind; label?: string }
/** `t` = when the request completed; it started `durationMs` earlier. `size` = response size in bytes, when known. */
export interface NetworkEntry { t: number; method: string; url: string; status: number; durationMs?: number; size?: number }
export interface ConsoleEntry { t: number; level: (typeof LOG_LEVELS)[number]; text: string }
export const SEGMENT_TONES = ['good', 'bad', 'neutral'] as const;
/** A phase of the session drawn under the track (AI summary): good = progressing, bad = stuck or failing. */
export interface Segment { startMs: number; endMs: number; tone: (typeof SEGMENT_TONES)[number]; label?: string }

export interface LoadMeta {
  totalChunks: number;
  /** Session duration; if absent, derived from `chunks` or from what is loaded. */
  durationMs?: number;
  /**
   * Optional chunk index (seq, first_ts, last_ts) so the player can ask for the right chunk when seeking. `checkpoint`: playback can start
   * from that chunk (rrweb full snapshot, or a frame), so a far seek loads from the last checkpoint before the target instead of from 0.
   */
  chunks?: { seq: number; first_ts: number; last_ts: number; checkpoint?: boolean }[];
  /** Page URL of the recorded site (http/https): relative URLs in the recording resolve against it, not against the player's origin. */
  base?: string;
}

export type ParentMessage =
  /** `v`: version of this contract the dashboard speaks (absent = 1). A greater one than the player's gets an `error` back, and a best-effort load. */
  | { type: 'load'; v?: number; mode: PlayerMode; meta: LoadMeta }
  /** seq: chunk position 0..totalChunks-1, not the stored seq (which can have gaps). */
  | { type: 'chunk'; seq: number; data: DomChunk | FramesChunk }
  | { type: 'seek'; ms: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; value: Speed }
  | { type: 'skipInactive'; value: boolean }
  | { type: 'theme'; value: 'light' | 'dark' }
  | { type: 'reducedMotion'; value: boolean }
  | { type: 'markers'; items: Marker[] }
  | { type: 'network'; items: NetworkEntry[] }
  | { type: 'console'; items: ConsoleEntry[] }
  /** 'page' (heatmaps): the whole recorded document scaled to the frame width, no controls; the player then reports `pageSize`. */
  | { type: 'view'; value: 'player' | 'page' }
  /** Replaces the segments drawn on the track; an empty list clears them. */
  | { type: 'segments'; items: Segment[] };

export type PlayerMessage =
  | { type: 'ready'; version: 1 }
  /** The player could not honour a request as such (it still tries). `unsupported_version`: `load.v` is newer than `PROTOCOL_VERSION`. */
  | { type: 'error'; code: 'unsupported_version'; message: string }
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'time'; current: number; total: number; playing: boolean }
  | { type: 'markerClick'; marker: Marker }
  | { type: 'needChunk'; seq: number }
  /** The viewer toggled inactivity skipping in the player (the dashboard remembers the preference). */
  | { type: 'skipInactive'; value: boolean }
  /** 'page' view: size of the recorded document in CSS px (height = full scroll height when the player can read it). */
  | { type: 'pageSize'; width: number; height: number };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nat = (v: unknown): v is number => num(v) && Number.isInteger(v) && v >= 0;
const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.slice(0, max) : '');

function list<T>(v: unknown, f: (x: Record<string, unknown>) => T | null): T[] {
  return Array.isArray(v) ? v.flatMap((x) => (isObj(x) ? [f(x)].filter((y): y is T => y !== null) : [])) : [];
}

/** Trust boundary: everything coming from postMessage is validated here; returns null when invalid. */
export function parseParentMessage(data: unknown): ParentMessage | null {
  if (!isObj(data)) return null;
  switch (data.type) {
    case 'load': {
      const m = data.meta;
      if ((data.mode !== 'dom' && data.mode !== 'frames') || !isObj(m) || !nat(m.totalChunks)) return null;
      return { type: 'load', ...(nat(data.v) && data.v > 0 ? { v: data.v } : {}), mode: data.mode, meta: { totalChunks: m.totalChunks, durationMs: num(m.durationMs) ? m.durationMs : undefined, chunks: chunkIndex(m.chunks, m.totalChunks), base: typeof m.base === 'string' && /^https?:\/\//i.test(m.base) ? m.base : undefined } };
    }
    case 'chunk': {
      const d = data.data;
      if (!nat(data.seq) || !isObj(d) || !(Array.isArray(d.events) || Array.isArray(d.frames))) return null;
      return { type: 'chunk', seq: data.seq, data: d as unknown as DomChunk | FramesChunk };
    }
    case 'seek': return num(data.ms) ? { type: 'seek', ms: Math.max(0, data.ms) } : null;
    case 'play': case 'pause': return { type: data.type };
    case 'speed': return (SPEEDS as readonly unknown[]).includes(data.value) ? { type: 'speed', value: data.value as Speed } : null;
    case 'skipInactive': case 'reducedMotion': return typeof data.value === 'boolean' ? { type: data.type, value: data.value } : null;
    case 'theme': return data.value === 'light' || data.value === 'dark' ? { type: 'theme', value: data.value } : null;
    case 'view': return data.value === 'player' || data.value === 'page' ? { type: 'view', value: data.value } : null;
    case 'markers': return { type: 'markers', items: list(data.items, parseMarker) };
    case 'network': return { type: 'network', items: list(data.items, (n) => (num(n.t) ? { t: n.t, method: str(n.method, 16), url: str(n.url), status: num(n.status) ? n.status : 0, durationMs: num(n.durationMs) && n.durationMs >= 0 ? n.durationMs : undefined, size: num(n.size) && n.size >= 0 ? n.size : undefined } : null)) };
    case 'console': return { type: 'console', items: list(data.items, (c) => (num(c.t) ? { t: c.t, level: (LOG_LEVELS as readonly unknown[]).includes(c.level) ? (c.level as ConsoleEntry['level']) : 'log', text: str(c.text, 5000) } : null)) };
    case 'segments': return { type: 'segments', items: list(data.items, parseSegment).slice(0, 50) };
    default: return null;
  }
}

/**
 * The chunk index, all or nothing: one entry per position 0..totalChunks-1, in stored seq order (gaps allowed).
 * Dropping a single bad entry would shift the positions after it (a checkpoint would point at the wrong chunk), so an
 * incomplete or invalid index is omitted and playback stays sequential.
 */
function chunkIndex(v: unknown, total: number): LoadMeta['chunks'] {
  if (!Array.isArray(v) || !v.length || v.length !== total) return undefined;
  const out: NonNullable<LoadMeta['chunks']> = [];
  for (const c of v) {
    if (!isObj(c) || !nat(c.seq) || !num(c.first_ts) || !num(c.last_ts)) return undefined;
    if (out.length && c.seq <= out[out.length - 1].seq) return undefined;
    out.push({ seq: c.seq, first_ts: c.first_ts, last_ts: c.last_ts, ...(c.checkpoint === true ? { checkpoint: true } : {}) });
  }
  return out;
}

export function parseSegment(s: Record<string, unknown>): Segment | null {
  if (!num(s.startMs) || !num(s.endMs) || s.endMs <= s.startMs || s.startMs < 0 || !(SEGMENT_TONES as readonly unknown[]).includes(s.tone)) return null;
  return { startMs: s.startMs, endMs: s.endMs, tone: s.tone as Segment['tone'], label: s.label === undefined ? undefined : str(s.label, 120) };
}

export function parseMarker(m: Record<string, unknown>): Marker | null {
  if (!num(m.t) || !(MARKER_KINDS as readonly unknown[]).includes(m.kind)) return null;
  return { t: m.t, kind: m.kind as MarkerKind, label: m.label === undefined ? undefined : str(m.label, 200) };
}
