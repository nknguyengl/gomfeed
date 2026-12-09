import type { useFormatter } from 'next-intl';

/** What `useFormatter()` (client) or `getFormatter()` (server) returns. */
export type Formatter = ReturnType<typeof useFormatter>;

type Moment = Date | string | number;

const toDate = (value: Moment): Date => (value instanceof Date ? value : new Date(value));

/** "12 phút trước" / "12 minutes ago", against a `now` the caller passes so server and client agree. */
export function formatRelative(format: Formatter, value: Moment, now: Moment): string {
  return format.relativeTime(toDate(value), toDate(now));
}

/** The exact time, for a `title` or tooltip next to a relative time. */
export function formatDateTime(format: Formatter, value: Moment): string {
  return format.dateTime(toDate(value), 'dateTime');
}

export function formatDate(format: Formatter, value: Moment): string {
  return format.dateTime(toDate(value), 'date');
}

/** A grouped count: 12.840 in Vietnamese, 12,840 in English. */
export function formatCount(format: Formatter, value: number): string {
  return format.number(value);
}

export function formatCompact(format: Formatter, value: number): string {
  return format.number(value, 'compact');
}

/**
 * How often a source runs, from its `everyMinutes`, in the largest whole unit:
 * "30 phút", "2 giờ", "1 ngày" in Vietnamese; "30m", "2h", "1d" in English.
 */
export function formatEvery(format: Formatter, everyMinutes: number): string {
  const [value, unit] =
    everyMinutes % 1440 === 0
      ? [everyMinutes / 1440, 'day']
      : everyMinutes % 60 === 0
        ? [everyMinutes / 60, 'hour']
        : [everyMinutes, 'minute'];
  return format.number(value, { style: 'unit', unit, unitDisplay: 'narrow' });
}
