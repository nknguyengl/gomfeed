import { isWriteKind, stableMinutes, type JobKind, type JobState } from '@gomfeed/contracts';

/** An enrollment token is valid for one hour after it is shown. */
export const ENROLLMENT_TTL_SECONDS = 60 * 60;
/** A browser-login code waits this long for the CLI to exchange it. */
export const CLI_AUTHORIZATION_TTL_SECONDS = 5 * 60;
/** The agent is asked to rotate its device secret this long after the last rotation (checked in SQL). */
export const ROTATE_AFTER_DAYS = 90;
/** No poll or heartbeat for this long: the agent is shown offline. */
export const OFFLINE_AFTER_SECONDS = 120;
/** Members are alerted when comments wait on an agent not heard from for this long. */
export const OFFLINE_ALERT_AFTER_MINUTES = 30;
/** Checkpoints of this many accounts of one agent within `REST_WINDOW_MINUTES` make the whole machine rest. */
export const REST_AFTER_ACCOUNTS = 2;
export const REST_WINDOW_MINUTES = 15;
export const AGENT_REST_HOURS = 2;
/** After a rest the accounts of the machine start again up to this many minutes apart. */
const REST_SPREAD_MINUTES = 20;
/** A comment held back by a rest is not too old to post until this long after the rest ended. */
const REST_GRACE_MS = 60 * 60_000;
/** An ended rest is kept this long: well past the spread and the grace above. */
export const REST_KEPT_DAYS = 1;

/** A rest of an agent: when it was to end, and when an admin ended it earlier. */
interface Rest {
  restUntil: Date;
  clearedAt: Date | null;
}

/**
 * When the account may work again after its agent's rest: a few minutes after the end, fixed per
 * account, so the accounts of one machine do not all come back in the same minute. At once when an
 * admin ended the rest.
 */
export const restOpensAt = (rest: Rest, accountId: string): Date =>
  rest.clearedAt ?? new Date(rest.restUntil.getTime() + stableMinutes(`rest:${accountId}`, REST_SPREAD_MINUTES) * 60_000);

/** A comment waiting on this agent is late because of the rest, not stale. */
export const restExcusesDelay = (rest: Rest, now: Date): boolean => now.getTime() < (rest.clearedAt ?? rest.restUntil).getTime() + REST_GRACE_MS;

/** At most this many artifacts per job (the result lists at most ten). */
export const MAX_ARTIFACTS_PER_JOB = 10;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/;

/**
 * Semver order of two `MAJOR.MINOR.PATCH[-pre]` versions: negative, zero or positive. A
 * pre-release sorts before its release; pre-release tags compare by dot-separated identifiers.
 */
export function compareVersions(a: string, b: string): number {
  const pa = VERSION.exec(a);
  const pb = VERSION.exec(b);
  if (!pa || !pb) throw new TypeError('not a MAJOR.MINOR.PATCH version');
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return Math.sign(diff);
  }
  const [preA, preB] = [pa[4], pb[4]];
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1;
  const idsA = preA.split('.');
  const idsB = preB.split('.');
  for (let i = 0; i < Math.max(idsA.length, idsB.length); i++) {
    const [x, y] = [idsA[i], idsB[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny && Number(x) !== Number(y)) return Math.sign(Number(x) - Number(y));
    if (nx !== ny) return nx ? -1 : 1;
    if (!nx && x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Below the hub's minimum version: the agent gets no job until it updates. */
export const isOutdated = (version: string, minVersion: string): boolean => compareVersions(version, minVersion) < 0;

/**
 * Delay before a read job whose lease expired is offered again: exponential in the attempt
 * (15 s, 30 s, 60 s, … capped at 10 min) plus up to 50% jitter, so a crashing agent does not spin.
 */
export function requeueDelaySeconds(attempt: number, random: number): number {
  const base = Math.min(15 * 2 ** Math.max(0, attempt - 1), 600);
  return Math.round(base * (1 + 0.5 * Math.min(Math.max(random, 0), 1)));
}

/** A read job whose lease ran out (or that failed retryably) this many times is failed instead of offered again. */
export const MAX_READ_ATTEMPTS = 5;

/** Delay before a job the agent reported as a retryable failure is offered again: 30 s per attempt so far. */
export const retryDelaySeconds = (attempt: number): number => 30 * Math.max(1, attempt);

/**
 * A failed result the hub runs again instead of recording: the agent says it may be retried, the
 * job is not a write (a write is never retried after it was handed out), and attempts remain.
 */
export const shouldRetryFailure = (kind: JobKind, retryable: boolean, attempt: number): boolean =>
  retryable && !isWriteKind(kind) && attempt < MAX_READ_ATTEMPTS;

export type ExpiredLeaseAction = 'requeue' | 'unknown' | 'fail';

/**
 * What the reaper does with a job whose lease ran out. A read job is safe to run again. A write
 * job that never started has not touched the platform, so it is queued again under a new lease
 * token (the old lessee is fenced off). A write that started may have posted: it becomes
 * `unknown` and is verified, never retried blindly. A job that keeps losing its lease (an agent
 * that crashes on it) fails after `MAX_READ_ATTEMPTS`.
 */
export function expiredLeaseAction(
  kind: JobKind,
  state: Extract<JobState, 'leased' | 'started'>,
  attempt: number,
): ExpiredLeaseAction {
  if (isWriteKind(kind) && state === 'started') return 'unknown';
  return attempt >= MAX_READ_ATTEMPTS ? 'fail' : 'requeue';
}

export const TERMINAL_STATES: readonly JobState[] = ['succeeded', 'failed', 'unknown', 'cancelled'];
export const isTerminal = (state: JobState): boolean => TERMINAL_STATES.includes(state);
