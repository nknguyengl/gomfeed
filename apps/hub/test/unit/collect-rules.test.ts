import { describe, expect, it } from 'vitest';
import { hourIn, nextReadOpening, readRefusal, withinHours } from '../../src/modules/accounts/domain/account-rules.ts';
import { redditFeedUrl, rsshubPathOf, withLimit } from '../../src/modules/collect/domain/rsshub-routes.ts';
import {
  canonicalParams,
  checkSourceSpec,
  EMPTY_STREAK_THRESHOLD,
  emptyStreakWarning,
  isEdit,
  memberReadMessage,
  planNextRun,
  runWarningsOf,
} from '../../src/modules/collect/domain/source-rules.ts';

describe('source spec', () => {
  it('normalizes params: trimmed, defaults filled, empty optional ones dropped', () => {
    expect(checkSourceSpec({ channel: 'threads', action: 'search', backend: 'public', params: { q: '  web  ' } })).toEqual({ ok: true, params: { q: 'web', type: 'recent' } });
    expect(canonicalParams({ type: 'recent', q: 'web' })).toEqual({ q: 'web', type: 'recent' });
    expect(Object.keys(canonicalParams({ type: 'recent', q: 'web' }))).toEqual(['q', 'type']);
  });

  it('rejects unknown actions, backends the action does not allow, unknown and missing params', () => {
    expect(checkSourceSpec({ channel: 'facebook', action: 'nope', backend: 'public', params: {} })).toMatchObject({ ok: false, message: expect.stringContaining('no action') });
    expect(checkSourceSpec({ channel: 'facebook', action: 'feed', backend: 'public', params: {} })).toMatchObject({ ok: false, message: expect.stringContaining('cannot be a public source') });
    expect(checkSourceSpec({ channel: 'facebook', action: 'group', backend: 'public', params: { group: 'g', extra: '1' } })).toMatchObject({ ok: false, message: expect.stringContaining('extra') });
    expect(checkSourceSpec({ channel: 'facebook', action: 'group', backend: 'public', params: {} })).toMatchObject({ ok: false, message: expect.stringContaining('group') });
    expect(checkSourceSpec({ channel: 'facebook', action: 'constructor', backend: 'public', params: {} })).toMatchObject({ ok: false });
  });

  it('keeps the name of the reading tool out of the error a member sees', () => {
    expect(memberReadMessage(null)).toBeNull();
    expect(memberReadMessage('RSSHub request threw: timeout')).toBe('the reader request threw: timeout');
    expect(memberReadMessage('opencli exited 1; rsshub-worker died')).toBe('the reader exited 1; the reader-worker died');
    expect(memberReadMessage('OPENCLI_HOME is not set')).toBe('the reader_HOME is not set');
    expect(memberReadMessage('The group is private')).toBe('The group is private');
  });

  it('rejects a param of dots only, which would name another RSSHub route', () => {
    for (const group of ['.', '..', ' ... ']) {
      expect(checkSourceSpec({ channel: 'facebook', action: 'group', backend: 'public', params: { group } })).toMatchObject({ ok: false, message: expect.stringContaining('dots') });
    }
    expect(checkSourceSpec({ channel: 'facebook', action: 'group', backend: 'public', params: { group: 'a.b' } })).toMatchObject({ ok: true });
  });
});

