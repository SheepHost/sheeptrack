import type { Marker } from './messages.js';

/** A playback engine; times are ms since the replay origin (first_ts of chunk 0). Chunks arrive in seq order. */
export interface Engine {
  /** Feeds the next chunk; returns the timeline markers it contains. */
  addChunk(seq: number, data: unknown): Marker[];
  /** True when every chunk has been delivered (end of data = end of replay). */
  setComplete(complete: boolean): void;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  setSpeed(speed: number): void;
  setSkipInactive(skip: boolean): void;
  current(): number;
  /** End of the data loaded so far. */
  loadedEnd(): number;
  playing(): boolean;
  /** Playback is stalled at the end of the loaded data, waiting for a chunk. */
  waiting(): boolean;
  /** Called every animation frame by the host. */
  tick(now: number): void;
  destroy(): void;
  /** Page view (heatmaps): show the whole recorded document at the stage width and report its size. Optional (DOM only). */
  setPageView?(on: boolean, report: (width: number, height: number) => void): void;
}

/** Scale `el` (w×h recorded pixels) to fit and center it in `stage`. */
export function fit(stage: HTMLElement, el: HTMLElement, w: number, h: number): void {
  const s = Math.min(stage.clientWidth / w, stage.clientHeight / h) || 1;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.style.transformOrigin = '0 0';
  el.style.transform = `translate(${(stage.clientWidth - w * s) / 2}px, ${(stage.clientHeight - h * s) / 2}px) scale(${s})`;
}

/** Scale `el` (w×h recorded pixels) to the width of `stage`, top-left aligned (page view: the height follows, the parent scrolls). */
export function fitWidth(stage: HTMLElement, el: HTMLElement, w: number, h: number): number {
  const s = stage.clientWidth / w || 1;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.style.transformOrigin = '0 0';
  el.style.transform = `scale(${s})`;
  return s;
}
