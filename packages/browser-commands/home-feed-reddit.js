// reddit home-feed [--limit N]
// Posts of the logged-in account's Reddit home feed, read from the page (<shreddit-post> attributes) because
// Reddit's .json endpoints are blocked for this client. Promoted posts (<shreddit-ad-post>) are skipped.
import { AuthRequiredError, CommandExecutionError, EmptyFeedError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { requireLimit, unwrap } from './feed-plugin-helpers.js';

const MAX_LIMIT = 100;
const MAX_ROUNDS = 12;

/**
 * Attributes of one <shreddit-post> (+ its text body) → row, or null without an id/permalink.
 * Pure so it can be unit-tested; serialized into the page script.
 */
function rowFromAttrs(a, body) {
  const id = /^t3_[a-z0-9]+$/i.test(a.id || '') ? a.id : null;
  const permalink = a.permalink || '';
  if (!id || !permalink.startsWith('/')) return null;
  const title = String(a['post-title'] || '').trim();
  const text = [title, String(body || '').trim()].filter(Boolean).join('\n');
  const created = new Date(String(a['created-timestamp'] || '').replace(/\+0000$/, 'Z'));
  return {
    id,
    url: 'https://www.reddit.com' + permalink,
    author: a.author && a.author !== '[deleted]' ? a.author : null,
    subreddit: a['subreddit-prefixed-name'] || null,
    text,
    posted_at: Number.isNaN(created.getTime()) ? null : created.toISOString(),
    score: a.score != null ? Number(a.score) : null,
    comments: a['comment-count'] != null ? Number(a['comment-count']) : null,
  };
}

const extractScript = `(() => {
  const rowFromAttrs = ${rowFromAttrs.toString()};
  const path = location.pathname || '';
  if (/^\\/(login|register|account\\/login)/.test(path)) return { status: 'auth', rows: [] };
  const rows = [];
  let unread = 0;
  for (const el of document.querySelectorAll('shreddit-post')) {
    if (el.hasAttribute('promoted') || el.closest('shreddit-ad-post')) continue;
    const attrs = {};
    for (const at of el.attributes) attrs[at.name] = at.value;
    const body = el.querySelector('[slot="text-body"]');
    const row = rowFromAttrs(attrs, body ? body.innerText : '');
    if (row) rows.push(row);
    else unread++;
  }
  // Logged out only on positive evidence (a login button and no account marker): a false NEED_LOGIN locks the account.
  const accountMarker = !!document.querySelector('shreddit-post[user-logged-in], #expand-user-drawer-button, [data-testid="user-drawer-button"]');
  const loggedOut = !accountMarker && !!document.querySelector('#login-button, a[href*="/login"]');
  return { status: rows.length ? 'ok' : 'empty', rows, loggedOut, diagnostics: { posts: document.querySelectorAll('shreddit-post').length, ads: document.querySelectorAll('shreddit-ad-post').length, unread } };
})()`;

/** Waits (max ~15s) for the first post or a login page. */
const waitForPosts = `(async () => {
  for (let i = 0; i < 30; i++) {
    if (/^\\/(login|register|account\\/login)/.test(location.pathname)) return 'auth';
    if (document.querySelector('shreddit-post')) return 'ready';
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'timeout';
})()`;

const scrollForMore = `(async () => {
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise((r) => setTimeout(r, 1500));
  return document.querySelectorAll('shreddit-post').length;
})()`;

async function homeFeed(page, kwargs) {
  const limit = requireLimit(kwargs.limit ?? 25, MAX_LIMIT);
  try {
    await page.goto('https://www.reddit.com/', { settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open reddit.com: ${err instanceof Error ? err.message : err}`);
  }
  if (unwrap(await page.evaluate(waitForPosts).catch(() => null)) === 'auth') throw new AuthRequiredError('www.reddit.com');
  const merged = new Map();
  let payload = null;
  let prev = -1;
  let unchanged = 0;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    // A failed round keeps the last good payload so rows already merged are not thrown away.
    payload = unwrap(await page.evaluate(extractScript).catch(() => null)) ?? payload;
    if (payload?.status === 'auth') throw new AuthRequiredError('www.reddit.com');
    for (const r of payload?.rows ?? []) if (!merged.has(r.id)) merged.set(r.id, r);
    if (merged.size >= limit) break;
    const count = Number(unwrap(await page.evaluate(scrollForMore).catch(() => 0))) || 0;
    unchanged = count === prev ? unchanged + 1 : 0;
    if (unchanged >= 3) break; // Reddit lazy-loads slowly: one or two empty scrolls are not the end of the feed.
    prev = count;
  }
  if (!payload || !Array.isArray(payload.rows)) throw new CommandExecutionError('reddit home-feed returned a malformed extraction payload');
  // The anonymous front page also renders posts; only a logged-in page is the account's home feed.
  if (payload.loggedOut) throw new AuthRequiredError('www.reddit.com', 'Reddit shows the logged-out front page: log in with this Chrome profile');
  // Only ads is a quiet feed; nothing at all, or posts this script cannot read, is not.
  const { posts = 0, ads = 0, unread = 0 } = payload.diagnostics ?? {};
  if (!merged.size && (unread > 0 || posts + ads === 0)) throw new EmptyFeedError('SUSPECT_EMPTY', 'reddit home-feed', JSON.stringify(payload.diagnostics || {}));
  if (!merged.size) throw new EmptyResultError('reddit home-feed', `No posts visible (diagnostics: ${JSON.stringify(payload.diagnostics || {})})`);
  return [...merged.values()].slice(0, limit);
}

cli({
  site: 'reddit',
  name: 'home-feed',
  access: 'read',
  description: 'Posts of the logged-in Reddit home feed, promoted skipped (id, url, author, subreddit, text, posted_at)',
  domain: 'www.reddit.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [{ name: 'limit', type: 'int', default: 25, help: `Number of posts (1-${MAX_LIMIT})` }],
  columns: ['id', 'url', 'author', 'subreddit', 'text', 'posted_at', 'score', 'comments'],
  func: homeFeed,
});

export const __test__ = { rowFromAttrs, extractScript, waitForPosts, scrollForMore, homeFeed };
