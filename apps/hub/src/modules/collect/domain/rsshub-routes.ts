// Which RSSHub route reads a source, the hub's own routes (Reddit, forums, YouTube, TikTok), and RSSHub error messages → error codes.
import { YOUTUBE_KEEP_DAYS, type Channel, type ErrorCode, type SourceParams } from '@gomfeed/contracts';
import { decodeEntities, type DataItem } from './item-mapping.ts';

/** Namespace of the hub's Reddit routes: Reddit's own Atom feeds, fetched through RSSHub like any route. */
export const REDDIT_NAMESPACE = 'collector-reddit';

/** Namespace of the hub's forum route: a XenForo board's own RSS feed. */
export const FORUM_NAMESPACE = 'collector-forum';

/**
 * Host of each forum `site` the catalog allows. The hub only ever fetches these, so a source's
 * params can never point it at another address. A third XenForo forum is one line here plus its
 * name in the contract's `FORUM_SITES`.
 */
export const FORUM_SITES: Readonly<Record<string, string>> = {
  otofun: 'https://www.otofun.net.vn',
  voz: 'https://voz.vn',
};

const BOARD_NUMBER = /^\d{1,7}$/;

/** A 404 on one of the forum hosts; a 404 of another route keeps its own meaning. */
const FORUM_NOT_FOUND = new RegExp(`"(?:${Object.values(FORUM_SITES).map((h) => h.replace(/[.]/g, '\\.')).join('|')})/[^"]*": 404\\b`);

/** Namespace of the hub's YouTube routes: comments read through the YouTube Data API. */
export const YOUTUBE_NAMESPACE = 'collector-youtube';

/** Namespace of the hub's TikTok route: comments found by the TikTok reader on the private network. */
export const TIKTOK_NAMESPACE = 'collector-tiktok';

/** Longest keyword a TikTok search takes; the reader refuses longer ones. */
export const TIKTOK_QUERY_MAX = 100;

/** A YouTube channel id, as the Data API takes it (`UC` and 22 more characters). */
export const YOUTUBE_CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

/** The forum host of `site` when it is allowed and `board` is a board number; null otherwise. */
export function forumHost(site: string | undefined, board: string | undefined): string | null {
  const host = site !== undefined && Object.hasOwn(FORUM_SITES, site) ? FORUM_SITES[site]! : null;
  return host && board !== undefined && BOARD_NUMBER.test(board) ? host : null;
}

/**
 * One encoded path segment of an RSSHub route; null when it is empty or only dots, which would
 * name another route (`.`/`..` are not encoded, and the URL is normalised to the parent).
 */
function seg(value: string | undefined, prefix?: RegExp): string | null {
  const s = (prefix ? (value ?? '').replace(prefix, '') : (value ?? '')).trim();
  return s === '' || /^\.+$/.test(s) ? null : encodeURIComponent(s);
}

/** `${before}${segment}${after}`, or null without a segment. */
const route = (before: string, segment: string | null, after = ''): string | null => (segment === null ? null : `${before}${segment}${after}`);

/**
 * RSSHub route path of an `rsshub` source; null when the catalog has no RSSHub read for it, or
 * its params make no usable path segment.
 */
