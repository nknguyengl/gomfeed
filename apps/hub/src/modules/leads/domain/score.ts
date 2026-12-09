import { SCORE_WEIGHTS, type ScoreBreakdown } from '@gomfeed/contracts';

const HOUR_MS = 60 * 60 * 1000;

const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));

/** 1 for a post just made, falling linearly to 0 when it is `staleAfterHours` old (and staying there). */
export function freshness(postedAt: Date, now: Date, staleAfterHours: number): number {
  const ageHours = Math.max(0, now.getTime() - postedAt.getTime()) / HOUR_MS;
  return clampUnit(1 - ageHours / staleAfterHours);
}

/** The lead score: the weighted sum of the criteria (`SCORE_WEIGHTS`), rounded to 4 decimals. */
export function weightedScore(breakdown: ScoreBreakdown): number {
  let sum = 0;
  for (const key of Object.keys(SCORE_WEIGHTS) as (keyof ScoreBreakdown)[]) sum += SCORE_WEIGHTS[key] * clampUnit(breakdown[key]);
  return Math.round(clampUnit(sum) * 10_000) / 10_000;
}
