/**
 * In-memory token buckets keyed by a string (a client IP): `perMinute` tokens of capacity, refilled
 * continuously. Per process, so with several hub processes the effective limit is a multiple; it
 * bounds abuse of expensive unauthenticated work, it is not an accounting tool. At most `maxKeys`
 * buckets are kept; the least recently used one is dropped first.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly refillPerMs: number;

  constructor(
    private readonly perMinute: number,
    private readonly maxKeys = 10_000,
    private readonly clock: () => number = Date.now,
  ) {
    if (!Number.isInteger(perMinute) || perMinute < 1) throw new RangeError('perMinute must be a positive integer');
    this.refillPerMs = perMinute / 60_000;
  }

  /** Takes one token for `key`; false (nothing taken) when its bucket is empty. */
  take(key: string): boolean {
    const bucket = this.current(key);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Gives back a token `take` took, for an attempt that turned out not to count (up to capacity). */
  refund(key: string): void {
    const bucket = this.current(key);
    bucket.tokens = Math.min(this.perMinute, bucket.tokens + 1);
  }

  /** True when `key` has no whole token left; takes nothing. */
  exhausted(key: string): boolean {
    return this.current(key).tokens < 1;
  }

  private current(key: string): { tokens: number; at: number } {
    const now = this.clock();
    const existing = this.buckets.get(key);
    const bucket = existing
      ? { tokens: Math.min(this.perMinute, existing.tokens + (now - existing.at) * this.refillPerMs), at: now }
      : { tokens: this.perMinute, at: now };
    // Re-inserting keeps the map in least-recently-used order.
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
    if (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
    return bucket;
  }
}
