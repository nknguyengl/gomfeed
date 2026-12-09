// Pure functions for the TikTok read: TikTok's API answers → videos, comments and rows. No I/O.
// Registers no command itself.

/** Why an answer is not usable: `EMPTY` (TikTok refused quietly), `NEED_LOGIN` (session gone), `UPSTREAM` (anything else). */
export class TiktokApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TiktokApiError';
    this.code = code;
  }
}

/** Videos of this many days back are read. */
export const FRESH_DAYS = 7;
/** Videos one read takes the comments of. */
export const MAX_VIDEOS = 8;
/** Result pages one search loads at most: the first, then the ones scrolling down brings (12 videos each). */
export const MAX_SEARCH_PAGES = 8;
/** Longest keyword a read takes (the contract's `TIKTOK_QUERY_MAX`). */
export const MAX_QUERY_LENGTH = 100;
/** Characters of a video's description a row's text opens with. */
export const DESC_MAX = 200;

const record = (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const num = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : 0;
};

/** A keyword the read takes: trimmed, not empty, at most `MAX_QUERY_LENGTH` characters, no control characters; else null. */
export function checkQuery(q) {
  const value = String(q ?? '').trim();
  if (value === '' || [...value].length > MAX_QUERY_LENGTH || /[\x00-\x1f\x7f]/.test(value)) return null;
  return value;
}

/**
 * The JSON of one TikTok API answer, or why it is not usable. An empty body is TikTok refusing
 * quietly, never "no results"; status 2483 means the session is gone; status 403 with a
 * `suicide_prevent` notice is an ordinary answer that carries a help banner.
 */
export function parseApi(status, body) {
  if (String(body ?? '').trim() === '') throw new TiktokApiError('EMPTY', `empty body (HTTP ${status})`);
  let data;
  try {
    data = record(JSON.parse(body));
  } catch {
    throw new TiktokApiError('UPSTREAM', `invalid JSON (HTTP ${status})`);
  }
  const code = num(data.statusCode ?? data.status_code);
  if (code === 2483) throw new TiktokApiError('NEED_LOGIN', 'status 2483');
  const advisory = code === 403 && 'suicide_prevent' in data;
  if (status < 200 || status >= 300 || (code !== 0 && !advisory)) throw new TiktokApiError('UPSTREAM', `HTTP ${status}, status ${code}`);
  return data;
}

/** The videos `{id, author, desc, createTime, commentCount}` of a `/api/search/item/full/` answer (entries are the video or `{ item }`). */
export function searchVideos(data) {
  const list = Array.isArray(data.item_list) ? data.item_list : Array.isArray(data.data) ? data.data : [];
  return list.flatMap((entry) => {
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
export function pickVideos(videos, now, max = MAX_VIDEOS) {
  const oldest = now.getTime() / 1000 - FRESH_DAYS * 86_400;
  const seen = new Set();
  return videos
    .filter((v) => v.createTime >= oldest && v.commentCount > 0 && !seen.has(v.id) && seen.add(v.id))
    .sort((a, b) => b.createTime - a.createTime)
    .slice(0, max);
}

/** Whether a search answer says more results follow. */
export function searchHasMore(data) {
  return num(data.has_more) > 0 || data.has_more === true;
}

/**
 * Whether the search page should be scrolled for one more result page: the first page is often all
 * older videos, so more are loaded until the read has its videos, the results end, the page cap is
 * reached, or the search's share of the read's time is spent.
 */
export function wantsMorePages({ pages, videos, hasMore, now, until }) {
  return hasMore && pages < MAX_SEARCH_PAGES && now.getTime() < until && pickVideos(videos, now).length < MAX_VIDEOS;
}

/** The raw comments of a `/api/comment/list/` answer. */
export function commentList(data) {
  return Array.isArray(data.comments) ? data.comments.map(record) : [];
}

/** A video's link: under its author when known. */
export function videoUrl(video) {
  const handle = String(video.author ?? '').trim().replace(/^@/, '');
  return handle ? `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${video.id}` : `https://www.tiktok.com/video/${video.id}`;
}

/**
 * The rows of one video's comments, one per top-level comment. It knows nothing of how the video
 * was found, so another source (a channel's new videos) can reuse it. Comments without an id, a
 * text or a time are dropped.
 */
export function commentRows(video, comments) {
  const desc = [...String(video.desc ?? '').trim()].slice(0, DESC_MAX).join('').trim();
  return comments.flatMap((c) => {
    const id = str(c.cid);
    const text = str(c.text).trim();
    const created = num(c.create_time);
    if (!/^\d+$/.test(id) || text === '' || created <= 0) return [];
    const user = record(c.user);
    return [
      {
        url: videoUrl(video),
        author: str(user.unique_id) || null,
        author_name: str(user.nickname).trim() || null,
        text: desc ? `[${desc}] ${text}` : text,
        posted_at: new Date(created * 1000).toISOString(),
        comment_id: id,
        video_id: video.id,
      },
    ];
  });
}

/** Rows newest first, cut to `limit`, so a cut keeps the freshest comments. */
export function newestRows(rows, limit) {
  return [...rows].sort((a, b) => Date.parse(b.posted_at) - Date.parse(a.posted_at)).slice(0, limit);
}