export function rsshubPathOf(channel: Channel, action: string, params: SourceParams): string | null {
  switch (`${channel}.${action}`) {
    case 'facebook.group':
      return route('/facebook/group/', seg(params.group));
    case 'threads.search':
      return route('/threads/search/', seg(params.q), `/serpType=${params.type ?? 'recent'}`);
    case 'threads.user':
      return route('/threads/', seg(params.user, /^@/));
    case 'reddit.subreddit':
      return route(`/${REDDIT_NAMESPACE}/sub/`, seg(params.sub, /^r\//));
    case 'reddit.search':
      return route(`/${REDDIT_NAMESPACE}/search/`, seg(params.q));
    case 'bluesky.search':
      return route('/bsky/keyword/', seg(params.q));
    case 'forum.board':
      return forumHost(params.site, params.board) ? `/${FORUM_NAMESPACE}/${params.site}/${params.board}` : null;
    case 'youtube.channel':
      return params.channel !== undefined && YOUTUBE_CHANNEL_ID.test(params.channel) ? `/${YOUTUBE_NAMESPACE}/channel/${params.channel}` : null;
    case 'youtube.search':
      return route(`/${YOUTUBE_NAMESPACE}/search/`, seg(params.q));
    case 'tiktok.search':
      return [...(params.q ?? '').trim()].length > TIKTOK_QUERY_MAX ? null : route(`/${TIKTOK_NAMESPACE}/search/`, seg(params.q));
    default:
      return null;
  }
}

/** The request path RSSHub gets: the route plus its item limit. */
export function withLimit(path: string, limit: number): string {
  return `${path}${path.includes('?') ? '&' : '?'}limit=${limit}`;
}

/** Starts the error of a YouTube read the operator must fix: no key, or one Google refuses. */
export const YOUTUBE_NOT_CONFIGURED_MESSAGE = 'YouTube reading is not configured';
const YOUTUBE_NOT_CONFIGURED = /YouTube reading is not configured/;

/** Starts the error of a TikTok read when the hub has no reader address. */
export const TIKTOK_NOT_CONFIGURED_MESSAGE = 'TikTok reading is not configured';
const TIKTOK_NOT_CONFIGURED = /TikTok reading is not configured/;

/**
 * What a failed TikTok read can be: the codes the reader answers, plus `UNREACHABLE` (no answer at
 * all) and `MALFORMED` (an answer that is not the reader's), which the hub's route names itself.
 * Each has a fixed message: the reader's own words, its address and its account never reach a run.
 */
const TIKTOK_READER_CODES = {
  BAD_QUERY: { code: 'UPSTREAM_BROKEN', text: 'the reader refused the keyword' },
  NEED_LOGIN: { code: 'NEED_SETUP', text: 'the reader is signed out of TikTok; the operator must renew its session' },
  BUSY: { code: 'RATE_LIMITED', text: 'the reader is busy with another read' },
  DAILY_LIMIT: { code: 'RATE_LIMITED', text: 'the reader has used its searches for today' },
  // TikTok answering nothing usually means it blocks the reader: the feed backs off as on any broken read.
  EMPTY: { code: 'UPSTREAM_BROKEN', text: 'TikTok answered no results' },
  TIMEOUT: { code: 'TIMEOUT', text: 'the read took too long' },
  UPSTREAM: { code: 'UPSTREAM_BROKEN', text: 'TikTok could not be read' },
  UNREACHABLE: { code: 'UPSTREAM_BROKEN', text: 'the reader could not be reached' },
  MALFORMED: { code: 'UPSTREAM_BROKEN', text: 'the reader gave an answer the hub cannot read' },
} as const satisfies Record<string, { code: ErrorCode; text: string }>;
export type TiktokReaderCode = keyof typeof TIKTOK_READER_CODES;

const isTiktokReaderCode = (value: unknown): value is TiktokReaderCode => typeof value === 'string' && Object.hasOwn(TIKTOK_READER_CODES, value);
const TIKTOK_READER_ERROR = /TikTok reader \[([A-Z_]+)\]/;

/** The message of a failed TikTok read, `TikTok reader [CODE]: …`; an unknown code reads as `UPSTREAM`. */
export function tiktokReaderError(code: unknown): string {
  const known = isTiktokReaderCode(code) ? code : 'UPSTREAM';
  return `TikTok reader [${known}]: ${TIKTOK_READER_CODES[known].text}`;
}

/**
 * The reader code a read's message carries: `NOT_CONFIGURED` when the hub has no reader address,
 * null for a message that is not a TikTok read's (RSSHub may wrap it, so the match is unanchored).
 */
export function tiktokReaderCodeOf(message: string): TiktokReaderCode | 'NOT_CONFIGURED' | null {
  if (TIKTOK_NOT_CONFIGURED.test(message)) return 'NOT_CONFIGURED';
  const code = message.match(TIKTOK_READER_ERROR)?.[1];
  return isTiktokReaderCode(code) ? code : null;
}

/** The reader's code for a status whose body named none. */
export function tiktokCodeOfStatus(status: number): TiktokReaderCode {
  if (status === 400) return 'BAD_QUERY';
  if (status === 401) return 'NEED_LOGIN';
  if (status === 429) return 'BUSY';
  if (status === 504) return 'TIMEOUT';
  return 'UPSTREAM';
}

// Real messages recorded while probing RSSHub routes. Unknown → UPSTREAM_BROKEN.
const ANON_UNREADABLE = /Cannot read properties of undefined \(reading 'to'\)/;
const ERROR_PATTERNS: [RegExp, ErrorCode][] = [
  [YOUTUBE_NOT_CONFIGURED, 'NEED_SETUP'], // the operator must set or fix HUB_YOUTUBE_API_KEY; no backoff
  [TIKTOK_NOT_CONFIGURED, 'NEED_SETUP'], // the operator must set HUB_TIKTOK_READER_URL; no backoff
  // Unanchored: RSSHub's error handler may wrap a route's message.
  [/YouTube API \w+: \d+ (?:quotaExceeded|dailyLimitExceeded)\b/, 'RATE_LIMITED'],
  [/YouTube API \w+: 404\b/, 'NOT_FOUND'],
  [ANON_UNREADABLE, 'NOT_FOUND'], // private group: the route finds no readable stories
  [/Facebook GraphQL failed: .*"node":null/, 'NOT_FOUND'],
  [/Facebook group .* not found/i, 'NOT_FOUND'],
  [FORUM_NOT_FOUND, 'NOT_FOUND'], // a forum board fetch: `[GET] "<url>": 404 Not Found`
  [/\b429\b|too many requests|rate.?limit|temporarily blocked/i, 'RATE_LIMITED'],
  [/timed? ?out|ETIMEDOUT|AbortError/i, 'TIMEOUT'],
];

export function mapRsshubError(message: string): ErrorCode {
  // A TikTok read names its own code: its fixed text must not fall into the generic patterns below.
  const tiktok = message.match(TIKTOK_READER_ERROR)?.[1];
  if (tiktok !== undefined) return isTiktokReaderCode(tiktok) ? TIKTOK_READER_CODES[tiktok].code : 'UPSTREAM_BROKEN';
  return ERROR_PATTERNS.find(([re]) => re.test(message))?.[1] ?? 'UPSTREAM_BROKEN';
}

/** True when the error means "exists but cannot be read anonymously" (most likely a private group). */
export const isAnonUnreadable = (message: string): boolean => ANON_UNREADABLE.test(message);

const tag = (xml: string, name: string): string | undefined =>
  xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1];

/** Parses a Reddit Atom feed into RSSHub DataItems; guid is the fullname (t3_xxx). */
export function parseRedditAtom(xml: string): DataItem[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    guid: tag(e!, 'id'),
    title: decodeEntities(tag(e!, 'title') ?? ''),
    link: e!.match(/<link[^>]*href="([^"]+)"/)?.[1],
    description: decodeEntities(tag(e!, 'content') ?? ''), // content type="html" is entity-escaped HTML
    author: tag(tag(e!, 'author') ?? '', 'name')?.replace(/^\/u\//, ''),
    pubDate: tag(e!, 'published') ?? tag(e!, 'updated'),
  }));
}

