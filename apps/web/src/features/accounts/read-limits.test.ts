import { describe, expect, it } from 'vitest';

import { hourSpan, parseReadLimits, readLimitsDraftOf, type ReadLimitsDraft, sameReadLimits, wrapsMidnight } from './read-limits';

const draft = (patch: Partial<ReadLimitsDraft> = {}): ReadLimitsDraft => ({ ...readLimitsDraftOf(), ...patch });

describe('read limits drafts', () => {
  it('starts from the hub defaults: 30 runs a day at any hour', () => {
    expect(readLimitsDraftOf()).toEqual({ dailyRunCap: '30', allDay: true, start: 8, end: 22 });
  });

  it('carries the hours of an account that has some', () => {
    expect(readLimitsDraftOf({ dailyRunCap: 12, activeHours: [22, 6] })).toEqual({ dailyRunCap: '12', allDay: false, start: 22, end: 6 });
  });
});

describe('parseReadLimits', () => {
  it('gives null hours when the account reads all day, whatever the selects hold', () => {
    expect(parseReadLimits(draft({ dailyRunCap: ' 45 ', start: 3, end: 3 }))).toEqual({ ok: true, value: { dailyRunCap: 45, activeHours: null } });
  });

  it('keeps an overnight range as typed', () => {
    expect(parseReadLimits(draft({ allDay: false, start: 22, end: 6 }))).toEqual({ ok: true, value: { dailyRunCap: 30, activeHours: [22, 6] } });
  });

  it('checks the cap is a whole number between 1 and 500', () => {
    expect(parseReadLimits(draft({ dailyRunCap: '' }))).toEqual({ ok: false, errors: { dailyRunCap: 'wholeNumber' } });
    expect(parseReadLimits(draft({ dailyRunCap: '2.5' }))).toEqual({ ok: false, errors: { dailyRunCap: 'wholeNumber' } });
    expect(parseReadLimits(draft({ dailyRunCap: '0' }))).toEqual({ ok: false, errors: { dailyRunCap: 'atLeast' } });
    expect(parseReadLimits(draft({ dailyRunCap: '501' }))).toEqual({ ok: false, errors: { dailyRunCap: 'atMost' } });
    expect(parseReadLimits(draft({ dailyRunCap: '500' })).ok).toBe(true);
  });

  it('refuses an empty range and reports both errors together', () => {
    expect(parseReadLimits(draft({ dailyRunCap: '-1', allDay: false, start: 9, end: 9 }))).toEqual({
      ok: false,
      errors: { dailyRunCap: 'wholeNumber', activeHours: 'hoursDiffer' },
    });
  });
});

describe('read limits display', () => {
  it('compares both limits', () => {
    expect(sameReadLimits({ dailyRunCap: 30, activeHours: null }, { dailyRunCap: 30, activeHours: null })).toBe(true);
    expect(sameReadLimits({ dailyRunCap: 30, activeHours: [8, 22] }, { dailyRunCap: 30, activeHours: [8, 23] })).toBe(false);
    expect(sameReadLimits({ dailyRunCap: 30, activeHours: null }, { dailyRunCap: 30, activeHours: [0, 23] })).toBe(false);
  });

  it('spells the hours and tells a range past midnight', () => {
    expect(hourSpan(null)).toBeNull();
    expect(hourSpan([8, 22])).toBe('08:00–22:00');
    expect(wrapsMidnight([22, 6])).toBe(true);
    expect(wrapsMidnight([8, 22])).toBe(false);
  });
});
