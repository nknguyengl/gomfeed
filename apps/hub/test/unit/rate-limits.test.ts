import { describe, expect, it } from 'vitest';
import { VerifiedSecrets } from '../../src/modules/agents/app/verified-secrets.ts';
import { RateLimiter } from '../../src/platform/rate-limiter.ts';

const manualClock = () => {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe('rate limiter', () => {
  it('allows a full bucket, then refuses until tokens refill', () => {
    const clock = manualClock();
    const limiter = new RateLimiter(3, 100, clock.now);
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([true, true, true]);
    expect(limiter.take('a')).toBe(false);
    expect(limiter.exhausted('a')).toBe(true);
    clock.advance(20_000); // one token per 20 s at 3 per minute
    expect(limiter.exhausted('a')).toBe(false);
    expect(limiter.take('a')).toBe(true);
    expect(limiter.take('a')).toBe(false);
  });

  it('keeps one bucket per key and never refills above capacity', () => {
    const clock = manualClock();
    const limiter = new RateLimiter(2, 100, clock.now);
    limiter.take('a');
    limiter.take('a');
    expect(limiter.take('b')).toBe(true);
    clock.advance(10 * 60_000);
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([true, true, false]);
  });

  it('checking exhaustion takes nothing', () => {
    const limiter = new RateLimiter(1);
    expect(limiter.exhausted('a')).toBe(false);
    expect(limiter.exhausted('a')).toBe(false);
    expect(limiter.take('a')).toBe(true);
  });

  it('gives a refunded token back, never above capacity', () => {
    const limiter = new RateLimiter(2, 100, manualClock().now);
    limiter.take('a');
    limiter.take('a');
    limiter.refund('a');
    expect(limiter.take('a')).toBe(true);
    expect(limiter.take('a')).toBe(false);
    limiter.refund('b');
    expect([limiter.take('b'), limiter.take('b'), limiter.take('b')]).toEqual([true, true, false]);
  });

  it('drops the least recently used bucket beyond its key bound', () => {
    const clock = manualClock();
    const limiter = new RateLimiter(1, 2, clock.now);
    limiter.take('a');
    limiter.take('b');
    limiter.exhausted('a'); // touches a, so b is the oldest
    limiter.take('c');
    expect(limiter.take('b')).toBe(true); // forgotten, so full again
    expect(limiter.exhausted('c')).toBe(true);
  });

  it('refuses a non-positive limit', () => {
    expect(() => new RateLimiter(0)).toThrow(RangeError);
  });
});

describe('verified device secrets', () => {
  it('remembers a secret for the hash it was checked against, until the TTL', () => {
    const clock = manualClock();
    const cache = new VerifiedSecrets(60_000, 10, clock.now);
    expect(cache.has('agent', 'secret', 'hash-1')).toBe(false);
    cache.remember('agent', 'secret', 'hash-1');
    expect(cache.has('agent', 'secret', 'hash-1')).toBe(true);
    expect(cache.has('agent', 'other-secret', 'hash-1')).toBe(false);
    expect(cache.has('other-agent', 'secret', 'hash-1')).toBe(false);
    clock.advance(60_000);
    expect(cache.has('agent', 'secret', 'hash-1')).toBe(false);
  });

  it('misses once the stored hash changed', () => {
    const cache = new VerifiedSecrets();
    cache.remember('agent', 'secret', 'hash-1');
    expect(cache.has('agent', 'secret', 'hash-2')).toBe(false);
    // The stale entry is gone, even for the old hash.
    expect(cache.has('agent', 'secret', 'hash-1')).toBe(false);
  });

  it('keeps at most its bound, dropping the oldest', () => {
    const cache = new VerifiedSecrets(60_000, 2);
    cache.remember('a', 's', 'h');
    cache.remember('b', 's', 'h');
    cache.remember('c', 's', 'h');
    expect(cache.has('a', 's', 'h')).toBe(false);
    expect(cache.has('b', 's', 'h')).toBe(true);
    expect(cache.has('c', 's', 'h')).toBe(true);
  });
});
