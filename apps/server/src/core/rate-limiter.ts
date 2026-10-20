/** In-memory token buckets (one process, no Redis by design). */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; ts: number }>();

  /**
   * Takes one token from `key`'s bucket (refill `rate`/s, capacity `burst`).
   * Returns 0 when allowed, otherwise the seconds to wait (for Retry-After).
   */
  take(key: string, rate: number, burst = rate * 2, now = Date.now()): number {
    const b = this.buckets.get(key) ?? { tokens: burst, ts: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.ts) / 1000) * rate);
    b.ts = now;
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - b.tokens) / rate));
  }

  /** Drops buckets idle for `idleMs` (they would be full again anyway). */
  sweep(idleMs = 600_000, now = Date.now()) {
    for (const [k, b] of this.buckets) if (now - b.ts > idleMs) this.buckets.delete(k);
  }

  get size() {
    return this.buckets.size;
  }
}
