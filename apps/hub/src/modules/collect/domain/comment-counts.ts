// How many comments a post had each time a normal read saw it again: a few marks, enough to see a fast rise.

/** One look at a post: the number of comments shown, and when (ISO). */
export type CommentCount = [count: number, at: string];

/** Marks older than this say nothing about how fast a post is growing now. */
export const COMMENT_COUNT_HOURS = 6;
/** Two feeds showing the same post minutes apart are one look. */
export const COMMENT_COUNT_GAP_MINUTES = 30;
export const COMMENT_COUNT_MAX = 12;

/** A counter as a feed reports it → a whole number, or null when the feed showed none. */
export function commentCountOf(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** The marks after a look that showed `count`; null when nothing changes (no counter shown, or too soon after the last). */
export function withCommentCount(marks: readonly CommentCount[], count: number | null | undefined, now: Date): CommentCount[] | null {
  if (count === null || count === undefined) return null;
  const last = marks.at(-1);
  if (last && now.getTime() - Date.parse(last[1]) < COMMENT_COUNT_GAP_MINUTES * 60_000) return null;
  const oldest = now.getTime() - COMMENT_COUNT_HOURS * 3_600_000;
  return [...marks.filter(([, at]) => Date.parse(at) >= oldest), [count, now.toISOString()] satisfies CommentCount].slice(-COMMENT_COUNT_MAX);
}
