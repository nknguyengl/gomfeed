import { isExcludeKeyword, LeadExclusionCounts, LeadSettings, type LeadSettingsInput } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';

/** Most exclude keywords a workspace keeps, as the hub's schema allows. */
export const EXCLUDE_KEYWORDS_MAX = 50;

/** `GET /api/w/:ws/topics` (`lead:read`): the defaults until an admin saves. */
export const getLeadSettings = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/topics', LeadSettings, signal);

/** `PUT /api/w/:ws/topics` (`lead:configure`): replaces the whole settings. */
export const saveLeadSettings = (fetcher: HubFetcher, ws: string, input: LeadSettingsInput) =>
  wsHub(fetcher, ws).put('/topics', LeadSettings, input);

/** `GET /api/w/:ws/topics/exclusions` (`lead:configure`): how many recent posts each saved exclude keyword keeps out. */
export const getLeadExclusionCounts = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/topics/exclusions', LeadExclusionCounts, signal);

/**
 * `saved` with `added` after it: trimmed, without repeats (case aside, as the tag field counts
 * them) or single words the hub refuses, and cut to `EXCLUDE_KEYWORDS_MAX`.
 */
export function mergeExcludeKeywords(saved: readonly string[], added: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const word of [...saved, ...added]) {
    const entry = word.trim();
    if (!isExcludeKeyword(entry) || seen.has(entry.toLowerCase())) continue;
    seen.add(entry.toLowerCase());
    merged.push(entry);
  }
  return merged.slice(0, EXCLUDE_KEYWORDS_MAX);
}

/**
 * Adds `words` to the workspace's exclude keywords: reads the settings as saved now, so nothing
 * another admin saved meanwhile is lost, and saves them back with the merged list. The link and the
 * language are left out, so the hub keeps them. Answers the saved settings and the words that did
 * not fit under `EXCLUDE_KEYWORDS_MAX`; when no word is new, nothing is written.
 */
export async function addExcludeKeywords(
  fetcher: HubFetcher,
  ws: string,
  words: readonly string[],
): Promise<{ settings: LeadSettings; left: string[] }> {
  const current = await getLeadSettings(fetcher, ws);
  const excludeKeywords = mergeExcludeKeywords(current.excludeKeywords, words);
  const kept = new Set(excludeKeywords.map((k) => k.toLowerCase()));
  const left = words.map((w) => w.trim()).filter((w) => isExcludeKeyword(w) && !kept.has(w.toLowerCase()));
  const saved = new Set(current.excludeKeywords.map((k) => k.toLowerCase()));
  if (excludeKeywords.every((k) => saved.has(k.toLowerCase()))) return { settings: current, left };
  const settings = await saveLeadSettings(fetcher, ws, {
    industryId: current.industryId,
    keywords: current.keywords,
    minScore: current.minScore,
    staleAfterHours: current.staleAfterHours,
    serviceProfile: current.serviceProfile,
    assignmentRules: current.assignmentRules,
    excludeKeywords,
  });
  return { settings, left };
}
