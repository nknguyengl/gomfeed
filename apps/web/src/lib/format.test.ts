import { createFormatter } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { type AppLocale, FORMATS, TIME_ZONE } from '@/i18n/config';

import { formatCompact, formatCount, formatDate, formatDateTime, formatEvery, formatRelative } from './format';

const formatter = (locale: AppLocale) => createFormatter({ locale, timeZone: TIME_ZONE, formats: FORMATS });
const vi = formatter('vi');
const en = formatter('en');

const NOW = '2026-11-28T07:00:00Z';

describe('formatRelative', () => {
  it('says how long ago in each locale', () => {
    expect(formatRelative(vi, '2026-11-28T06:48:00Z', NOW)).toBe('12 phút trước');
    expect(formatRelative(en, '2026-11-28T06:48:00Z', NOW)).toBe('12 minutes ago');
  });
});

describe('formatDateTime', () => {
  it('writes the time in Vietnam, whatever the machine time zone', () => {
    // 23:30 UTC is 06:30 the next day in Ho Chi Minh City.
    expect(formatDateTime(vi, '2026-11-27T23:30:00Z')).toBe('06:30 28/11/2026');
    expect(formatDate(en, '2026-11-27T23:30:00Z')).toBe('11/28/2026');
  });
});

describe('formatCount', () => {
  it('groups digits the local way', () => {
    expect(formatCount(vi, 12840)).toBe('12.840');
    expect(formatCount(en, 12840)).toBe('12,840');
    expect(formatCompact(en, 12840)).toBe('12.8K');
  });
});

describe('formatEvery', () => {
  it('uses the largest whole unit', () => {
    expect(formatEvery(vi, 30)).toBe('30 phút');
    expect(formatEvery(vi, 120)).toBe('2 giờ');
    expect(formatEvery(vi, 1440)).toBe('1 ngày');
    expect(formatEvery(en, 30)).toBe('30m');
    expect(formatEvery(en, 120)).toBe('2h');
    expect(formatEvery(en, 90)).toBe('90m');
  });
});