/** Reddit Atom URL a hub Reddit route reads. */
export function redditFeedUrl(kind: 'sub' | 'search', value: string): string {
  return kind === 'sub'
    ? `https://www.reddit.com/r/${encodeURIComponent(value)}/new/.rss`
    : `https://www.reddit.com/search.rss?q=${encodeURIComponent(value)}&sort=new`;
}

/** RSS URL of a forum board; the caller has checked `site` and `board` with `forumHost`. */
export function forumFeedUrl(host: string, board: string): string {
  return `${host}/forums/${board}/index.rss`;
}

/** Thread id of a XenForo thread link (`/threads/<slug>.<id>/`, voz's `/t/<slug>.<id>/`), else of a `urn:xenforo:thread:<id>` guid. */
function threadIdOf(link: string, guid: string | undefined): string | null {
  return link.match(/\.(\d+)\/?(?:[?#]|$)/)?.[1] ?? guid?.match(/^urn:xenforo:thread:(\d+)$/)?.[1] ?? null;
}

const cdata = (s: string | undefined): string => (s ?? '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');

/**
 * Parses a XenForo board's RSS into RSSHub DataItems, one per thread: the text is the title and
 * the first post, guid `forum:<site>:<thread id>` (empty when the link carries no id, so mapping
 * warns), the link without the feed's tracking query.
 */
export function parseForumRss(xml: string, site: string): DataItem[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, e]) => {
    const link = decodeEntities(cdata(tag(e!, 'link'))).trim().replace(/\?utm_[^#]*$/, '');
    const id = threadIdOf(link, tag(e!, 'guid')?.trim());
    const title = decodeEntities(cdata(tag(e!, 'title'))).trim();
    // XenForo writes `<br />` then a newline: keep one line break, not two.
    const body = cdata(tag(e!, 'content:encoded')).replace(/(<br\s*\/?>)\r?\n/gi, '$1');
    return {
      guid: id ? `forum:${site}:${id}` : undefined,
      title,
      link: link || undefined,
      description: `<p>${title.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</p>${body}`,
      author: decodeEntities(cdata(tag(e!, 'dc:creator'))).trim() || undefined,
      pubDate: tag(e!, 'pubDate')?.trim(),
    };
  });
}

/** Root of the YouTube Data API v3. The key goes in the `X-Goog-Api-Key` header, never in this URL. */
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';

/** URL of one YouTube Data API call. */
export function youtubeApiUrl(method: 'commentThreads' | 'videos' | 'search', params: Record<string, string>): string {
  return `${YOUTUBE_API}/${method}?${new URLSearchParams(params).toString()}`;
}

/** Reasons Google answers when the key is missing, wrong, restricted or its project lacks the API. */
const KEY_REASONS = new Set(['keyInvalid', 'accessNotConfigured', 'ipRefererBlocked', 'API_KEY_INVALID', 'API_KEY_SERVICE_BLOCKED']);

/** Reasons that mean the hub's whole quota is spent for now. */
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded']);

/**
 * True when a Data API error concerns only the one video asked about (comments off, gone, private):
 * a search skips that video. A key or quota error, or one without a reason, fails the whole read.
 */
export function youtubeVideoOnly(reason: string | null): boolean {
  return reason !== null && !KEY_REASONS.has(reason) && !QUOTA_REASONS.has(reason);
}

/** The first `reason` of a Data API error body, as Google names it (`quotaExceeded`, `commentsDisabled`); null when none. */
export function youtubeErrorReason(body: unknown): string | null {
  const error = typeof body === 'object' && body !== null && 'error' in body ? (body as { error: unknown }).error : null;
  if (typeof error !== 'object' || error === null) return null;
  const { errors, details } = error as { errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] };
  const reason = errors?.[0]?.reason ?? details?.find((d) => typeof d?.reason === 'string')?.reason;
  return typeof reason === 'string' && /^[A-Za-z_]{1,64}$/.test(reason) ? reason : null;
}

/**
 * The message of a failed Data API call: the method, the status and Google's reason, nothing it
 * echoed (no URL, no text that could carry the key). A key Google refuses reads as not configured.
 */
export function youtubeErrorMessage(method: string, status: number, reason: string | null): string {
  if ((status === 400 || status === 401 || status === 403) && reason !== null && KEY_REASONS.has(reason)) {
    return `${YOUTUBE_NOT_CONFIGURED_MESSAGE}: Google refused the key (${reason})`;
  }
  return `YouTube API ${method}: ${status} ${reason ?? 'error'}`;
}

interface CommentSnippet {
  videoId?: unknown;
  textDisplay?: unknown;
  textOriginal?: unknown;
  authorDisplayName?: unknown;
  publishedAt?: unknown;
}

interface CommentThread {
  snippet?: { videoId?: unknown; topLevelComment?: { id?: unknown; snippet?: CommentSnippet } };
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const escapeHtml = (s: string): string => s.replace(/[<&>]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'));

/** The `items` of a Data API list answer; empty when it has none. */
export function youtubeItems<T>(body: unknown): T[] {
  const items = typeof body === 'object' && body !== null && 'items' in body ? (body as { items: unknown }).items : null;
  return Array.isArray(items) ? (items as T[]) : [];
}

/** The video ids of a `commentThreads.list` answer, each once, in order. */
export function threadVideoIds(body: unknown): string[] {
  const ids = youtubeItems<CommentThread>(body).map((t) => text(t.snippet?.videoId ?? t.snippet?.topLevelComment?.snippet?.videoId));
  return [...new Set(ids.filter((id) => id !== ''))];
}

/** Video id → title, from a `videos.list` or `search.list` answer (search titles are entity-escaped). */
export function videoTitles(body: unknown): Map<string, string> {
  const titles = new Map<string, string>();
  for (const v of youtubeItems<{ id?: unknown; snippet?: { title?: unknown } }>(body)) {
    const id = typeof v.id === 'string' ? v.id : text((v.id as { videoId?: unknown } | undefined)?.videoId);
    const title = decodeEntities(text(v.snippet?.title)).trim();
    if (id !== '' && title !== '') titles.set(id, title);
  }
  return titles;
}

/**
 * The top-level comments of a `commentThreads.list` answer as RSSHub DataItems: guid
 * `youtube:<comment id>`, a link to the comment on its video, and a text that opens with the
 * video's title in brackets. Replies, and comments older than `YOUTUBE_KEEP_DAYS`, are not read.
 */
export function parseCommentThreads(body: unknown, titles: ReadonlyMap<string, string>, now: Date = new Date()): DataItem[] {
  const oldest = now.getTime() - YOUTUBE_KEEP_DAYS * 86_400_000;
  return youtubeItems<CommentThread>(body).flatMap((t) => {
    const top = t.snippet?.topLevelComment;
    const id = text(top?.id);
    const video = text(t.snippet?.videoId ?? top?.snippet?.videoId);
    if (id === '' || video === '') return [];
    // Older than the hub may keep: the purge would delete it, and the next read bring it back as new.
    const posted = Date.parse(text(top?.snippet?.publishedAt));
    if (Number.isFinite(posted) && posted < oldest) return [];
    const comment = text(top?.snippet?.textDisplay) || text(top?.snippet?.textOriginal);
    const title = titles.get(video);
    const body = escapeHtml(comment.trim()).replace(/\r?\n/g, '<br>');
    return [
      {
        guid: `youtube:${id}`,
        title: title ?? '',
        link: `https://www.youtube.com/watch?v=${encodeURIComponent(video)}&lc=${encodeURIComponent(id)}`,
        description: `${title ? `<p>[${escapeHtml(title)}]</p>` : ''}<p>${body}</p>`,
        author: text(top?.snippet?.authorDisplayName).trim() || undefined,
        pubDate: text(top?.snippet?.publishedAt) || undefined,
      },
    ];
  });
}

/** URL of one TikTok reader search; `base` is the reader's address, which only the worker knows. */
export function tiktokSearchUrl(base: string, q: string): string {
  const url = new URL('search', base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('q', q);
  return url.href;
}

/** Characters of a video's description a TikTok post opens with. */
export const TIKTOK_DESC_MAX = 200;

interface TiktokComment {
  id?: unknown;
  videoId?: unknown;
  videoAuthor?: unknown;
  videoDesc?: unknown;
  author?: unknown;
  authorName?: unknown;
  text?: unknown;
  createdAt?: unknown;
}

/**
 * The comments of a reader search answer as RSSHub DataItems, newest first: guid
 * `tiktok:<comment id>`, a link to the video (under its author's handle when the reader knows it),
 * the commenter's display name (else handle), and a text that opens with the video's description,
 * cut to `TIKTOK_DESC_MAX` characters, in brackets. Comments without an id, a video or a text are not read.
 * Null when the body is not a reader answer at all.
 */
export function parseTiktokSearch(body: unknown): DataItem[] | null {
  const items = typeof body === 'object' && body !== null && 'items' in body ? (body as { items: unknown }).items : null;
  if (!Array.isArray(items)) return null;
  const out = (items as TiktokComment[]).flatMap((c) => {
    const id = text(c?.id).trim();
    const video = text(c?.videoId).trim();
    const comment = text(c?.text).trim();
    if (!/^\d+$/.test(id) || !/^\d+$/.test(video) || comment === '') return [];
    const handle = text(c.videoAuthor).trim().replace(/^@/, '');
    const desc = [...text(c.videoDesc).trim()].slice(0, TIKTOK_DESC_MAX).join('').trim();
    const posted = Date.parse(text(c.createdAt));
    return [
      {
        guid: `tiktok:${id}`,
        title: desc,
        link: handle !== '' ? `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${video}` : `https://www.tiktok.com/video/${video}`,
        description: `${desc ? `<p>[${escapeHtml(desc)}]</p>` : ''}<p>${escapeHtml(comment).replace(/\r?\n/g, '<br>')}</p>`,
        author: text(c.authorName).trim() || text(c.author).trim() || undefined,
        pubDate: Number.isFinite(posted) ? new Date(posted).toISOString() : undefined,
      },
    ];
  });
  // Newest first, so a cut to the read's limit keeps the freshest comments.
  return out.sort((a, b) => (Date.parse(b.pubDate ?? '') || 0) - (Date.parse(a.pubDate ?? '') || 0));
}
