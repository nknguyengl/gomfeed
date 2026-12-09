import { type ActiveHours, dayIn, hourIn, RAMP_UP_DAYS, type SocialPlatform, startOfNextLocalDay, type WriteLimits } from '@gomfeed/contracts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Every zone offset is a multiple of 15 minutes, so these steps land on each local hour start. */
const STEP_MS = 15 * MINUTE_MS;
/** Each round moves the candidate forward; a horizon of a day needs far fewer than this. */
const MAX_ROUNDS = 2_000;

/** A queued write not started this long after its slot is cancelled: by then the post is stale. */
export const WRITE_EXPIRES_AFTER_HOURS = 24;

/** Writes whose slot is before this instant have expired at `now`. */
export const expiredSlotsBefore = (now: Date): Date => new Date(now.getTime() - WRITE_EXPIRES_AFTER_HOURS * HOUR_MS);

/** What `findSlot` needs to place one comment of one account. */
export interface SlotRequest {
  now: Date;
  timeZone: string;
  hours: ActiveHours;
  /** In force for the account (already halved during ramp-up). */
  limits: WriteLimits;
  /** null: no per-group limit (or the post is in no group). */
  perGroupPerDay: number | null;
  /** Live slots (held, used or extra) of the account. */
  accountSlots: readonly Date[];
  /** Live slots in the post's group across the workspace. */
  groupSlots: readonly Date[];
  /** In [0, 1): picks the jitter. */
  random: () => number;
  horizonHours: number;
}

/**
 * The earliest instant at or after `now` where one more comment keeps the account inside its
 * budget: within the active hours (workspace time zone), at least `minGapMinutes` plus a random
 * jitter away from every other slot of the account, at most `perHour` in any 60 minutes, `perDay`
 * in one local day and `perGroupPerDay` in the group. Null when there is none within the horizon.
 */
export function findSlot(request: SlotRequest): Date | null {
  const { now, timeZone, hours, limits } = request;
  const jitter = Math.floor(clampUnit(request.random()) * (limits.jitterMinutes + 1));
  const gapMs = (limits.minGapMinutes + jitter) * MINUTE_MS;
  const end = now.getTime() + request.horizonHours * HOUR_MS;
  const taken = request.accountSlots.map((t) => t.getTime()).sort((a, b) => a - b);
  const group = request.groupSlots.map((t) => t.getTime());
  let candidate = now.getTime();

  for (let round = 0; round < MAX_ROUNDS && candidate <= end; round++) {
    if (!withinHours(hours, hourIn(timeZone, new Date(candidate)))) {
      const opening = nextOpening(timeZone, hours, candidate, end);
      if (opening === null) return null;
      candidate = opening;
      continue;
    }
    const close = taken.filter((t) => Math.abs(t - candidate) < gapMs);
    if (close.length > 0) {
      candidate = Math.max(...close) + gapMs;
      continue;
    }
    const crowded = crowdedHour(taken, candidate, limits.perHour);
    if (crowded !== null) {
      candidate = crowded + HOUR_MS;
      continue;
    }
    const day = dayIn(timeZone, new Date(candidate));
    const sameDay = (t: number) => dayIn(timeZone, new Date(t)) === day;
    const groupFull = request.perGroupPerDay !== null && group.filter(sameDay).length >= request.perGroupPerDay;
    if (taken.filter(sameDay).length >= limits.perDay || groupFull) {
      candidate = startOfNextLocalDay(timeZone, candidate);
      continue;
    }
    return new Date(candidate);
  }
  return null;
}

/** What `dispatchTime` needs to judge one write about to start. */
export interface DispatchRequest {
  now: Date;
  timeZone: string;
  hours: ActiveHours;
  limits: WriteLimits;
  /** When the account's other writes really started. */
  started: readonly Date[];
  /** Future slots of the account's other writes still waiting. */
  waiting: readonly Date[];
  random: () => number;
  horizonHours: number;
}

/**
 * Whether a write placed earlier may start at `now`: null when one more start then keeps the
 * account inside its hours, gap and limits against the writes that really started (a write held
 * back while its agent was away must not burst out with the others). Otherwise the next instant
 * that does, also clear of the slots still waiting, moved forward by a random jitter; the end of
 * the horizon when there is none before it.
 */
export function dispatchTime(request: DispatchRequest): Date | null {
  const { now, started, waiting, random, horizonHours } = request;
  const slot = (from: Date, accountSlots: readonly Date[], pick: () => number) =>
    findSlot({ ...request, now: from, perGroupPerDay: null, groupSlots: [], accountSlots, random: pick, horizonHours });
  if (slot(now, started, () => 0)?.getTime() === now.getTime()) return null;
  const taken = [...started, ...waiting];
  const first = slot(now, taken, random);
  if (first === null) return new Date(now.getTime() + horizonHours * HOUR_MS);
  const jitterMs = Math.floor(clampUnit(random()) * (request.limits.jitterMinutes + 1)) * MINUTE_MS;
  return slot(new Date(first.getTime() + jitterMs), taken, random) ?? first;
}

/**
 * The start of a 60-minute window around `candidate` that already holds `perHour` slots, so one
 * more would break the limit; null when every window has room. Windows start at `candidate` or at
 * a slot in the hour before it.
 */
function crowdedHour(taken: readonly number[], candidate: number, perHour: number): number | null {
  const starts = [...taken.filter((t) => t > candidate - HOUR_MS && t <= candidate), candidate];
  for (const start of starts) {
    const inside = taken.filter((t) => t >= start && t < start + HOUR_MS);
    if (inside.length >= perHour) return inside[0]!;
  }
  return null;
}

/** The first local hour start after `from` inside the hours; null past `end`. */
function nextOpening(timeZone: string, hours: ActiveHours, from: number, end: number): number | null {
  for (let t = Math.floor(from / STEP_MS) * STEP_MS + STEP_MS; t <= end; t += STEP_MS) {
    if (withinHours(hours, hourIn(timeZone, new Date(t)))) return t;
  }
  return null;
}

const clampUnit = (value: number) => (Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999_999) : 0);

/** `[start, end)` local hours; start > end wraps past midnight. */
const withinHours = ([start, end]: ActiveHours, hour: number): boolean => (start <= end ? hour >= start && hour < end : hour >= start || hour < end);

/** Until when an account created at `createdAt` is in ramp-up; null once it is over at `now`. */
export function rampUpUntil(createdAt: Date, now: Date): Date | null {
  const until = new Date(createdAt.getTime() + RAMP_UP_DAYS * DAY_MS);
  return until > now ? until : null;
}

/** Half the hourly and daily limits (at least 1) during ramp-up. */
export function rampedLimits(limits: WriteLimits, inRampUp: boolean): WriteLimits {
  if (!inRampUp) return limits;
  return { ...limits, perHour: Math.max(1, Math.floor(limits.perHour / 2)), perDay: Math.max(1, Math.floor(limits.perDay / 2)) };
}

/**
 * The community a post lives in, for the per-group limit: a Facebook group or a subreddit. Null
 * for anything else (a profile post, an unparseable URL).
 */
export function groupKeyOf(platform: SocialPlatform, url: string): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  if (platform === 'facebook') {
    const match = /^\/groups\/([^/]+)/i.exec(path);
    return match ? `facebook:group:${decodeURIComponent(match[1]!).toLowerCase()}` : null;
  }
  if (platform === 'reddit') {
    const match = /^\/r\/([^/]+)/i.exec(path);
    return match ? `reddit:r:${decodeURIComponent(match[1]!).toLowerCase()}` : null;
  }
  return null;
}
