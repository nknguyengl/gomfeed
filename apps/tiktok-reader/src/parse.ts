// Pure functions: TikTok's answers → videos, comments and the items the reader returns. No I/O.

/** Why a read gave no items; each has a fixed HTTP status and message in `server.ts`. */
export type ReadCode = 'BAD_QUERY' | 'NEED_LOGIN' | 'BUSY' | 'DAILY_LIMIT' | 'EMPTY' | 'UPSTREAM' | 'TIMEOUT';

/** A failed step of a read, with its code; the message is for the reader's own (redacted) log only. */
export class ReadError extends Error {
  readonly code: ReadCode;

  constructor(code: ReadCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ReadError';
  }
}

/** A video as the reader keeps it from a search answer. */
export interface Video {
  id: string;
  author: string;
  desc: string;
  createTime: number;
  commentCount: number;
}

/** One top-level comment, as the hub receives it. */
export interface Item {
  id: string;
  videoId: string;
  videoAuthor: string;
  videoDesc: string;
  author: string;
  authorName: string;
  text: string;
  createdAt: string;
}

/** Videos of this many days back are read. */
export const FRESH_DAYS = 7;
/** Videos one read takes the comments of; a full read stays under the 90-second deadline. */
export const MAX_VIDEOS = 8;
/** Longest keyword the reader takes. */
export const MAX_QUERY_LENGTH = 100;

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : 0;
};

/**
 * The JSON of one TikTok API answer, or why it is not usable. An empty body is TikTok refusing
 * quietly, never "no results"; status 2483 means the session is gone; status 403 with a
 * `suicide_prevent` notice is an ordinary answer that carries a help banner.
 */
export function parseApi(status: number, body: string): Record<string, unknown> {
  if (body.trim() === '') throw new ReadError('EMPTY', `empty body (HTTP ${status})`);
  let data: Record<string, unknown>;
  try {
    data = record(JSON.parse(body));
  } catch {
    throw new ReadError('UPSTREAM', `invalid JSON (HTTP ${status})`);
  }
  const code = num(data.statusCode ?? data.status_code);
  if (code === 2483) throw new ReadError('NEED_LOGIN', 'status 2483');
  const advisory = code === 403 && 'suicide_prevent' in data;
  if (status < 200 || status >= 300 || (code !== 0 && !advisory)) throw new ReadError('UPSTREAM', `HTTP ${status}, status ${code}`);
  return data;
}

/** The videos of a `/api/search/item/full/` answer (entries are either the video or `{ item }`). */
export function searchVideos(data: Record<string, unknown>): Video[] {
  const list = Array.isArray(data.item_list) ? data.item_list : Array.isArray(data.data) ? data.data : [];
  return list.flatMap((entry): Video[] => {
    const v = record(record(entry).item ?? entry);
    const id = str(v.id);
    if (!/^\d+$/.test(id)) return [];
    return [
      {
        id,
        author: str(record(v.author).uniqueId),
        desc: str(v.desc),
        createTime: num(v.createTime),
        commentCount: num(record(v.stats).commentCount ?? record(v.statsV2).commentCount),
      },
    ];
  });
}

/** Videos worth reading: posted in the last `FRESH_DAYS` days, with comments, newest first, at most `max`. */
export function pickVideos(videos: readonly Video[], now: Date, max: number = MAX_VIDEOS): Video[] {
  const oldest = now.getTime() / 1000 - FRESH_DAYS * 86_400;
  const seen = new Set<string>();
  return videos
    .filter((v) => v.createTime >= oldest && v.commentCount > 0 && !seen.has(v.id) && seen.add(v.id))
    .sort((a, b) => b.createTime - a.createTime)
    .slice(0, max);
}

/** Result pages one search loads at most: the first, then the ones scrolling down brings (12 videos each). */
export const MAX_SEARCH_PAGES = 8;

/** Whether a search answer says more results follow. */
export function searchHasMore(data: Record<string, unknown>): boolean {
  return num(data.has_more) > 0 || data.has_more === true;
}

/**
 * Whether the search page should be scrolled for one more result page: the first page is often all
 * older videos, so more are loaded until the read has its videos, the results end, the page cap is
 * reached, or the search's share of the read's time is spent.
 */
export function wantsMorePages(state: { pages: number; videos: readonly Video[]; hasMore: boolean; now: Date; until: number }): boolean {
  return state.hasMore && state.pages < MAX_SEARCH_PAGES && state.now.getTime() < state.until && pickVideos(state.videos, state.now).length < MAX_VIDEOS;
}

/** The raw comments of a `/api/comment/list/` answer. */
export function commentList(data: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(data.comments) ? data.comments.map(record) : [];
}

/**
 * The items of one video's comments. It knows nothing of how the video was found, so a later
 * source (a channel's new videos) reuses it. Comments without an id or a text are dropped.
 */
export function commentItems(video: Video, comments: readonly Record<string, unknown>[]): Item[] {
  return comments.flatMap((c): Item[] => {
    const id = str(c.cid);
    const text = str(c.text).trim();
    const created = num(c.create_time);
    if (!/^\d+$/.test(id) || text === '' || created <= 0) return [];
    const user = record(c.user);
    return [
      {
        id,
        videoId: video.id,
        videoAuthor: video.author,
        videoDesc: video.desc,
        author: str(user.unique_id),
        authorName: str(user.nickname).trim(),
        text,
        createdAt: new Date(created * 1000).toISOString(),
      },
    ];
  });
}

/** A keyword the reader takes: trimmed, not empty, at most `MAX_QUERY_LENGTH` characters. */
export function checkQuery(q: string | null): string {
  const value = (q ?? '').trim();
  if (value === '' || [...value].length > MAX_QUERY_LENGTH || /[\x00-\x1f\x7f]/.test(value)) throw new ReadError('BAD_QUERY', 'bad keyword');
  return value;
}

/**
 * The cookie file's pairs. The file holds one `Cookie:` header value (an optional `cookie:`
 * prefix is dropped); a pair with an unusable name or value is skipped.
 */
export function parseCookieFile(raw: string): { name: string; value: string }[] {
  const header = raw.trim().replace(/^cookie:\s*/i, '');
  const pairs: { name: string; value: string }[] = [];
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (!/^[!#$%&'*+\-.^_`|~\w]+$/.test(name) || /[;\s\x00-\x1f\x7f]/.test(value)) continue;
    pairs.push({ name, value });
  }
  return pairs;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with every cookie value replaced by `[redacted]`, in the three shapes it can take in an
 * error: raw (`name=value`), escaped inside JSON (`"value":"…"`), and URL-encoded. Values shorter
 * than 6 characters (`0`, `vn`) are too common to replace and say nothing about the session.
 */
export function redact(text: string, values: readonly string[]): string {
  let out = text;
  const forms = new Set<string>();
  for (const v of values) {
    if (v.length < 6) continue;
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    forms.add(encodeURIComponent(v));
    try {
      forms.add(decodeURIComponent(v));
    } catch {
      // not URL-encoded: nothing more to cover
    }
  }
  // Longest first, so a value never leaves part of a longer form behind.
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRegExp(form), 'g'), '[redacted]');
  }
  return out;
}
