/** Returns a wrapper that runs at most `n` calls at once; the others wait, first come first served. */
export function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active < n) active++;
    else await new Promise<void>((resolve) => queue.push(resolve)); // the releasing call hands its slot over
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next(); else active--;
    }
  };
}

/** Why a call was refused by `fairLimiter`: the whole queue is full, the key's share of it is full, or the wait was too long. */
export type BusyReason = 'queue_full' | 'key_queue_full' | 'wait_timeout';
export class BusyError extends Error {
  constructor(readonly reason: BusyReason) { super(`limiter busy: ${reason}`); }
}
/** The caller's signal fired while the call was still waiting for a slot. */
export class AbortedWhileWaiting extends Error {
  constructor() { super('aborted while waiting for a slot'); }
}

export interface FairLimiterOptions {
  /** Calls waiting in total (all keys) before new ones are refused. */
  maxQueue: number;
  /** Calls one key may have waiting: a single key cannot fill the whole queue. */
  maxQueuePerKey: number;
  /** Longest a call waits for a slot (ms). */
  waitMs: number;
}

/**
 * Like `limiter`, but the slots are shared fairly between keys (organizations): when a slot frees up, it goes to the oldest waiter of the
 * next key in a round robin, so a key with a long queue only gets one slot per turn while the others wait. The queue is bounded (in total and
 * per key), a call waits at most `waitMs`, and a call whose `signal` fires while it waits leaves the queue. Refusals throw `BusyError`.
 */
export function fairLimiter(n: number, o: FairLimiterOptions) {
  type Waiter = { go: () => void; fail: (e: Error) => void };
  let active = 0, queued = 0;
  /** Insertion order = turn order: the key served last goes to the back. */
  const waiting = new Map<string, Waiter[]>();

  const release = () => {
    const first = waiting.entries().next();
    if (first.done) { active--; return; }
    const [key, q] = first.value;
    const w = q.shift()!;
    queued--;
    waiting.delete(key);
    if (q.length) waiting.set(key, q); // back of the round
    w.go(); // the slot is handed over: `active` stays as it is
  };

  const acquire = (key: string, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(new AbortedWhileWaiting());
    if (active < n) { active++; return Promise.resolve(); }
    const mine = waiting.get(key);
    if (queued >= o.maxQueue) return Promise.reject(new BusyError('queue_full'));
    if ((mine?.length ?? 0) >= o.maxQueuePerKey) return Promise.reject(new BusyError('key_queue_full'));
    return new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
      const leave = () => {
        const q = waiting.get(key);
        const i = q ? q.indexOf(w) : -1;
        if (!q || i < 0) return false;
        q.splice(i, 1);
        queued--;
        if (!q.length) waiting.delete(key);
        return true;
      };
      const w: Waiter = { go: () => { done(); resolve(); }, fail: (e) => { done(); reject(e); } };
      const timer = setTimeout(() => { if (leave()) w.fail(new BusyError('wait_timeout')); }, o.waitMs);
      timer.unref();
      const onAbort = () => { if (leave()) w.fail(new AbortedWhileWaiting()); };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (mine) mine.push(w); else waiting.set(key, [w]);
      queued++;
    });
  };

  return Object.assign(async <T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    await acquire(key, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }, { stats: () => ({ active, queued }) });
}
