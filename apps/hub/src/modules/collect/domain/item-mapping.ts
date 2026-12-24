// Feed entries (RSSHub DataItems, OpenCLI rows) → collected items. Pure: ids, text and dates only.
import type { Channel, RunWarning } from '@gomfeed/contracts';
import { commentCountOf } from './comment-counts.ts';

/** One RSSHub route item, as the library returns it. */
export interface DataItem {
  title?: string;
  description?: string;
  link?: string;
  guid?: string;
  pubDate?: string | number | Date;
  author?: string | { name?: string }[];
  /** RSSHub's own field for a post's number of comments; only some routes fill it. */
  comments?: number;
  [key: string]: unknown;
}

/** A post as read from a feed, before it is stored; `raw` keeps the source entry verbatim. */
export interface CollectedItem {
  channel: Channel;
  nativeId: string;
  url: string;
  author: string | null;
  text: string;
  postedAt: string | null;
  /** Comments under the post at this read; null or absent when the feed shows no number, which is not zero. */
  comments?: number | null;
  raw: unknown;
}

/** Entries dropped from a read for lack of an id, as one warning; none when `count` is 0. */
const skippedItemsWarnings = (count: number): RunWarning[] => (count > 0 ? [{ code: 'SKIPPED_ITEMS', n: count }] : []);

export interface MappedFeed {
  items: CollectedItem[];
  /** Entries that could not be stored (no usable id), counted in one warning. */
  warnings: RunWarning[];
}

/**
 * Text Postgres accepts: drops NUL characters, which it refuses in `text` and `jsonb`, and replaces
 * a lone surrogate with U+FFFD. Feeds cut titles mid-emoji, and `jsonb` refuses the `\ud83d` escape
 * that JSON.stringify writes for half a pair. Either would fail the whole run's write.
 */
export const storableText = (s: string): string => s.replaceAll('\u0000', '').toWellFormed();

/** `storableText` over a JSON-like value: strings, array items, object keys and values. */
export function storableDeep(value: unknown): unknown {
  if (typeof value === 'string') return storableText(value);
  if (Array.isArray(value)) return value.map(storableDeep);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [storableText(k), storableDeep(v)]));
}

/** A collected item safe to store: every text column and `raw` pass `storableText`. */
function storable(item: CollectedItem): CollectedItem {
  return {
    ...item,
    nativeId: storableText(item.nativeId),
    url: storableText(item.url),
    author: item.author === null ? null : storableText(item.author),
    text: storableText(item.text),
    raw: storableDeep(item.raw),
  };
}

