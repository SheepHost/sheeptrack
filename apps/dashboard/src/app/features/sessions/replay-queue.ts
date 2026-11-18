import { Injectable, inject, signal } from '@angular/core';
import { ObserveApi } from '../../core/api-observe';
import { store } from '../../core/storage';
import { nextInQueue } from './sessions.logic';

type Query = Record<string, string | number | boolean | null | undefined>;
interface QueueState { project: string; ids: string[]; query: Query; nextCursor: string | null; playlist: string | null }

const AUTOPLAY_KEY = 'st.replay.autoplay';

/** Navigation state of a replay opened from the list or by the chain: only those keep the queue. */
export const QUEUE_NAV_STATE = { replayQueue: true } as const;
export const isQueueNavigation = (state: Record<string, unknown> | undefined): boolean => state?.['replayQueue'] === true;

/**
 * The list (or playlist) a replay was opened from, so the player can chain to the next session when one ends.
 * In memory only: a replay opened from a direct link has no queue.
 */
@Injectable({ providedIn: 'root' })
export class ReplayQueue {
  private readonly api = inject(ObserveApi);
  readonly state = signal<QueueState | null>(null);
  /** User option: play the next session of the queue at the end of a replay. */
  readonly autoplay = signal(store.get(AUTOPLAY_KEY) === '1');

  setAutoplay(v: boolean): void { this.autoplay.set(v); store.set(AUTOPLAY_KEY, v ? '1' : '0'); }

  set(s: QueueState): void { this.state.set({ ...s, ids: [...s.ids] }); }

  /** A replay opened outside the list: no Next, no chaining. */
  clear(): void { this.state.set(null); }

  /** Next session id after `current`, fetching the following page of the list when the queue runs out. */
  async next(project: string, current: string): Promise<string | null> {
    const start = this.state();
    if (!start || start.project !== project || !start.ids.includes(current)) return null;
    let s: QueueState = start;
    let n = nextInQueue(s.ids, current);
    // A page can bring only sessions already queued (the sort values move): keep paging until a new one or the end.
    while (!n && s.nextCursor) {
      const page = await this.api.sessions(project, { ...s.query, cursor: s.nextCursor });
      if (this.state() !== s) return null; // another list replaced the queue meanwhile
      const seen = new Set(s.ids), ids: string[] = [...s.ids];
      for (const { id } of page.items) if (!seen.has(id)) { seen.add(id); ids.push(id); }
      s = { ...s, ids, nextCursor: page.nextCursor };
      this.state.set(s);
      n = nextInQueue(ids, current);
    }
    return n;
  }

  /** Peek without fetching (enables the "Next" button). */
  hasNext(project: string, current: string): boolean {
    const s = this.state();
    return !!s && s.project === project && s.ids.includes(current) && (nextInQueue(s.ids, current) !== null || s.nextCursor !== null);
  }
}
