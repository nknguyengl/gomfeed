import { describe, expect, it } from 'vitest';

import { parseWriteLimits, rampedLimit, writeLimitsDraftOf } from './write-limits';

describe('parseWriteLimits', () => {
  it('turns the typed fields into limits', () => {
    expect(parseWriteLimits({ perHour: ' 3 ', perDay: '10', minGapMinutes: '12', jitterMinutes: '0' })).toEqual({
      ok: true,
      value: { perHour: 3, perDay: 10, minGapMinutes: 12, jitterMinutes: 0 },
    });
  });

  it('flags each field out of the contract bounds or not a whole number', () => {
    expect(parseWriteLimits({ perHour: '0', perDay: '201', minGapMinutes: '1.5', jitterMinutes: '' })).toEqual({
      ok: false,
      errors: {
        perHour: { kind: 'range', min: 1, max: 50 },
        perDay: { kind: 'range', min: 1, max: 200 },
        minGapMinutes: { kind: 'whole' },
        jitterMinutes: { kind: 'whole' },
      },
    });
  });

  it('round-trips the limits it was given', () => {
    const limits = { perHour: 2, perDay: 8, minGapMinutes: 15, jitterMinutes: 10 };
    expect(parseWriteLimits(writeLimitsDraftOf(limits))).toEqual({ ok: true, value: limits });
  });
});

describe('rampedLimit', () => {
  it('halves a limit during the ramp-up, never below 1', () => {
    expect(rampedLimit(8, true)).toBe(4);
    expect(rampedLimit(3, true)).toBe(1);
    expect(rampedLimit(1, true)).toBe(1);
    expect(rampedLimit(8, false)).toBe(8);
  });
});