describe('rsshub routes', () => {
  it('builds route paths with encoded segments and the item limit', () => {
    expect(rsshubPathOf('facebook', 'group', { group: 'my group' })).toBe('/facebook/group/my%20group');
    expect(rsshubPathOf('reddit', 'subreddit', { sub: 'r/webdev' })).toBe('/collector-reddit/sub/webdev');
    expect(rsshubPathOf('threads', 'user', { user: '@someone' })).toBe('/threads/someone');
    expect(rsshubPathOf('facebook', 'feed', {})).toBeNull();
    // Only dots once the prefix is dropped would climb to another route.
    expect(rsshubPathOf('threads', 'user', { user: '@..' })).toBeNull();
    expect(rsshubPathOf('reddit', 'subreddit', { sub: 'r/..' })).toBeNull();
    expect(rsshubPathOf('threads', 'user', { user: '@' })).toBeNull();
    expect(checkSourceSpec({ channel: 'threads', action: 'user', backend: 'public', params: { user: '@..' } })).toMatchObject({ ok: false });
    expect(checkSourceSpec({ channel: 'reddit', action: 'subreddit', backend: 'public', params: { sub: 'r/..' } })).toMatchObject({ ok: false });
    expect(rsshubPathOf('reddit', 'subreddit', { sub: 'r/a..b' })).toBe('/collector-reddit/sub/a..b');
    expect(withLimit('/a', 5)).toBe('/a?limit=5');
    expect(withLimit('/a?x=1', 5)).toBe('/a?x=1&limit=5');
    expect(redditFeedUrl('search', 'cần làm web')).toBe('https://www.reddit.com/search.rss?q=c%E1%BA%A7n%20l%C3%A0m%20web&sort=new');
  });
});

describe('planNextRun', () => {
  const at = new Date('2026-11-25T00:00:00.000Z');
  const minutesAfter = (d: Date) => (d.getTime() - at.getTime()) / 60_000;

  it('backs off route failures exponentially, capped at a day', () => {
    const plan = planNextRun({ everyMinutes: 60, failCount: 1, emptyCount: 0 }, { code: 'UPSTREAM_BROKEN', fetched: 0, hadItemsBefore: true }, at);
    expect(plan).toMatchObject({ failCount: 2, emptyStreak: false });
    expect(minutesAfter(plan.nextRunAt)).toBe(240);
    const capped = planNextRun({ everyMinutes: 60, failCount: 10, emptyCount: 0 }, { code: 'TIMEOUT', fetched: 0, hadItemsBefore: true }, at);
    expect(minutesAfter(capped.nextRunAt)).toBe(24 * 60);
  });

  it('jitters by ±20 % and resets the failure count on success', () => {
    const early = planNextRun({ everyMinutes: 100, failCount: 3, emptyCount: 0 }, { code: null, fetched: 2, hadItemsBefore: true }, at, () => 0);
    const late = planNextRun({ everyMinutes: 100, failCount: 3, emptyCount: 0 }, { code: null, fetched: 2, hadItemsBefore: true }, at, () => 1);
    expect([minutesAfter(early.nextRunAt), minutesAfter(late.nextRunAt)]).toEqual([80, 120]);
    expect(early.failCount).toBe(0);
  });

  it('other errors keep both counters', () => {
    expect(planNextRun({ everyMinutes: 60, failCount: 2, emptyCount: 1 }, { code: 'RATE_LIMITED', fetched: 0, hadItemsBefore: true }, at)).toMatchObject({ failCount: 2, emptyCount: 1 });
  });

  it('an empty streak only counts once the source has produced items', () => {
    const run = { code: null, fetched: 0, hadItemsBefore: true };
    let state = { everyMinutes: 60, failCount: 0, emptyCount: 0 };
    let plan = planNextRun(state, run, at);
    for (let i = 1; i < EMPTY_STREAK_THRESHOLD; i++) {
      state = { ...state, emptyCount: plan.emptyCount };
      plan = planNextRun(state, run, at);
    }
    expect(plan).toMatchObject({ emptyCount: EMPTY_STREAK_THRESHOLD, emptyStreak: true });
    expect(planNextRun({ everyMinutes: 60, failCount: 0, emptyCount: 0 }, { ...run, hadItemsBefore: false }, at).emptyCount).toBe(0);
    expect(planNextRun({ everyMinutes: 60, failCount: 0, emptyCount: 5 }, { ...run, fetched: 1 }, at).emptyCount).toBe(0);
  });
});

describe('run warnings', () => {
  it('an empty streak is a code with the count, never a sentence', () => {
    expect(emptyStreakWarning(4)).toEqual({ code: 'EMPTY_STREAK', n: 4 });
  });

  it('turns warnings stored as sentences into codes and keeps other sentences as they are', () => {
    expect(
      runWarningsOf([
        'EMPTY_STREAK: 3 empty runs in a row, the route or page layout may have changed',
        'skipped item without id: https://example.com/a',
        'EMPTY_STREAK',
        'skipped item without id: ',
        '2 bài không có ngày đăng',
      ]),
    ).toEqual([{ code: 'SKIPPED_ITEMS', n: 2 }, { code: 'EMPTY_STREAK', n: 3 }, { code: 'EMPTY_STREAK' }, '2 bài không có ngày đăng']);
    expect(runWarningsOf([])).toEqual([]);
    expect(runWarningsOf(['EMPTY_STREAKS are rare'])).toEqual(['EMPTY_STREAKS are rare']);
  });
});

