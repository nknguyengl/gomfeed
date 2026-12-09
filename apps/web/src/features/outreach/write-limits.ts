import { WriteLimits } from '@gomfeed/contracts';

/** The write limit fields in the order the form shows them. */
export const WRITE_LIMIT_FIELDS = ['perHour', 'perDay', 'minGapMinutes', 'jitterMinutes'] as const satisfies readonly (keyof WriteLimits)[];
export type WriteLimitField = (typeof WRITE_LIMIT_FIELDS)[number];

/** The write limits as typed: text until checked. */
export type WriteLimitsDraft = Record<WriteLimitField, string>;

/** Why a field was refused: not a whole number, or outside the contract's bounds. */
export type WriteLimitError = { kind: 'whole' } | { kind: 'range'; min: number; max: number };
export type WriteLimitsErrors = Partial<Record<WriteLimitField, WriteLimitError>>;
export type WriteLimitsResult = { ok: true; value: WriteLimits } | { ok: false; errors: WriteLimitsErrors };

export function writeLimitsDraftOf(limits: WriteLimits): WriteLimitsDraft {
  return {
    perHour: String(limits.perHour),
    perDay: String(limits.perDay),
    minGapMinutes: String(limits.minGapMinutes),
    jitterMinutes: String(limits.jitterMinutes),
  };
}

/** The bounds of one field, as the contract sets them. */
export function writeLimitBounds(field: WriteLimitField): { min: number; max: number } {
  const { minValue, maxValue } = WriteLimits.shape[field];
  return { min: minValue ?? 0, max: maxValue ?? Number.MAX_SAFE_INTEGER };
}

/** Checks every field against the contract's bounds, so each error shows next to its field. */
export function parseWriteLimits(draft: WriteLimitsDraft): WriteLimitsResult {
  const errors: WriteLimitsErrors = {};
  const numbers: Partial<Record<WriteLimitField, number>> = {};
  for (const field of WRITE_LIMIT_FIELDS) {
    const text = draft[field].trim();
    if (!/^\d+$/.test(text)) {
      errors[field] = { kind: 'whole' };
      continue;
    }
    const value = Number(text);
    if (WriteLimits.shape[field].safeParse(value).success) numbers[field] = value;
    else errors[field] = { kind: 'range', ...writeLimitBounds(field) };
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: WriteLimits.parse(numbers) };
}

/** During the ramp-up an account posts at half its limits, at least 1. */
export function rampedLimit(limit: number, rampUp: boolean): number {
  return rampUp ? Math.max(1, Math.floor(limit / 2)) : limit;
}
