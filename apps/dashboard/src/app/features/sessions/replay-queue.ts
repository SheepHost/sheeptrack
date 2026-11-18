import { Injectable, inject, signal } from '@angular/core';
import { ObserveApi } from '../../core/api-observe';
import { store } from '../../core/storage';
import { nextInQueue } from './sessions.logic';

type Query = Record<string, string | number | boolean | null | undefined>;
interface QueueState { project: string; ids: string[]; query: Query; nextCursor: string | null; playlist: string | null }

const AUTOPLAY_KEY = 'st.replay.autoplay';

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

  /** Next session id after `current`, fetching the following page of the list when the queue runs out. */
  async next(project: string, current: string): Promise<string | null> {
    const s = this.state();
    if (!s || s.project !== project || !s.ids.includes(current)) return null;
    const n = nextInQueue(s.ids, current);
    if (n || !s.nextCursor) return n;
    const page = await this.api.sessions(project, { ...s.query, cursor: s.nextCursor });
    const ids = [...s.ids, ...page.items.map((i) => i.id).filter((id) => !s.ids.includes(id))];
    this.state.set({ ...s, ids, nextCursor: page.nextCursor });
    return nextInQueue(ids, current);
  }

  /** Peek without fetching (enables the "Next" button). */
  hasNext(project: string, current: string): boolean {
    const s = this.state();
    return !!s && s.project === project && s.ids.includes(current) && (nextInQueue(s.ids, current) !== null || s.nextCursor !== null);
  }
}
