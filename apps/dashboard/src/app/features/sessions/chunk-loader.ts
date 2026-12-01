/**
 * Downloads the replay chunks the player asks for, PARALLEL at a time, and hands each one over as soon as it arrives (the player puts them
 * back in order). Downloaded chunks stay cached, up to CACHE: a seek back to an earlier checkpoint is served without a new request.
 */
export class ChunkLoader {
  static readonly PARALLEL = 4;
  static readonly CACHE = 300;
  private readonly cache = new Map<number, unknown>();
  private readonly queue: number[] = [];
  private readonly inflight = new Set<number>();
  private readonly failed = new Set<number>();
  private gen = 0;

  constructor(
    /** Fetches the chunk at position i. */
    private readonly fetch: (i: number) => Promise<unknown>,
    private readonly deliver: (i: number, data: unknown) => void,
    private readonly onError: () => void,
  ) {}

  /** The player needs position i. */
  want(i: number): void {
    if (this.cache.has(i)) {
      const data = this.cache.get(i);
      this.cache.delete(i); this.cache.set(i, data); // most recently used goes last: the eviction below drops the least recently used
      this.deliver(i, data);
      return;
    }
    if (this.inflight.has(i) || this.queue.includes(i)) return;
    this.queue.push(i);
    this.drain();
  }

  /** Asks again for the chunks whose download failed. */
  retry(): void {
    const f = [...this.failed];
    this.failed.clear();
    for (const i of f) this.want(i);
  }

  /** Another session: drops the cache and ignores the downloads still running. */
  reset(): void {
    this.gen++;
    this.cache.clear(); this.queue.length = 0; this.inflight.clear(); this.failed.clear();
  }

  private drain(): void {
    while (this.inflight.size < ChunkLoader.PARALLEL && this.queue.length) {
      const i = this.queue.shift()!, gen = this.gen;
      this.inflight.add(i);
      let p: Promise<unknown>;
      try { p = this.fetch(i); } catch (e) { p = Promise.reject(e); } // a synchronous throw is a failed download too
      // The slot is released before delivering or reporting, so an immediate retry() from onError can request i again.
      p.then(
        (data) => {
          if (gen !== this.gen) return;
          this.inflight.delete(i);
          this.cache.set(i, data);
          if (this.cache.size > ChunkLoader.CACHE) this.cache.delete(this.cache.keys().next().value!);
          try { this.deliver(i, data); } finally { this.drain(); }
        },
        () => {
          if (gen !== this.gen) return;
          this.inflight.delete(i);
          this.failed.add(i);
          try { this.onError(); } finally { this.drain(); }
        },
      );
    }
  }
}
