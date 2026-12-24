import { describe, expect, it } from 'vitest';
import { minuteOfDayIn, nextReadOpening, readRefusal, windowShift, withinReadHours } from '../../src/modules/accounts/domain/account-rules.ts';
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

  describe('an empty read the agent explains', () => {
    const source = { everyMinutes: 60, failCount: 0, emptyCount: 0, suspectCount: 0 };
    const suspect = { code: null, fetched: 0, hadItemsBefore: true, empty: 'SUSPECT_EMPTY' } as const;
    const middle = () => 0.5;

    it('spaces out a source that had posts from the first suspicious read, capped at a day', () => {
      const first = planNextRun(source, suspect, at, middle);
      expect([first.suspectCount, minutesAfter(first.nextRunAt)]).toEqual([1, 120]);
      const second = planNextRun({ ...source, suspectCount: 1 }, suspect, at, middle);
      expect([second.suspectCount, minutesAfter(second.nextRunAt)]).toEqual([2, 240]);
      expect(minutesAfter(planNextRun({ ...source, suspectCount: 9 }, suspect, at, middle).nextRunAt)).toBe(24 * 60);
    });

    it('waits for the third suspicious read in a row when the source never had a post', () => {
      const never = { ...suspect, hadItemsBefore: false };
      expect([0, 1, 2].map((suspectCount) => minutesAfter(planNextRun({ ...source, suspectCount }, never, at, middle).nextRunAt))).toEqual([60, 60, 480]);
    });

    it('does not take normal empty reads for suspicious ones: six of them, then one slow page', () => {
      let state = source;
      for (let i = 0; i < 6; i++) {
        const plan = planNextRun(state, { code: null, fetched: 0, hadItemsBefore: true }, at, middle);
        expect([plan.suspectCount, minutesAfter(plan.nextRunAt)]).toEqual([0, 60]);
        state = { ...state, emptyCount: plan.emptyCount, suspectCount: plan.suspectCount };
      }
      expect(minutesAfter(planNextRun(state, suspect, at, middle).nextRunAt)).toBe(120);
    });

    it('never reads a slow source more often than its own schedule', () => {
      const weekly = { ...source, everyMinutes: 7 * 24 * 60 };
      expect(minutesAfter(planNextRun(weekly, suspect, at, middle).nextRunAt)).toBe(7 * 24 * 60);
      expect(minutesAfter(planNextRun(weekly, { ...suspect, empty: 'NOT_MEMBER' }, at, middle).nextRunAt)).toBe(7 * 24 * 60);
    });

    it('waits a day for an account that is not in the group', () => {
      const plan = planNextRun({ ...source, suspectCount: 2 }, { ...suspect, empty: 'NOT_MEMBER' }, at, middle);
      expect([plan.suspectCount, minutesAfter(plan.nextRunAt)]).toEqual([0, 24 * 60]);
    });

    it('forgets the suspicion once a read has posts or is plainly empty, and keeps it over a failed read', () => {
      const doubted = { ...source, suspectCount: 2 };
      expect(planNextRun(doubted, { code: null, fetched: 3, hadItemsBefore: true }, at).suspectCount).toBe(0);
      expect(planNextRun(doubted, { code: null, fetched: 0, hadItemsBefore: true }, at).suspectCount).toBe(0);
      for (const code of ['BROWSER_OFFLINE', 'TIMEOUT'] as const) expect(planNextRun(doubted, { code, fetched: 0, hadItemsBefore: true }, at).suspectCount).toBe(2);
    });

    it('does not blame the page layout for a read already explained', () => {
      const plan = planNextRun({ ...source, emptyCount: 5 }, suspect, at);
      expect(plan).toMatchObject({ emptyCount: 6, emptyStreak: false });
    });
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
  const HCM = 'Asia/Ho_Chi_Minh';
  const HOUR_MS = 60 * 60_000;
  const MINUTE_MS = 60_000;
  /** An account that starts exactly `late` minutes after hours `[start, …)` open on `day`. */
  const startingAfter = (late: number, day: string, windowHours: number): string => {
    for (let i = 0; ; i++) if (windowShift(`account-${i}`, day, windowHours).late === late) return `account-${i}`;
  };

  it('reads the local time of the account zone, whatever the process zone', () => {
    expect(minuteOfDayIn(HCM, new Date('2026-11-25T00:30:00Z'))).toBe(7 * 60 + 30);
    expect(minuteOfDayIn('Asia/Kathmandu', new Date('2026-11-25T01:30:00Z'))).toBe(7 * 60 + 15);
    expect(minuteOfDayIn(HCM, new Date('2026-11-25T17:05:00Z'))).toBe(5);
    expect(minuteOfDayIn('Not/AZone', new Date('2026-11-25T01:30:00Z'))).toBe(90);
  });

  it('refuses locked, off-hours and capped accounts', () => {
    const base = { locked: false, withinHours: true, runsToday: 0, dailyRunCap: 3 };
    expect(readRefusal(base)).toBeNull();
    expect(readRefusal({ ...base, locked: true })).toBe('locked');
    expect(readRefusal({ ...base, withinHours: false })).toBe('off-hours');
    expect(readRefusal({ ...base, runsToday: 3 })).toBe('daily-cap');
  });

  it('shifts a window by up to 20 minutes at each end: fixed for an account and day, different between accounts and days', () => {
    const accounts = Array.from({ length: 200 }, (_, i) => `account-${i}`);
    const lates = accounts.map((id) => windowShift(id, '2026-11-25', 14).late);
    expect(new Set(lates)).toEqual(new Set(Array.from({ length: 21 }, (_, i) => i)));
    expect(accounts.map((id) => windowShift(id, '2026-11-25', 14).late)).toEqual(lates);
    expect(accounts.map((id) => windowShift(id, '2026-11-26', 14).late)).not.toEqual(lates);
    expect(accounts.map((id) => windowShift(id, '2026-11-25', 14).early)).not.toEqual(lates);
    const short = accounts.map((id) => windowShift(id, '2026-11-25', 1));
    expect(Math.max(...short.flatMap((s) => [s.late, s.early]))).toBe(10);
  });

  it('never reads outside the hours that were set, nor misses the middle of them', () => {
    const local = (hhmm: string, day = '2026-11-25') => new Date(`${day}T${hhmm}:00+07:00`);
    for (let i = 0; i < 100; i++) {
      const day = { id: `account-${i}`, hours: [8, 22] as const };
      expect([local('07:59'), local('08:20'), local('21:39'), local('22:00')].map((at) => withinReadHours(day, HCM, at))).toEqual([false, true, true, false]);
      const night = { id: `account-${i}`, hours: [22, 6] as const };
      expect([local('21:59'), local('22:20'), local('23:59'), local('00:00', '2026-11-26'), local('05:39', '2026-11-26'), local('06:00', '2026-11-26')].map((at) => withinReadHours(night, HCM, at))).toEqual([
        false, true, true, true, true, false,
      ]);
      const hour = { id: `account-${i}`, hours: [9, 10] as const };
      expect([local('08:59'), local('09:10'), local('09:49'), local('10:00')].map((at) => withinReadHours(hour, HCM, at))).toEqual([false, true, true, false]);
      expect(withinReadHours({ id: `account-${i}`, hours: null }, HCM, local('03:00'))).toBe(true);
    }
  });

  it('keeps the shift of the evening past midnight: a night closes by the day it opened on', () => {
    const account = { id: 'account-1', hours: [22, 6] as const };
    const { early } = windowShift(account.id, '2026-11-25', 8);
    const closes = Date.parse('2026-11-26T06:00:00+07:00') - early * MINUTE_MS;
    expect(withinReadHours(account, HCM, new Date(closes - MINUTE_MS))).toBe(true);
    expect(withinReadHours(account, HCM, new Date(closes))).toBe(false);
  });

  it('two accounts shifted by 6 and 9 minutes open at 08:06 and 08:09, not at the same quarter of an hour', () => {
    const at = new Date('2026-11-25T03:00:00+07:00');
    const open = (late: number) =>
      nextReadOpening({ at, timeZone: HCM, lockedUntil: null, account: { id: startingAfter(late, '2026-11-25', 14), hours: [8, 22] }, runsToday: 0, runsDay: null, dailyRunCap: 3 });
    expect([open(6), open(9)]).toEqual([new Date('2026-11-25T08:06:00+07:00'), new Date('2026-11-25T08:09:00+07:00')]);
  });

  it('finds when a refused account opens again: lock end, next active hour, next local day', () => {
    const at = new Date('2026-11-25T03:07:00Z'); // 10:07 local
    const anyHour = { id: 'account-1', hours: null };
    const base = { timeZone: HCM, lockedUntil: null, account: anyHour, runsToday: 0, runsDay: null, dailyRunCap: 3 };
    /** Hours of an account that opens right on the hour that day. */
    const onTheHour = (hours: [number, number], day: string) => ({ id: startingAfter(0, day, hours[1] - hours[0]), hours });
    expect(nextReadOpening({ ...base, at })).toEqual(at);
    // Locked until 05:20 UTC: open from the lock's end exactly.
    expect(nextReadOpening({ ...base, at, lockedUntil: new Date('2026-11-25T05:20:00Z') })).toEqual(new Date('2026-11-25T05:20:00Z'));
    // Window [20, 22) local: 20:00 local is 13:00 UTC.
    expect(nextReadOpening({ ...base, at, account: onTheHour([20, 22], '2026-11-25') })).toEqual(new Date('2026-11-25T13:00:00Z'));
    // Cap used today (local 2026-11-25): the next local midnight, 17:00 UTC.
    expect(nextReadOpening({ ...base, at, runsToday: 3, runsDay: '2026-11-25' })).toEqual(new Date('2026-11-25T17:00:00Z'));
    // Locked past the window's end and capped: the window of the next day.
    expect(
      nextReadOpening({ ...base, at, account: onTheHour([8, 9], '2026-11-26'), lockedUntil: new Date('2026-11-25T02:30:00Z'), runsToday: 3, runsDay: '2026-11-25' }),
    ).toEqual(new Date('2026-11-26T01:00:00Z'));
    // A half-hour zone lands on its own hour start.
    expect(nextReadOpening({ ...base, timeZone: 'Asia/Kolkata', at, account: onTheHour([20, 22], '2026-11-25') })).toEqual(new Date('2026-11-25T14:30:00Z'));
    expect(nextReadOpening({ ...base, at, dailyRunCap: 0 })).toBeNull();
  });

  it('always opens at a minute the guard accepts, the first one, in any zone, window and season', () => {
    // Zones with 15, 30 and 45 minute offsets, and days on which their clocks change (Lord Howe by half an hour).
    const zones = [HCM, 'UTC', 'Asia/Kolkata', 'Asia/Kathmandu', 'Pacific/Chatham', 'Australia/Lord_Howe', 'America/New_York', 'Europe/London'];
    const starts = ['2026-11-25T03:07:21Z', '2026-03-07T20:41:00Z', '2026-03-28T22:13:00Z', '2026-04-04T09:02:00Z', '2026-10-03T11:50:00Z', '2026-10-31T23:59:59Z'];
    const windows: [number, number][] = [[8, 22], [9, 10], [22, 6], [23, 0], [0, 1], [1, 3], [2, 3]];
    for (const timeZone of zones)
      for (const start of starts)
        for (const hours of windows)
          for (let i = 0; i < 4; i++) {
            const at = new Date(start);
            const account = { id: `account-${i}`, hours };
            const opening = nextReadOpening({ at, timeZone, lockedUntil: null, account, runsToday: 0, runsDay: null, dailyRunCap: 3 });
            const where = `${timeZone} ${start} [${hours.join(', ')}] ${account.id}`;
            if (!opening) throw new Error(`no opening: ${where}`);
            expect(withinReadHours(account, timeZone, opening), where).toBe(true);
            expect(opening.getTime() - at.getTime(), where).toBeLessThan(49 * HOUR_MS);
            // Nothing earlier would have been accepted.
            if (opening > at) expect(withinReadHours(account, timeZone, new Date(opening.getTime() - MINUTE_MS)), where).toBe(false);
          }
  });
});
