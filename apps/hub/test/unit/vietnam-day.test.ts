import { describe, expect, it } from 'vitest';
import { vietnamDay } from '../../src/modules/leads/domain/vietnam-day.ts';

describe('vietnamDay', () => {
  it('counts the day from midnight in Vietnam', () => {
    expect(vietnamDay(new Date('2026-12-05T17:30:00Z'))).toEqual({ day: '2026-12-06', start: new Date('2026-12-05T17:00:00Z') });
    expect(vietnamDay(new Date('2026-12-05T16:59:59Z')).day).toBe('2026-12-05');
  });
});
