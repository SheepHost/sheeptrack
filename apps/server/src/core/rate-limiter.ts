/** In-memory token buckets (one process, no Redis by design). */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; ts: number; fullAt: number }>();
  private takes = 0;

  /**
   * Takes `cost` tokens (default 1) from `key`'s bucket (refill `rate`/s, capacity `burst`).
   * Returns 0 when allowed, otherwise the seconds to wait (for Retry-After).
   */
  take(key: string, rate: number, burst = rate * 2, now = Date.now(), cost = 1): number {
    return this.check(key, rate, burst, now, cost).wait;
  }

  /** Same as take(), plus what a client needs to pace itself: tokens left and seconds until the bucket is full again. */
  check(key: string, rate: number, burst = rate * 2, now = Date.now(), cost = 1): { wait: number; remaining: number; resetSeconds: number } {
    burst = Math.max(1, burst); // a bucket that cannot hold one token (rate 0.2/s gives 0.4 by default) would refuse for ever
    // Self-cleaning: keys per e-mail/IP would otherwise grow forever.
    if (++this.takes % 1000 === 0) for (const [k, x] of this.buckets) if (x.fullAt <= now) this.buckets.delete(k);
    const b = this.buckets.get(key) ?? { tokens: burst, ts: now, fullAt: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.ts) / 1000) * rate);
    b.ts = now;
    this.buckets.set(key, b);
    const allowed = b.tokens >= cost;
    if (allowed) b.tokens -= cost; // all or nothing: a refused request takes no token
    b.fullAt = now + ((burst - b.tokens) / rate) * 1000; // a full bucket is the same as no bucket
    return {
      wait: allowed ? 0 : Math.max(1, Math.ceil((cost - b.tokens) / rate)),
      remaining: Math.floor(b.tokens),
      resetSeconds: Math.ceil((burst - b.tokens) / rate),
    };
  }

  /** Drops buckets idle for `idleMs` (they would be full again anyway). */
  sweep(idleMs = 600_000, now = Date.now()) {
    for (const [k, b] of this.buckets) if (now - b.ts > idleMs) this.buckets.delete(k);
  }

  get size() {
    return this.buckets.size;
  }
}
