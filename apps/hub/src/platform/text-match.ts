/**
 * Lower case without Vietnamese diacritics, so "nguon" finds "Nguồn"; the same folding as the web
 * app's `foldText` (apps/web/src/lib/text-match.ts), so a filter matches the same rows on both sides.
 */
export function foldText(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/đ/gi, 'd').toLowerCase();
}

/** Whether every word of `query` appears somewhere in the fields; an empty query matches everything. */
export function matchesText(fields: readonly (string | null | undefined)[], query: string): boolean {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = foldText(fields.filter(Boolean).join(' '));
  return words.every((word) => haystack.includes(word));
}
