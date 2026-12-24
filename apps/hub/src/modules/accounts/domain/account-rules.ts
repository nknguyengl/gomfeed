import { SocialPlatform, stableMinutes, type FeedSourceName } from '@gomfeed/contracts';

/** Checkpoint locks get longer with each strike: 6 h, then 24 h, then 72 h (and 72 h after that). */
const LOCK_HOURS = [6, 24, 72] as const;

/** A rate limit from the platform pauses the account's reads for an hour. */
export const RATE_LIMIT_LOCK_HOURS = 1;

/** Lock length for the account's `strikes`-th checkpoint (1-based). */
export function checkpointLockHours(strikes: number): number {
  const index = Math.min(Math.max(strikes, 1), LOCK_HOURS.length) - 1;
  return LOCK_HOURS[index]!;
}

/** The platform a feed source reads; a test read must use a source of the account's platform. */
export function platformOfSource(source: FeedSourceName): SocialPlatform {
  return SocialPlatform.parse(source.split('.')[0]);
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone and shape, built once: the guard formats many instants per read. */
function formatIn(kind: 'day' | 'time', timeZone: string, at: Date): string {
  const key = `${kind}\u0000${timeZone}`;
  let format = formats.get(key);
  if (!format) {
    const build = (tz: string) =>
      kind === 'day'
        ? new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
        : new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    try {
      format = build(timeZone);
    } catch {
      format = build('UTC');
    }
    formats.set(key, format);
  }
  return format.format(at);
}

/**
 * `YYYY-MM-DD` of `at` in `timeZone`. Intl resolves legacy aliases such as `Asia/Saigon`; a zone
 * Intl does not know falls back to UTC instead of failing the request.
 */
export const dayIn = (timeZone: string, at: Date): string => formatIn('day', timeZone, at);

/** Minutes since midnight of the wall clock in `timeZone` at `at`, with the same UTC fallback as `dayIn`. */
export function minuteOfDayIn(timeZone: string, at: Date): number {
  const [hour, minute] = formatIn('time', timeZone, at).split(':').map(Number);
  return (hour! % 24) * 60 + minute!;
}

const DAY_MINUTES = 24 * 60;
/** An account starts up to this long after its window opens and stops up to this long before it closes. */
const WINDOW_SHIFT_MINUTES = 20;
/** For a window of one hour, so that most of it is left. */
const SHORT_WINDOW_SHIFT_MINUTES = 10;

const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 24 * 60 * 60_000).toISOString().slice(0, 10);

/**
 * How many minutes late an account starts and how many early it stops in the window that opens on
 * `day`: always the same for that account and day, different from its other days and from other
 * accounts, so the accounts of a workspace do not all start and stop at the same minute.
 */
export function windowShift(accountId: string, day: string, windowHours: number): { late: number; early: number } {
  const max = windowHours <= 1 ? SHORT_WINDOW_SHIFT_MINUTES : WINDOW_SHIFT_MINUTES;
  return { late: stableMinutes(`opens:${accountId}:${day}`, max), early: stableMinutes(`closes:${accountId}:${day}`, max) };
}

/** Local hours `[start, end)` in which an account reads; start > end runs past midnight (`[22, 6]`); null is any hour. */
export type ReadHours = readonly [number, number] | null;

/**
 * Whether `at` is inside the account's hours, narrowed by its shift. Hours that run past midnight
 * keep the shift of the day they opened on.
 */
export function withinReadHours(account: { id: string; hours: ReadHours }, timeZone: string, at: Date): boolean {
  if (!account.hours) return true;
  const [start, end] = account.hours;
  const length = ((end - start + 24) % 24) * 60;
  const minute = minuteOfDayIn(timeZone, at);
  const sinceOpening = (minute - start * 60 + DAY_MINUTES) % DAY_MINUTES;
  if (sinceOpening >= length) return false;
  const today = dayIn(timeZone, at);
  const shift = windowShift(account.id, minute < start * 60 ? dayBefore(today) : today, length / 60);
  return sinceOpening >= shift.late && sinceOpening < length - shift.early;
}

export type ReadRefusal = 'locked' | 'off-hours' | 'daily-cap';

/**
 * Whether the collector may read with an account now: not locked, inside its hours, below its
 * daily cap. `runsToday` must already be the count of the current day (0 on a new day).
 */
export function readRefusal(state: {
  locked: boolean;
  /** `withinReadHours` now. */
  withinHours: boolean;
  runsToday: number;
  dailyRunCap: number;
}): ReadRefusal | null {
  if (state.locked) return 'locked';
  if (!state.withinHours) return 'off-hours';
  if (state.runsToday >= state.dailyRunCap) return 'daily-cap';
  return null;
}

const MINUTE_MS = 60_000;
/** The search for an opening steps this far, then goes back to its first minute. Shorter than any narrowed window, also on a day the clocks change. */
const OPENING_STEP_MS = 15 * MINUTE_MS;
/** Past this the guard's state (lock, cap, hours) has surely changed; the caller falls back. */
const OPENING_HORIZON_MS = 3 * 24 * 60 * MINUTE_MS;

/**
 * The earliest minute from `at` at which `readRefusal` lets a read through, assuming nothing else
 * changes: the lock's end, the account's next opening, or the next day when the cap is used up (all
 * in `timeZone`). Null when there is none within three days (a cap of 0, for instance).
 */
export function nextReadOpening(state: {
  at: Date;
  timeZone: string;
  lockedUntil: Date | null;
  account: { id: string; hours: ReadHours };
  runsToday: number;
  runsDay: string | null;
  dailyRunCap: number;
}): Date | null {
  const allows = (t: number) => {
    const at = new Date(t);
    return (
      readRefusal({
        locked: state.lockedUntil !== null && state.lockedUntil > at,
        withinHours: withinReadHours(state.account, state.timeZone, at),
        runsToday: state.runsDay === dayIn(state.timeZone, at) ? state.runsToday : 0,
        dailyRunCap: state.dailyRunCap,
      }) === null
    );
  };
  const from = Math.max(state.at.getTime(), state.lockedUntil?.getTime() ?? 0);
  if (allows(from)) return new Date(from);
  const end = state.at.getTime() + OPENING_HORIZON_MS;
  for (let t = Math.floor(from / OPENING_STEP_MS + 1) * OPENING_STEP_MS; t <= end; t += OPENING_STEP_MS) {
    if (!allows(t)) continue;
    let opening = t;
    while (opening - MINUTE_MS > from && allows(opening - MINUTE_MS)) opening -= MINUTE_MS;
    return new Date(opening);
  }
  return null;
}
