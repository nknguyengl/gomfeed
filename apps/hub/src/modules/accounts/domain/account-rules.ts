import { SocialPlatform, type FeedSourceName } from '@gomfeed/contracts';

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
function formatIn(kind: 'day' | 'hour', timeZone: string, at: Date): string {
  const key = `${kind}\u0000${timeZone}`;
  let format = formats.get(key);
  if (!format) {
    const build = (tz: string) =>
      kind === 'day'
        ? new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
        : new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });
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

/** Hour of day (0–23) of `at` in `timeZone`, with the same UTC fallback as `dayIn`. */
export const hourIn = (timeZone: string, at: Date): number => Number(formatIn('hour', timeZone, at)) % 24;

/** `[start, end)` local hours; start > end wraps past midnight (`[22, 6]`); null is any hour. */
export function withinHours(hours: readonly [number, number] | null, hour: number): boolean {
  if (!hours) return true;
  const [start, end] = hours;
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

export type ReadRefusal = 'locked' | 'off-hours' | 'daily-cap';

/**
 * Whether the collector may read with an account now: not locked, inside its hours, below its
 * daily cap. `runsToday` must already be the count of the current day (0 on a new day).
 */
export function readRefusal(state: {
  locked: boolean;
  hours: readonly [number, number] | null;
  hour: number;
  runsToday: number;
  dailyRunCap: number;
}): ReadRefusal | null {
  if (state.locked) return 'locked';
  if (!withinHours(state.hours, state.hour)) return 'off-hours';
  if (state.runsToday >= state.dailyRunCap) return 'daily-cap';
  return null;
}

/** Every zone offset is a multiple of 15 minutes, so these steps land on each local hour start. */
const OPENING_STEP_MS = 15 * 60_000;
/** Past this the guard's state (lock, cap, hours) has surely changed; the caller falls back. */
const OPENING_HORIZON_MS = 3 * 24 * 60 * 60_000;

/**
 * The earliest instant from `at` at which `readRefusal` lets a read through, assuming nothing else
 * changes: the lock's end, the next active hour, or the next day when the cap is used up (all in
 * `timeZone`). Null when there is none within three days (an empty window, for instance).
 */
export function nextReadOpening(state: {
  at: Date;
  timeZone: string;
  lockedUntil: Date | null;
  hours: readonly [number, number] | null;
  runsToday: number;
  runsDay: string | null;
  dailyRunCap: number;
}): Date | null {
  const allows = (t: Date) =>
    readRefusal({
      locked: state.lockedUntil !== null && state.lockedUntil > t,
      hours: state.hours,
      hour: hourIn(state.timeZone, t),
      runsToday: state.runsDay === dayIn(state.timeZone, t) ? state.runsToday : 0,
      dailyRunCap: state.dailyRunCap,
    }) === null;
  const from = Math.max(state.at.getTime(), state.lockedUntil?.getTime() ?? 0);
  if (allows(new Date(from))) return new Date(from);
  const end = state.at.getTime() + OPENING_HORIZON_MS;
  for (let t = Math.floor(from / OPENING_STEP_MS) * OPENING_STEP_MS + OPENING_STEP_MS; t <= end; t += OPENING_STEP_MS) {
    if (allows(new Date(t))) return new Date(t);
  }
  return null;
}
