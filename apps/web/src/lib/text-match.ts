/** Lower case without Vietnamese diacritics, so "nha dat" finds "Nhà Đất" the way the hub's unaccent search does. */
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