const ENTITIES: Record<string, string> ={ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML → plain text: block tags become newlines, other tags dropped, entities decoded, blank lines collapsed. */
export function htmlToText(html: string | undefined): string {
  if (!html) return '';
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function authorOf(it: DataItem): string | null {
  const a = it.author;
  if (typeof a === 'string') return a.trim() || null;
  if (Array.isArray(a)) return a.map((x) => x?.name).filter(Boolean).join(', ') || null;
  return null;
}

export function isoDate(v: DataItem['pubDate']): string | null {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Text of an item: description, else title (some routes put the whole post in title). */
export const textOf = (it: DataItem): string => htmlToText(it.description) || htmlToText(it.title);

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** Any parseable date string → ISO UTC, else null. */
export function isoOrNull(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

// Native ids. Every backend of a channel must yield the same id for the same post, so RSSHub and
// OpenCLI reads of it dedupe into one item.

/** RSSHub guid is "facebook:<post_id>". */
export const facebookIdFromGuid = (guid: string | undefined): string | null => guid?.match(/^facebook:(.+)$/)?.[1] ?? null;

// Order matters: a group post URL also contains /posts/.
const FACEBOOK_URL_IDS = [/\/groups\/[^/]+\/posts\/(\d+)/, /\/permalink\/(\d+)/, /story_fbid=(\d+)/, /\/posts\/(pfbid\w+)/, /\/videos\/(\d+)/, /\/reel\/(\d+)/];

export function facebookIdFromUrl(url: string | undefined): string | null {
  for (const re of FACEBOOK_URL_IDS) {
    const m = url?.match(re);
    if (m) return m[1]!;
  }
  return null;
}

/** Links look like https://www.threads.com/t/<code> or .../@user/post/<code>. */
export const threadsIdFromLink = (link: string | undefined): string | null => link?.match(/\/(?:t|post)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

/** Reddit fullname (t3_xxx): the Atom feeds' entry id and the home-feed row id alike. */
export const redditIdFromGuid = (guid: string | undefined): string | null => guid?.match(/^(t3_[a-z0-9]+)$/i)?.[1] ?? null;

/** RSSHub links carry the handle, not the DID; a handle change re-inserts the post once. */
export function blueskyIdFromLink(link: string | undefined): string | null {
  const m = link?.match(/\/profile\/([^/]+)\/post\/([^/?#]+)/);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Status urls look like https://x.com/<user>/status/<id>; the row id is the same numeric string. */
export function xIdOf(r: Record<string, unknown>, url: string): string | null {
  const id = typeof r.id === 'string' && /^\d+$/.test(r.id) ? r.id : null;
  return id ?? url.match(/\/status\/(\d+)/)?.[1] ?? null;
}

/** The shortcode in https://www.instagram.com/(p|reel)/<code>/. */
export const instagramIdOf = (url: string): string | null => url.match(/instagram\.com\/(?:p|reel)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

/** The hub's forum route guid is "forum:<site>:<thread id>"; the id is "<site>:<thread id>". */
export const forumIdFromGuid = (guid: string | undefined): string | null => guid?.match(/^forum:([a-z]+:\d+)$/)?.[1] ?? null;

/** The hub's YouTube route sets guid `youtube:<comment id>`. */
export const youtubeIdFromGuid = (guid: string | undefined): string | null => guid?.match(/^youtube:([A-Za-z0-9_.-]+)$/)?.[1] ?? null;

const RSSHUB_IDS: Record<Channel, (it: DataItem) => string | null> = {
  facebook: (it) => facebookIdFromGuid(it.guid),
  threads: (it) => threadsIdFromLink(it.link),
  reddit: (it) => redditIdFromGuid(it.guid),
  bluesky: (it) => blueskyIdFromLink(it.link),
  forum: (it) => forumIdFromGuid(it.guid),
  youtube: (it) => youtubeIdFromGuid(it.guid),
  // Only a member's agent reads TikTok.
  tiktok: () => null,
  x: () => null,
  instagram: () => null,
};

/** RSSHub items of a channel's route → items; entries without an id or link become warnings. */
export function mapRsshubItems(channel: Channel, data: readonly DataItem[]): MappedFeed {
  const items: CollectedItem[] = [];
  let skipped = 0;
  for (const it of data) {
    const nativeId = RSSHUB_IDS[channel](it);
    if (!nativeId || !it.link) {
      skipped++;
      continue;
    }
    items.push(storable({ channel, nativeId, url: it.link, author: authorOf(it), text: textOf(it), postedAt: isoDate(it.pubDate), comments: commentCountOf(it.comments), raw: it }));
  }
  return { items, warnings: skippedItemsWarnings(skipped) };
}

const OPENCLI_IDS: Record<Channel, (r: Record<string, unknown>, url: string) => string | null> = {
  facebook: (_r, url) => facebookIdFromUrl(url),
  threads: (_r, url) => threadsIdFromLink(url),
  reddit: (r) => (typeof r.id === 'string' ? redditIdFromGuid(r.id) : null),
  x: xIdOf,
  instagram: (_r, url) => instagramIdOf(url),
  bluesky: () => null,
  forum: () => null,
  youtube: () => null,
  // A row is one comment under a video; TikTok's comment ids are numbers.
  tiktok: (r) => (typeof r.comment_id === 'string' && /^\d+$/.test(r.comment_id) ? r.comment_id : null),
};

/** OpenCLI rows `{url, author, text, posted_at | created_at}` of a `read.feed` → items. */
export function mapFeedRows(channel: Channel, rows: readonly Record<string, unknown>[]): MappedFeed {
  const items: CollectedItem[] = [];
  let skipped = 0;
  for (const r of rows) {
    const url = str(r.url) ?? '';
    const nativeId = url ? OPENCLI_IDS[channel](r, url) : null;
    if (!nativeId) {
      skipped++;
      continue;
    }
    items.push(
      storable({ channel, nativeId, url, author: str(r.author), text: String(r.text ?? ''), postedAt: isoOrNull(r.posted_at ?? r.created_at), comments: commentCountOf(channel === 'x' ? r.replies : r.comments), raw: r }),
    );
  }
  return { items, warnings: skippedItemsWarnings(skipped) };
}
