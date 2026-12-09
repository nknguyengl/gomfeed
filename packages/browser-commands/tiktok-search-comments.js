// tiktok search-comments --q <keyword> [--limit N]
// The top-level comments under the newest videos a keyword finds, as the logged-in profile sees them: the search
// page's own answers give the videos (its requests are signed, so they are not asked for directly), then the first
// comment page of each video is fetched from inside the page, with the profile's cookies.
// Read-only: no like/follow/comment.
import { ArgumentError, AuthRequiredError, CommandExecutionError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { requireLimit, sleep, unwrap } from './feed-plugin-helpers.js';
import { checkQuery, commentList, commentRows, MAX_QUERY_LENGTH, newestRows, parseApi, pickVideos, searchHasMore, searchVideos, TiktokApiError, wantsMorePages } from './tiktok-parse.js';

const ORIGIN = 'https://www.tiktok.com';
const DOMAIN = 'www.tiktok.com';
const SEARCH_API = '/api/search/item/full/';
const MAX_LIMIT = 100;

/** Waits and budgets; tests shorten them. The whole read stays well inside the agent's 180 s cut. */
export const timing = {
  /** After `/explore` loads, so the page's own scripts are ready before the search. */
  exploreWaitMs: 5_000,
  /** How long the first search answer may take. */
  firstAnswerMs: 25_000,
  /** How long a scroll waits for the result page it should bring. */
  nextAnswerMs: 6_000,
  /** The search's share of the read: scrolling for more results stops here. */
  searchBudgetMs: 55_000,
  /** The whole read: comment pages stop here, and what was read is returned. */
  budgetMs: 110_000,
  pollMs: 500,
  /** Pause between two videos' comment pages: `pauseMinMs` plus up to `pauseJitterMs`. */
  pauseMinMs: 800,
  pauseJitterMs: 1_200,
  now: () => new Date(),
};

/** The first comment page of one video, fetched from inside the logged-in page: `{ status, body }` (status 0: the request failed). */
export const commentPageScript = (videoId) => `(async () => {
  const query = new URLSearchParams({
    aid: '1988',
    app_name: 'tiktok_web',
    device_platform: 'web_pc',
    aweme_id: ${JSON.stringify(String(videoId))},
    count: '50',
    cursor: '0',
    browser_language: navigator.language || 'vi-VN',
    browser_platform: navigator.platform || '',
    cookie_enabled: String(navigator.cookieEnabled),
  });
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15000);
  try {
    const res = await fetch('/api/comment/list/?' + query.toString(), { credentials: 'include', signal: stop.signal });
    return { status: res.status, body: await res.text() };
  } catch (err) {
    return { status: 0, body: '', error: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
})()`;

/** An API error of the search → the command error the agent maps (77 → NEED_LOGIN, the rest → UPSTREAM_BROKEN). */
function searchFailure(err) {
  if (err instanceof TiktokApiError && err.code === 'NEED_LOGIN') return new AuthRequiredError(DOMAIN);
  const reason = err instanceof TiktokApiError ? err.message : String(err?.message ?? err);
  return new CommandExecutionError(`TikTok search answer not usable: ${reason}`, 'TikTok may be asking this profile to solve a check: open its Chrome window on tiktok.com, then try again.');
}

/** Throws when the profile is not logged in to TikTok: a login page, or no `sessionid` cookie. */
async function requireLogin(page) {
  const at = String((await page.getCurrentUrl?.()) ?? '');
  if (/\/login(\/|\?|$)/.test(at)) throw new AuthRequiredError(DOMAIN);
  const cookies = await page.getCookies({ domain: 'tiktok.com' });
  if (!cookies.some((c) => c.name === 'sessionid' && c.value)) throw new AuthRequiredError(DOMAIN);
}

/**
 * The search answers the page loaded, in order, as they arrive. `next(q, after, until)` returns the first answer
 * for keyword `q` whose offset is past `after`, or null by `until` (epoch ms).
 */
function searchAnswers(page) {
  const seen = [];
  const offsetOf = (entry) => Number(new URL(entry.url).searchParams.get('offset') ?? 0) || 0;
  return {
    async next(q, after, until) {
      for (;;) {
        for (const entry of await page.readNetworkCapture()) {
          let url;
          try {
            url = new URL(entry.url);
          } catch {
            continue;
          }
          if (url.pathname === SEARCH_API && url.searchParams.get('keyword') === q) seen.push(entry);
        }
        const at = seen.findIndex((e) => offsetOf(e) > after);
        if (at >= 0) {
          const [entry] = seen.splice(at, 1);
          return { offset: offsetOf(entry), status: entry.responseStatus, body: entry.responsePreview ?? '' };
        }
        if (Date.now() >= until) return null;
        await sleep(Math.min(timing.pollMs, Math.max(1, until - Date.now())));
      }
    },
  };
}

/** Opens the keyword's search page and scrolls it for more result pages as `wantsMorePages` says; returns the videos found. */
async function findVideos(page, q, searchUntil) {
  await page.startNetworkCapture(SEARCH_API);
  const answers = searchAnswers(page);
  const url = new URL('/search/video', ORIGIN);
  url.searchParams.set('q', q);
  try {
    await page.goto(url.href, { settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open the TikTok search page: ${err instanceof Error ? err.message : err}`);
  }
  await requireLogin(page);
  const first = await answers.next(q, -1, Date.now() + timing.firstAnswerMs);
  if (!first) throw searchFailure(new Error('the search page loaded no results'));
  let data;
  try {
    data = parseApi(first.status, first.body);
  } catch (err) {
    throw searchFailure(err);
  }
  const videos = searchVideos(data);
  let pages = 1;
  let offset = first.offset;
  while (wantsMorePages({ pages, videos, hasMore: searchHasMore(data), now: timing.now(), until: searchUntil })) {
    await page.scroll('down', 6000).catch(() => {});
    await page.pressKey?.('End').catch(() => {});
    const next = await answers.next(q, offset, Math.min(Date.now() + timing.nextAnswerMs, searchUntil));
    if (!next) break;
    try {
      data = parseApi(next.status, next.body);
    } catch {
      // A later page that comes unusable ends the scrolling; the videos found so far are kept.
      break;
    }
    offset = next.offset;
    videos.push(...searchVideos(data));
    pages++;
  }
  return videos;
}

/**
 * The rows of each video's first comment page, one video at a time. A video whose page fails is skipped; a lost
 * session stops the read, and so does every video failing. Takes a list of videos, whatever found them.
 */
async function readComments(page, videos, deadline) {
  const rows = [];
  let failed = 0;
  let tried = 0;
  for (const [i, video] of videos.entries()) {
    if (Date.now() >= deadline) break;
    if (i > 0) await sleep(timing.pauseMinMs + Math.floor(Math.random() * timing.pauseJitterMs));
    tried++;
    try {
      const answer = unwrap(await page.evaluate(commentPageScript(video.id)));
      rows.push(...commentRows(video, commentList(parseApi(Number(answer?.status) || 0, String(answer?.body ?? '')))));
    } catch (err) {
      if (err instanceof TiktokApiError && err.code === 'NEED_LOGIN') throw new AuthRequiredError(DOMAIN);
      failed++;
    }
  }
  if (tried > 0 && failed === tried) {
    throw new CommandExecutionError(`TikTok refused the comments of all ${tried} videos`, 'TikTok may be asking this profile to solve a check: open its Chrome window on tiktok.com, then try again.');
  }
  return rows;
}

async function searchComments(page, kwargs) {
  const q = checkQuery(kwargs.q);
  if (!q) throw new ArgumentError(`--q must be a keyword of 1-${MAX_QUERY_LENGTH} characters without control characters`);
  const limit = requireLimit(kwargs.limit ?? MAX_LIMIT, MAX_LIMIT);
  const started = Date.now();
  try {
    await page.goto(`${ORIGIN}/explore`, { settleMs: 2000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open TikTok: ${err instanceof Error ? err.message : err}`);
  }
  await requireLogin(page);
  await sleep(timing.exploreWaitMs);
  const videos = await findVideos(page, q, started + timing.searchBudgetMs);
  const picked = pickVideos(videos, timing.now());
  if (!picked.length) return [];
  return newestRows(await readComments(page, picked, started + timing.budgetMs), limit);
}

cli({
  site: 'tiktok',
  name: 'search-comments',
  access: 'read',
  description: 'Top-level comments under the newest videos (last 7 days) a keyword finds, with the video link',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'q', type: 'string', required: true, help: `Keyword (1-${MAX_QUERY_LENGTH} characters)` },
    { name: 'limit', type: 'int', default: MAX_LIMIT, help: `Number of comments (1-${MAX_LIMIT})` },
  ],
  columns: ['url', 'author', 'author_name', 'text', 'posted_at', 'comment_id', 'video_id'],
  func: searchComments,
});
