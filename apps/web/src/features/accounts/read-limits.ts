import { DEFAULT_READ_LIMITS, MAX_DAILY_RUN_CAP, ReadLimits } from '@gomfeed/contracts';

/** The hours offered when "All day" is unticked on an account that had none. */
const DEFAULT_HOURS: readonly [number, number] = [8, 22];

export const HOURS: readonly number[] = Array.from({ length: 24 }, (_, h) => h);

/** The read limits fields as typed: the cap is text until it is checked. */
export interface ReadLimitsDraft {
  dailyRunCap: string;
  allDay: boolean;
  start: number;
  end: number;
}

/** Why a limit was refused, as a message key under `accounts.limits.errors`. */
export type ReadLimitsIssue = 'wholeNumber' | 'atLeast' | 'atMost' | 'hoursDiffer';

export type ReadLimitsErrors = Partial<Record<'dailyRunCap' | 'activeHours', ReadLimitsIssue>>;

export type ReadLimitsResult = { ok: true; value: ReadLimits } | { ok: false; errors: ReadLimitsErrors };

export const DAILY_RUN_CAP_MIN = 1;

export function readLimitsDraftOf(limits: ReadLimits = DEFAULT_READ_LIMITS): ReadLimitsDraft {
  const [start, end] = limits.activeHours ?? DEFAULT_HOURS;
  return { dailyRunCap: String(limits.dailyRunCap), allDay: limits.activeHours === null, start, end };
}

/** Checks both fields so every error shows at once; the hours of an all-day draft are ignored. */
export function parseReadLimits(draft: ReadLimitsDraft): ReadLimitsResult {
  const errors: ReadLimitsErrors = {};
  const text = draft.dailyRunCap.trim();
  const cap = Number(text);
  if (!/^\d+$/.test(text)) errors.dailyRunCap = 'wholeNumber';
  else if (cap < DAILY_RUN_CAP_MIN) errors.dailyRunCap = 'atLeast';
  else if (cap > MAX_DAILY_RUN_CAP) errors.dailyRunCap = 'atMost';
  if (!draft.allDay && draft.start === draft.end) errors.activeHours = 'hoursDiffer';
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = ReadLimits.safeParse({ dailyRunCap: cap, activeHours: draft.allDay ? null : [draft.start, draft.end] });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, errors: { dailyRunCap: 'wholeNumber' } };
}

export function sameReadLimits(a: ReadLimits, b: ReadLimits): boolean {
  return a.dailyRunCap === b.dailyRunCap && a.activeHours?.[0] === b.activeHours?.[0] && a.activeHours?.[1] === b.activeHours?.[1];
}

/** `[start, end)` with end before start runs past midnight, 22 → 6. */
export const wrapsMidnight = (hours: readonly [number, number]) => hours[1] < hours[0];

export const formatHour = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** "08:00–22:00", or null for any hour. */
export const hourSpan = (hours: readonly [number, number] | null) => (hours ? `${formatHour(hours[0])}–${formatHour(hours[1])}` : null);
