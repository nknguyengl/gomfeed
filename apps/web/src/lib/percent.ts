/**
 * Scores travel as 0–1 between the hub and the app; people read and type them as percent. These
 * convert at the edge of a form or a label, so the API and the database never see a percent.
 */

/** A 0–1 score as the percent typed in a form: one decimal at most, no trailing zeros (0.6 → "60", 0.333 → "33.3"). */
export function percentText(score: number): string {
  return String(Math.round(score * 1000) / 10);
}

/**
 * The 0–1 score a person typed as percent ("60", "60%", "33,5"), or `null` when it is not a number
 * from 0 to 100. Kept to four decimals so 33.3 reads back as 0.333, not 0.33299999999999996.
 */
export function scoreOfPercent(text: string): number | null {
  const trimmed = text.trim().replace(/\s*%$/, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const percent = Number(trimmed);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return Math.round(percent * 100) / 10000;
}