describe('isEdit', () => {
  it('a changed text is an edit; an empty or contained (partial) read is not', () => {
    expect(isEdit('cần làm web', 'cần làm web gấp')).toBe(true);
    expect(isEdit('cần làm web', '  cần làm web ')).toBe(false);
    expect(isEdit('cần làm web gấp', '')).toBe(false);
    expect(isEdit('cần làm web gấp, liên hệ', 'cần làm web')).toBe(false);
  });
});

describe('account read guard hours', () => {
  it('reads the local hour of the account zone, whatever the process zone', () => {
    // 00:30 UTC is 07:30 in Ho Chi Minh City: before an [8, 22] window. 01:30 UTC is 08:30: inside.
    expect(hourIn('Asia/Ho_Chi_Minh', new Date('2026-11-25T00:30:00Z'))).toBe(7);
    expect(hourIn('Asia/Ho_Chi_Minh', new Date('2026-11-25T01:30:00Z'))).toBe(8);
    expect(hourIn('Not/AZone', new Date('2026-11-25T01:30:00Z'))).toBe(1);
  });

  it('wraps windows past midnight and refuses locked, off-hours and capped accounts', () => {
    expect([withinHours([8, 22], 8), withinHours([8, 22], 22), withinHours([22, 6], 23), withinHours([22, 6], 6), withinHours(null, 3)]).toEqual([true, false, true, false, true]);
    const base = { locked: false, hours: [8, 22] as const, hour: 9, runsToday: 0, dailyRunCap: 3 };
    expect(readRefusal(base)).toBeNull();
    expect(readRefusal({ ...base, locked: true })).toBe('locked');
    expect(readRefusal({ ...base, hour: 7 })).toBe('off-hours');
    expect(readRefusal({ ...base, runsToday: 3 })).toBe('daily-cap');
  });

  it('finds when a refused account opens again: lock end, next active hour, next local day', () => {
    const tz = 'Asia/Ho_Chi_Minh';
    const base = { timeZone: tz, lockedUntil: null, hours: null, runsToday: 0, runsDay: null, dailyRunCap: 3 };
    const at = new Date('2026-11-25T03:07:00Z'); // 10:07 local
    expect(nextReadOpening({ ...base, at })).toEqual(at);
    // Locked until 05:20 UTC: open from the lock's end exactly.
    expect(nextReadOpening({ ...base, at, lockedUntil: new Date('2026-11-25T05:20:00Z') })).toEqual(new Date('2026-11-25T05:20:00Z'));
    // Window [20, 22) local: 20:00 local is 13:00 UTC.
    expect(nextReadOpening({ ...base, at, hours: [20, 22] })).toEqual(new Date('2026-11-25T13:00:00Z'));
    // Cap used today (local 2026-11-25): the next local midnight, 17:00 UTC.
    expect(nextReadOpening({ ...base, at, runsToday: 3, runsDay: '2026-11-25' })).toEqual(new Date('2026-11-25T17:00:00Z'));
    // Locked past the window's end and capped: the window of the next day.
    expect(
      nextReadOpening({ ...base, at, hours: [8, 9], lockedUntil: new Date('2026-11-25T02:30:00Z'), runsToday: 3, runsDay: '2026-11-25' }),
    ).toEqual(new Date('2026-11-26T01:00:00Z'));
    // A half-hour zone lands on its own hour start.
    expect(nextReadOpening({ ...base, timeZone: 'Asia/Kolkata', at, hours: [20, 22] })).toEqual(new Date('2026-11-25T14:30:00Z'));
    expect(nextReadOpening({ ...base, at, dailyRunCap: 0 })).toBeNull();
  });
});
