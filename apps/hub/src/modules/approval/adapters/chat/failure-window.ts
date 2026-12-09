/**
 * Failures within a sliding window per key (`limit` per `windowMs`), keeping at most `maxKeys`
 * keys (the least recently used goes first). For limits a token bucket expresses badly ("5 per
 * 10 minutes").
 */
export class FailureWindow {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
    private readonly clock: () => number = Date.now,
  ) {}

  exhausted(key: string): boolean {
    return this.recent(key).length >= this.limit;
  }

  record(key: string): void {
    const recent = this.recent(key);
    recent.push(this.clock());
    this.failures.delete(key);
    this.failures.set(key, recent);
    if (this.failures.size > this.maxKeys) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
  }

  private recent(key: string): number[] {
    const since = this.clock() - this.windowMs;
    return (this.failures.get(key) ?? []).filter((at) => at > since);
  }
}
