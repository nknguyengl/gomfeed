import type { LeadSettings } from '@gomfeed/contracts';
import { or, sql, type SQL } from 'drizzle-orm';
import { items, itemTopics } from '../../collect/system.ts';

/**
 * Posts the lead check looks at and how their text is matched, shared by the screening and by the
 * count of posts each exclude keyword keeps out, so the two never disagree.
 */

/** When the post was made, else when it was first read; the expression of the `items_posted_or_seen_idx` index. */
export const postedOrSeen = sql<Date>`coalesce(${items.postedAt}, ${items.firstSeenAt})`.mapWith(items.firstSeenAt);

/** Posts young enough to be worth a lead: a lead of an older post would be stale at once. */
export const withinStaleWindow = (settings: Pick<LeadSettings, 'staleAfterHours'>) =>
  sql`${postedOrSeen} >= now() - make_interval(hours => ${settings.staleAfterHours}::int)`;

/** `text` contains `word`, without regard to case and Vietnamese diacritics. */
export const containsWord = (text: SQL | typeof items.text, word: SQL) =>
  sql`strpos(public.immutable_unaccent(lower(${text})), public.immutable_unaccent(lower(${word}))) > 0`;

/** The post's text contains one of `words`; never true for none. */
export const containsAny = (words: readonly string[]) =>
  sql`exists (select 1 from jsonb_array_elements_text(${JSON.stringify(words)}::jsonb) k(word) where ${containsWord(items.text, sql`k.word`)})`;

/**
 * What the workspace asks for: the classifier matched the post to its industry (needs `itemTopics`
 * joined at the item's current text revision), or the text contains one of its keywords.
 */
export const wanted = (settings: Pick<LeadSettings, 'industryId' | 'keywords'>) =>
  or(sql`${itemTopics.industryMatch} is true and ${itemTopics.industryId} = ${settings.industryId}::uuid`, containsAny(settings.keywords))!;

/** Not kept out by an exclude keyword. */
export const notExcluded = (settings: Pick<LeadSettings, 'excludeKeywords'>) => sql`not ${containsAny(settings.excludeKeywords)}`;
