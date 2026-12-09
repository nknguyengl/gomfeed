import { isKnownTimeZone, localDay, localMonth } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';
import { postStateOf } from '../../src/modules/leads/domain/post-state.ts';
import {
  dispatchTime,
  expiredSlotsBefore,
  findSlot,
  groupKeyOf,
  rampedLimits,
  rampUpUntil,
  type SlotRequest,
} from '../../src/modules/outreach/domain/slot-rules.ts';
import { postIdempotencyKey, uuidv5 } from '../../src/modules/outreach/app/post-key.ts';

const TZ = 'Asia/Ho_Chi_Minh';
const at = (iso: string) => new Date(iso);
const limits = { perHour: 2, perDay: 8, minGapMinutes: 15, jitterMinutes: 10 };

function request(overrides: Partial<SlotRequest>): SlotRequest {
  return {
    now: at('2026-11-26T03:00:00Z'), // 10:00 local
    timeZone: TZ,
    hours: [8, 22],
    limits,
    perGroupPerDay: null,
    accountSlots: [],
    groupSlots: [],
    random: () => 0,
    horizonHours: 24,
    ...overrides,
  };
}

describe('findSlot', () => {
  it('takes now when the budget is free and the hour is open', () => {
    expect(findSlot(request({}))?.toISOString()).toBe('2026-11-26T03:00:00.000Z');
  });

  it('moves a late-night approval to the next local morning', () => {
    // 23:30 local
    const slot = findSlot(request({ now: at('2026-11-26T16:30:00Z') }));
    expect(slot?.toISOString()).toBe('2026-11-27T01:00:00.000Z'); // 08:00 local
  });

  it('keeps the minimum gap plus the jitter after the last slot', () => {
    const last = at('2026-11-26T03:00:00Z');
    const noJitter = findSlot(request({ accountSlots: [last] }));
    expect(noJitter?.toISOString()).toBe('2026-11-26T03:15:00.000Z');
    const fullJitter = findSlot(request({ accountSlots: [last], random: () => 0.99 }));
    expect(fullJitter?.toISOString()).toBe('2026-11-26T03:25:00.000Z');
  });

  it('respects the rolling hour', () => {
    const slots = [at('2026-11-26T03:00:00Z'), at('2026-11-26T03:15:00Z')];
    const slot = findSlot(request({ accountSlots: slots }));
    expect(slot?.toISOString()).toBe('2026-11-26T04:00:00.000Z');
  });

  it('spreads ten approvals apart', () => {
    const slots: Date[] = [];
    for (let i = 0; i < 10; i++) {
      const slot = findSlot(request({ accountSlots: slots, limits: { ...limits, perDay: 20 } }));
      expect(slot).not.toBeNull();
      slots.push(slot!);
    }
    for (let i = 1; i < slots.length; i++) {
      expect(slots[i]!.getTime() - slots[i - 1]!.getTime()).toBeGreaterThanOrEqual(15 * 60_000);
    }
    for (const slot of slots) {
      const inHour = slots.filter((t) => t >= slot && t.getTime() < slot.getTime() + 3_600_000);
      expect(inHour.length).toBeLessThanOrEqual(2);
    }
  });

  it('moves to the next local day when the day is full, and gives up past the horizon', () => {
    const day = [0, 1, 2, 3].map((h) => at(`2026-11-26T0${h * 2 + 1}:00:00Z`));
    const full = findSlot(request({ accountSlots: day, limits: { ...limits, perDay: 4 } }));
    expect(full?.toISOString()).toBe('2026-11-27T01:00:00.000Z');
    expect(findSlot(request({ accountSlots: day, limits: { ...limits, perDay: 4 }, horizonHours: 12 }))).toBeNull();
  });

  it('counts the group across the workspace', () => {
    const slot = findSlot(request({ perGroupPerDay: 1, groupSlots: [at('2026-11-26T02:00:00Z')] }));
    expect(slot?.toISOString()).toBe('2026-11-27T01:00:00.000Z');
  });

  it('wraps active hours past midnight', () => {
    const slot = findSlot(request({ hours: [22, 6], now: at('2026-11-26T03:00:00Z') }));
    expect(slot?.toISOString()).toBe('2026-11-26T15:00:00.000Z'); // 22:00 local
  });
});

describe('ramp-up', () => {
  it('halves the limits for 14 days, at least 1', () => {
    const created = at('2026-11-20T00:00:00Z');
    expect(rampUpUntil(created, at('2026-11-26T00:00:00Z'))?.toISOString()).toBe('2026-12-04T00:00:00.000Z');
    expect(rampUpUntil(created, at('2026-12-05T00:00:00Z'))).toBeNull();
    expect(rampedLimits({ ...limits, perHour: 1 }, true)).toEqual({ ...limits, perHour: 1, perDay: 4 });
    expect(rampedLimits(limits, false)).toBe(limits);
  });
});

