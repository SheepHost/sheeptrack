import { HttpErrorResponse } from '@angular/common/http';
import { ChunkInfo, LiveUpdates, TimelineEvent } from '../../core/api-observe';

/** While the visit goes on: the recording arrives about every 5 s, so this adds 1 s of delay on average. */
export const LIVE_POLL_MS = 2_000;
/** Visit over: the visitor may still come back (another tab, a phone unlocked again). Asked rarely, and only for RESUME_WINDOW_MS. */
export const SLOW_POLL_MS = 20_000;
export const RESUME_WINDOW_MS = 30 * 60_000;
const MAX_RETRY_MS = 30_000;
/** A first call only covers the last two minutes: past this age, what the page loaded is loaded again first. */
const FIRST_CALL_MAX_AGE_MS = 60_000;
/** Answers after which asking again is pointless: no longer allowed, module not included, session deleted. */
const FINAL = [400, 401, 402, 403, 404, 410];

export interface LiveFeedHooks {
  fetch(since?: string): Promise<LiveUpdates>;
  /** Loads the whole session again. */
  reload(): Promise<void>;
  /** An answer to apply. */
  update(u: LiveUpdates): Promise<void> | void;
  /** Failures in a row; 0 once it works again. */
  failures(n: number): void;
  /** Nothing more will come. */
  stopped(): void;
}

/**
 * Asks the server for what a visit received, one request at a time. Nothing is asked while the dashboard tab is hidden: the first
 * request after it covers what was missed.
 */
export class LiveFeed {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since: string | undefined;
  private failed = 0;
  private busy = false;
  private done = false;
  private readonly startedAt = Date.now();
  private readonly onVisible = () => { if (!document.hidden && !this.busy) this.plan(0); };

  constructor(private readonly hooks: LiveFeedHooks, live: boolean) {
    document.addEventListener('visibilitychange', this.onVisible);
    this.plan(live ? 0 : SLOW_POLL_MS);
  }

  stop(): void { this.done = true; clearTimeout(this.timer); document.removeEventListener('visibilitychange', this.onVisible); }

  private plan(ms: number): void {
    clearTimeout(this.timer);
    if (!this.done && !document.hidden) this.timer = setTimeout(() => void this.poll(), ms);
  }

  private async poll(): Promise<void> {
    if (this.busy || this.done) return;
    this.busy = true;
    let next: number | null;
    try {
      if (!this.since && Date.now() - this.startedAt > FIRST_CALL_MAX_AGE_MS) await this.hooks.reload();
      if (this.done) return;
      const u = await this.hooks.fetch(this.since);
      if (this.done) return;
      await this.hooks.update(u);
      this.since = u.asOf; // only once applied: an answer that could not be is asked again
      if (this.failed) { this.failed = 0; this.hooks.failures(0); }
      next = !u.enabled ? null : u.live ? LIVE_POLL_MS : u.silentMs !== null && u.silentMs < RESUME_WINDOW_MS ? SLOW_POLL_MS : null;
    } catch (e) {
      if (this.done) return;
      this.hooks.failures(++this.failed);
      next = e instanceof HttpErrorResponse && FINAL.includes(e.status) ? null : Math.min(MAX_RETRY_MS, LIVE_POLL_MS * 2 ** (this.failed - 1));
    } finally { this.busy = false; }
    if (next === null) { this.stop(); this.hooks.stopped(); } else this.plan(next);
  }
}

/** Adds the events not known yet, in time order. The same array comes back when there is none. */
export function mergeEvents(known: TimelineEvent[], incoming: TimelineEvent[]): TimelineEvent[] {
  if (!incoming.length) return known;
  const ids = new Set(known.map((e) => e.id)), fresh = incoming.filter((e) => !ids.has(e.id));
  if (!fresh.length) return known;
  return [...known, ...fresh].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/** How long a missing chunk is waited for: uploads can overtake each other, and one can be lost for good. */
export const HOLE_WAIT_MS = 10_000;

/**
 * Chunk index of a visit that grows. The player counts chunks by position, so entries are only ever added at the end: a chunk whose
 * predecessor is missing is held for a while, and one that comes after its successors were handed over is left out until the index is
 * loaded again (`skipped`).
 */
export class LiveChunks {
  private held = new Map<number, { c: ChunkInfo; at: number }>();
  /** A chunk arrived too late to be played in its place: the index must be loaded again once the visit is over. */
  skipped = false;

  /** `known` plus what can follow it now; the same array when nothing can. */
  add(known: ChunkInfo[], incoming: ChunkInfo[], now: number): ChunkInfo[] {
    const have = new Set(known.map((c) => c.seq));
    let last = known.at(-1)?.seq ?? -1;
    for (const c of incoming) {
      if (have.has(c.seq)) continue;
      if (c.seq < last) this.skipped = true;
      else if (!this.held.has(c.seq)) this.held.set(c.seq, { c, at: now });
    }
    const out: ChunkInfo[] = [];
    for (const [seq, h] of [...this.held].sort(([a], [b]) => a - b)) {
      if (seq !== last + 1 && now - h.at < HOLE_WAIT_MS) break;
      this.held.delete(seq);
      if (seq <= last) continue; // came with a full reload meanwhile
      out.push(h.c); last = seq;
    }
    return out.length ? [...known, ...out] : known;
  }
}
