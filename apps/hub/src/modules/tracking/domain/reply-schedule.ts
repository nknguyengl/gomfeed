/** Why a watch stopped checking its comment for replies. */
export type WatchStopReason = 'done' | 'comment_deleted' | 'post_missing' | 'account_gone' | 'failed';

/**
 * The comment (or its post) not found this many checks in a row is taken as gone: one miss may be
 * a page that loaded badly, a rate-limit page, or a shared post whose original was removed.
 */
export const MISSING_CHECKS_TO_STOP = 2;
/** After a first miss the comment (or post) is looked for again this soon, without counting a check. */
export const MISSING_RECHECK_MS = 60 * 60_000;
/** Failed checks in a row (retries already spent) before the watch gives up. */
export const MAX_CHECK_FAILURES = 5;
/**
 * A check that found the profile signed out (or signed in as another account) is tried again this
 * soon without counting a failure: the owner may sign back in.
 */
export const SIGNED_OUT_RECHECK_MS = 60 * 60_000;
/**
 * A watch still not through its checks this long past its last offset gives up (as failed),
 * whatever held it back: a profile signed out, an agent offline, an account locked for days.
 */
export const WATCH_GRACE_MS = 24 * 60 * 60_000;

/** True once the watch is past its last offset by WATCH_GRACE_MS: no check is worth starting any more. */
export function watchExpired(postedAt: Date, offsets: readonly number[], now: Date): boolean {
  return now.getTime() >= postedAt.getTime() + (offsets.at(-1) ?? 0) * 1000 + WATCH_GRACE_MS;
}
/** A failed check waits 2^(failures - 1) hours before the next one, at most this long. */
const MAX_FAILURE_DELAY_MS = 24 * 60 * 60_000;

/** What a watch knows when a check ends. */
export interface WatchState {
  postedAt: Date;
  /** Checks done so far. */
  step: number;
  missingSeen: number;
  failures: number;
}

/** What one finished check found. */
export type CheckOutcome = 'ok' | 'comment_missing' | 'post_missing' | 'failed' | 'signed_out';

/** The watch after a check: `nextCheckAt` null means it stopped, and `stoppedReason` says why. */
export interface WatchUpdate {
  step: number;
  missingSeen: number;
  failures: number;
  nextCheckAt: Date | null;
  stoppedReason: WatchStopReason | null;
  /** The comment is now taken as deleted. */
  commentDeleted: boolean;
}

/**
 * The step after a check that saw the comment: one more than before, or every offset already
 * past when the check ran late (a lock, the cap or an offline agent held it back), so missed
 * checks are not run one after another. `nextCheckAt` null once every offset is covered.
 */
export function nextStep(postedAt: Date, step: number, offsets: readonly number[], now: Date): { step: number; nextCheckAt: Date | null } {
  const elapsedSeconds = (now.getTime() - postedAt.getTime()) / 1000;
  const passed = offsets.filter((offset) => offset <= elapsedSeconds).length;
  const next = Math.min(Math.max(step + 1, passed), offsets.length);
  const offset = offsets[next];
  return { step: next, nextCheckAt: offset === undefined ? null : new Date(postedAt.getTime() + offset * 1000) };
}

/** The watch after a check ended with `outcome` at `now`. */
export function afterCheck(watch: WatchState, outcome: CheckOutcome, offsets: readonly number[], now: Date): WatchUpdate {
  const same = { step: watch.step, missingSeen: watch.missingSeen, failures: watch.failures };
  const stop = (reason: WatchStopReason, fields: Partial<WatchUpdate> = {}): WatchUpdate => ({
    ...same,
    nextCheckAt: null,
    stoppedReason: reason,
    commentDeleted: false,
    ...fields,
  });
  switch (outcome) {
    case 'ok': {
      const { step, nextCheckAt } = nextStep(watch.postedAt, watch.step, offsets, now);
      if (nextCheckAt === null) return stop('done', { step, missingSeen: 0, failures: 0 });
      return { step, missingSeen: 0, failures: 0, nextCheckAt, stoppedReason: null, commentDeleted: false };
    }
    case 'comment_missing':
    case 'post_missing': {
      // Either miss counts toward the same run: the last one says what is gone.
      const missingSeen = watch.missingSeen + 1;
      if (missingSeen >= MISSING_CHECKS_TO_STOP) {
        return outcome === 'post_missing'
          ? stop('post_missing', { missingSeen, failures: 0 })
          : stop('comment_deleted', { missingSeen, failures: 0, commentDeleted: true });
      }
      return { ...same, missingSeen, failures: 0, nextCheckAt: new Date(now.getTime() + MISSING_RECHECK_MS), stoppedReason: null, commentDeleted: false };
    }
    case 'signed_out': {
      if (watchExpired(watch.postedAt, offsets, now)) return stop('failed');
      return { ...same, nextCheckAt: new Date(now.getTime() + SIGNED_OUT_RECHECK_MS), stoppedReason: null, commentDeleted: false };
    }
    case 'failed': {
      const failures = watch.failures + 1;
      if (failures >= MAX_CHECK_FAILURES) return stop('failed', { failures });
      const delay = Math.min(2 ** (failures - 1) * 60 * 60_000, MAX_FAILURE_DELAY_MS);
      return { ...same, failures, nextCheckAt: new Date(now.getTime() + delay), stoppedReason: null, commentDeleted: false };
    }
  }
}
