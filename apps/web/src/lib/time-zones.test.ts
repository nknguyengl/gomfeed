import { describe, expect, it } from 'vitest';

import { timeZoneLabel } from './time-zones';

describe('timeZoneLabel', () => {
  it('puts the GMT offset before the zone', () => {
    expect(timeZoneLabel('Asia/Saigon')).toBe('(GMT+7) Asia/Saigon');
    expect(timeZoneLabel('Asia/Kolkata')).toBe('(GMT+5:30) Asia/Kolkata');
  });

  it('takes the offset in force on the day', () => {
    expect(timeZoneLabel('Europe/Paris', new Date('2026-01-15T12:00:00Z'))).toBe('(GMT+1) Europe/Paris');
    expect(timeZoneLabel('Europe/Paris', new Date('2026-07-15T12:00:00Z'))).toBe('(GMT+2) Europe/Paris');
  });

  it('shows a zone it cannot read as typed', () => {
    expect(timeZoneLabel('Not/AZone')).toBe('Not/AZone');
  });
});
