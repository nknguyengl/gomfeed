// Facebook group discovery rules: group keys, the name filter, verdicts and retry planning. Pure.

/** A group is kept when at least this share of its sampled posts are buyer posts. */
export const GROUP_MIN_BUYER_RATE = 0.15;
/** Posts read from a candidate for its probe. */
export const GROUP_SAMPLE_POSTS = 20;
/** Fewer posts with text (or fewer scored posts) than this and the sample is not judged. */
export const GROUP_MIN_SAMPLE = 10;
/** Enabled discovery groups one industry's catalog holds at most. */
export const GROUP_INDUSTRY_CAP = 15;
/** Enabled discovery groups across the hub at most: the extra read load from one IP stays known. */
export const GROUP_HUB_CAP = 100;
/** Probes the hub starts in a day at most. */
export const GROUP_PROBES_PER_DAY = 150;
/** Candidates from account feeds that get their first probe in a week at most. */
export const GROUP_FEED_PROBES_PER_WEEK = 20;
/** A (group, industry) pair rejected or retired is not scored again for this long. */
export const GROUP_RESCORE_DAYS = 90;
/** An admitted group is reviewed this long after admission and after each review. */
export const GROUP_REVIEW_DAYS = 7;
/** Posts of the review window scored at a review at most, newest first. */
export const GROUP_REVIEW_SAMPLE = 40;
/** A group with fewer new posts than this in the review window is retired. */
export const GROUP_MIN_NEW_POSTS = 5;
/** An eligible group that found its industry full may still be admitted this long after its score. */
export const GROUP_WAITING_DAYS = 30;

const DAY_MS = 86_400_000;

/** The key admitted into the catalog: what `lookup.admit_group_source` accepts. */
const KEY = /^[a-z0-9._-]{2,100}$/;

/** Paths under `facebook.com/groups/` that are pages of Facebook, not groups. */
const RESERVED = new Set([
  'about',
  'browse',
  'category',
  'create',
  'discover',
  'explore',
  'feed',
  'groups',
  'invite',
  'joins',
  'learn',
  'notifications',
  'pending',
  'search',
  'your_groups',
]);

const GROUP_PATH = /(?:^|[/.])facebook\.com\/groups\/([^/?#\s]+)/i;

/**
 * The group key of a link to a group (`facebook.com/groups/<key>/…`, any subdomain) or of a bare
 * slug: lower-cased, URL-decoded, and only when it is a key the catalog accepts and not a page of
 * Facebook itself. Null otherwise.
 */
export function groupKeyOf(input: string): string | null {
  const raw = input.trim();
  const segment = raw.includes('/') ? GROUP_PATH.exec(raw)?.[1] : raw;
  if (!segment) return null;
  let key: string;
  try {
    key = decodeURIComponent(segment).toLowerCase();
  } catch {
    return null;
  }
  if (!KEY.test(key) || RESERVED.has(key) || /^[._-]+$/.test(key)) return null;
  return key;
}

/**
 * The key the group's own post links use, when most of them agree: the numeric id of a group
 * found by its vanity name, or the other way round. Null when no link names a group.
 */
export function canonicalGroupKey(urls: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const url of urls) {
    if (!url.includes('/groups/')) continue;
    const key = groupKeyOf(url);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) [best, bestCount] = [key, count];
  }
  return best;
}

/** Group names that announce something other than buyers: jobs, schools, second-hand sales. */
const NAME_FILTER = ['tuyển dụng', 'việc làm', 'tuyển sinh', 'sang nhượng', 'thanh lý'];

/** Lower case, no accents (`đ` → `d`), single spaces: how names are compared. */
export function foldName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const FOLDED_FILTER = NAME_FILTER.map((term) => ({ term, folded: foldName(term) }));

/** The filter term the group's name contains, accents ignored; null when none does. */
export function nameFilterHit(title: string | null | undefined): string | null {
  if (!title) return null;
  const name = ` ${foldName(title)} `;
  return FOLDED_FILTER.find(({ folded }) => name.includes(folded))?.term ?? null;
}

/** Whether a scored sample is judged at all, and whether it reaches the buyer rate. */
export function sampleVerdict(buyerPosts: number, sampleSize: number): 'not_judged' | 'eligible' | 'rejected' {
  if (sampleSize < GROUP_MIN_SAMPLE) return 'not_judged';
  return buyerPosts / sampleSize >= GROUP_MIN_BUYER_RATE ? 'eligible' : 'rejected';
}

/** `4/20 buyer posts`: the score as an operator reads it. */
export const scoreText = (buyerPosts: number, sampleSize: number): string => `${buyerPosts}/${sampleSize} buyer posts`;

/** A probe that ended without a score, and how many probes the candidate has had, this one included. */
export type ProbeFailure = 'unreadable' | 'too_few_posts';

/**
 * When a candidate whose probe failed is probed again: a first failure is retried after 7 days;
 * after that an unreadable group waits 90 days and a group with too few posts is not probed again.
 */
export function nextProbeAfter(failure: ProbeFailure, probeCount: number, now: Date): Date | null {
  if (probeCount <= 1) return new Date(now.getTime() + 7 * DAY_MS);
  return failure === 'unreadable' ? new Date(now.getTime() + GROUP_RESCORE_DAYS * DAY_MS) : null;
}

/** What a weekly review measured for one admitted group and industry. */
export interface ReviewMeasures {
  newPosts: number;
  /** The feed's reads are failing now (its consecutive failure count is above zero). */
  readsFailing: boolean;
  lastErrorCode: string | null;
}

/**
 * The review verdict. Only a dead group is retired: no posts because every read failed, or fewer
 * than GROUP_MIN_NEW_POSTS new posts in the window. The buyer rate never retires a group.
 */
export function reviewVerdict(m: ReviewMeasures): { verdict: 'kept' | 'retired'; reason: string } {
  if (m.newPosts === 0 && m.readsFailing) {
    return { verdict: 'retired', reason: `reads failed for ${GROUP_REVIEW_DAYS} days${m.lastErrorCode ? ` (${m.lastErrorCode})` : ''}` };
  }
  if (m.newPosts < GROUP_MIN_NEW_POSTS) return { verdict: 'retired', reason: `${m.newPosts} new posts in ${GROUP_REVIEW_DAYS} days` };
  return { verdict: 'kept', reason: `${m.newPosts} new posts in ${GROUP_REVIEW_DAYS} days` };
}