describe('local calendar', () => {
  it('finds the local day and month in the workspace zone', () => {
    const day = localDay(TZ, at('2026-11-26T18:00:00Z')); // 01:00 on the 27th local
    expect(day.start.toISOString()).toBe('2026-11-26T17:00:00.000Z');
    expect(day.end.toISOString()).toBe('2026-11-27T17:00:00.000Z');
    const month = localMonth(TZ, at('2026-11-30T18:00:00Z')); // already December local
    expect(month.start.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(month.end.toISOString()).toBe('2026-12-31T17:00:00.000Z');
  });

  it('handles a day that is 23 hours long', () => {
    const day = localDay('America/New_York', at('2026-03-08T12:00:00Z'));
    expect(day.end.getTime() - day.start.getTime()).toBe(23 * 3_600_000);
  });
});

describe('group keys and idempotency', () => {
  it('reads Facebook groups and subreddits from the URL', () => {
    expect(groupKeyOf('facebook', 'https://www.facebook.com/groups/12345/posts/678')).toBe('facebook:group:12345');
    expect(groupKeyOf('reddit', 'https://www.reddit.com/r/WebDev/comments/abc/x')).toBe('reddit:r:webdev');
    expect(groupKeyOf('facebook', 'https://www.facebook.com/someone/posts/1')).toBeNull();
    expect(groupKeyOf('x', 'not a url')).toBeNull();
  });

  it('derives a stable version-5 key per attempt', () => {
    // RFC 4122 test vector: the DNS namespace and "www.example.com".
    expect(uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
    const lead = '0a6c3c55-62f4-4a5e-9a9f-5d0b6b0d2a11';
    expect(postIdempotencyKey(lead, 1)).toBe(postIdempotencyKey(lead, 1));
    expect(postIdempotencyKey(lead, 1)).not.toBe(postIdempotencyKey(lead, 2));
  });
});

describe('dispatchTime', () => {
  const now = at('2026-11-26T03:00:00Z'); // 10:00 local
  const base = { now, timeZone: TZ, hours: [8, 22] as [number, number], limits, started: [], waiting: [], random: () => 0, horizonHours: 24 };
  const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

  it('lets a write start now when it fits the writes that really started', () => {
    expect(dispatchTime(base)).toBeNull();
    expect(dispatchTime({ ...base, started: [minutes(-15)] })).toBeNull();
    // A slot still waiting does not hold back a write that is due.
    expect(dispatchTime({ ...base, waiting: [minutes(5)] })).toBeNull();
  });

  it('holds back a write too close to the last start, clear of the slots still waiting', () => {
    expect(dispatchTime({ ...base, started: [minutes(-5)] })).toEqual(minutes(10));
    // 15 minutes after the waiting slot would make three in an hour (perHour 2): an hour after the start.
    expect(dispatchTime({ ...base, started: [minutes(-5)], waiting: [minutes(10)] })).toEqual(minutes(55));
    // perHour 2: two starts in the last hour push it to an hour after the first.
    expect(dispatchTime({ ...base, started: [minutes(-40), minutes(-20)] })).toEqual(minutes(20));
  });

  it('waits for the posting hours and adds the jitter', () => {
    const night = at('2026-11-26T16:30:00Z'); // 23:30 local
    expect(dispatchTime({ ...base, now: night })).toEqual(at('2026-11-27T01:00:00Z'));
    expect(dispatchTime({ ...base, now: night, random: () => 0.5 })).toEqual(at('2026-11-27T01:05:00Z'));
  });

  it('expires a write 24 hours after its slot', () => {
    expect(expiredSlotsBefore(now)).toEqual(at('2026-11-25T03:00:00Z'));
  });

  it('knows which zones it can read', () => {
    expect(isKnownTimeZone(TZ)).toBe(true);
    expect(isKnownTimeZone('Mars/Olympus')).toBe(false);
  });
});

describe('postStateOf', () => {
  const base = { reservation: 'held' as const, posted: false, verified: false };
  it('maps the job and what is recorded about it', () => {
    expect(postStateOf({ ...base, jobState: 'queued' })).toBe('scheduled');
    expect(postStateOf({ ...base, jobState: 'started' })).toBe('posting');
    expect(postStateOf({ ...base, jobState: 'unknown' })).toBe('unknown');
    expect(postStateOf({ ...base, jobState: 'unknown', reservation: 'released' })).toBe('failed');
    expect(postStateOf({ ...base, jobState: 'unknown', posted: true })).toBe('posted');
    expect(postStateOf({ ...base, jobState: 'succeeded', posted: true, verified: true })).toBe('verified');
    expect(postStateOf({ ...base, jobState: 'cancelled', reservation: 'released' })).toBe('cancelled');
    expect(postStateOf({ ...base, jobState: 'succeeded', reservation: 'extra', posted: false })).toBe('posted');
    // DUPLICATE: the comment recorded was already on the post; this attempt failed and gave its slot back.
    expect(postStateOf({ ...base, jobState: 'failed', reservation: 'released', posted: true })).toBe('failed');
    // A late failure of an attempt resolved as posted keeps the comment.
    expect(postStateOf({ ...base, jobState: 'failed', reservation: 'used', posted: true })).toBe('posted');
  });
});
