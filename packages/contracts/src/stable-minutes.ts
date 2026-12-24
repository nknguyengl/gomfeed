/**
 * A whole number of minutes in `[0, max]` that looks random but is always the same for the same
 * key, in every process and after a restart: spreads out what would otherwise all happen at once.
 * Not for anything that must be hard to guess. FNV-1a, then mixed so that keys that differ only in
 * their last characters still land far apart.
 */
export function stableMinutes(key: string, max: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % (max + 1);
}
