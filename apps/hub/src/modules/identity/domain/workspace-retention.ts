import { WORKSPACE_RETENTION_DAYS } from '@gomfeed/contracts';

const DAY_MS = 86_400_000;

/** The moment a workspace deleted at `deletedAt` is removed for good. */
export function purgeAfter(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + WORKSPACE_RETENTION_DAYS * DAY_MS);
}

/**
 * Workspaces deleted before this are due for purge; those deleted at or after it can still be
 * restored. Computed here, not with `now()`: like better-auth's own dates, `deleted_at` is a
 * `timestamp` without time zone holding UTC, written from a JS `Date`, while `now()` would be read
 * in the session's time zone.
 */
export function purgeCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - WORKSPACE_RETENTION_DAYS * DAY_MS);
}
