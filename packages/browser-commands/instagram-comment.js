// instagram post-comment --url=<post> --text=<text> --account=<handle> [--execute=true --armed-file=<path>] [--screenshot-dir=<dir>]
// instagram find-comment --url=<post> --text=<text> --account=<handle>
//
// The built-in `instagram comment` picks a post by author + index, which cannot target a URL. These commands
// map the URL's shortcode to the media id, confirm the mapping with the media info endpoint (the returned
// code must equal the URL's), and use the same web endpoints as the built-in, from inside the logged-in page.
// post-comment is a dry-run unless --execute; with --execute it writes the armed marker and sends exactly one
// "add comment" request. Both commands read every top-level comment page (our comment is always top-level)
// and refuse to answer when the pages do not end cleanly.
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import {
  FIND_ARGS,
  FIND_COLUMNS,
  POST_COLUMNS,
  COMMENT_ARGS,
  POST_MARK,
  armedSubmit,
  beforeSubmit,
  isExecute,
  maybePosted,
  mergeInto,
  requireAccount,
  requireArmedFile,
  requireText,
  sameAccount,
  scError,
  takeScreenshot,
  textMatches,
  unwrap,
} from './write-plugin-helpers.js';

const APP_ID = '936619743392459';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** https://www.instagram.com/(p|reel|tv)/<code>/ (optionally under /<user>/) → { url, code }. */
export function parsePostUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new ArgumentError(`--url is not a URL: ${raw}`);
  }
  const m = url.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/);
  if (url.protocol !== 'https:' || !/^((www|m)\.)?instagram\.com$/.test(url.hostname.toLowerCase()) || !m) {
    throw new ArgumentError(`--url must be an Instagram post link like https://www.instagram.com/p/<code>/: ${raw}`);
  }
  return { url: `https://www.instagram.com/p/${m[1]}/`, code: m[1] };
}

/**
 * The media id a shortcode encodes (base64url over the id). Codes of private posts carry a suffix after the
 * first 11 characters; the result is only a candidate until the media info endpoint confirms it.
 */
export function mediaIdFromCode(code) {
  let id = 0n;
  for (const ch of code.slice(0, 11)) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new ArgumentError(`not an Instagram shortcode: ${code}`);
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

/** A page script that calls an Instagram web endpoint with the session's cookies; never throws. */
export function apiScript(path, init = {}) {
  return `(async () => {
    try {
      const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
      const init = ${JSON.stringify(init)};
      const headers = { 'X-IG-App-ID': ${JSON.stringify(APP_ID)}, Accept: 'application/json', ...(init.headers || {}) };
      if (init.method === 'POST') { headers['X-CSRFToken'] = csrf; headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
      const r = await fetch(${JSON.stringify(path)}, { method: init.method || 'GET', credentials: 'include', headers, body: init.body });
      let body = null;
      try { body = await r.json(); } catch { body = null; }
      return { status: r.status, body };
    } catch (e) {
      return { status: 0, error: String((e && e.message) || e) };
    }
  })()`;
}

/** Marks the post on the page (the single article in main, else main) so screenshots show only it. */
const markPostScript = `(() => {
  for (const el of document.querySelectorAll('[${POST_MARK}]')) el.removeAttribute('${POST_MARK}');
  const articles = document.querySelectorAll('main article');
  const mains = document.querySelectorAll('main');
  const root = articles.length === 1 ? articles[0] : mains.length === 1 ? mains[0] : null;
  if (root) root.setAttribute('${POST_MARK}', '1');
  return !!root;
})()`;

async function screenshot(page, name, dir) {
  await page.evaluate(markPostScript).catch(() => false);
  return takeScreenshot(page, 'instagram', name, dir);
}

const viewerScript = `(() => (document.cookie.split('; ').find((c) => c.startsWith('ds_user_id=')) || '').split('=')[1] || '')()`;

async function api(page, path, init) {
  const r = unwrap(await page.evaluate(apiScript(path, init)));
  if (!r || typeof r !== 'object') throw new CommandExecutionError(`Instagram ${path}: no answer from the page`);
  if (r.status === 0) throw new CommandExecutionError(`Instagram ${path} failed: ${r.error}`);
  if (r.status === 401 || r.status === 403 || r.body?.message === 'login_required') throw new AuthRequiredError('www.instagram.com', `Instagram ${path} answered ${r.status}: log in with this Chrome profile`);
  return r;
}

async function openSession(page, target) {
  try {
    await page.goto(target.url, { waitUntil: 'load', settleMs: 2500 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open ${target.url}: ${err instanceof Error ? err.message : err}`);
  }
  const current = typeof page.getCurrentUrl === 'function' ? await page.getCurrentUrl().catch(() => null) : null;
  if (current && /\/challenge\//.test(current)) throw scError('CHECKPOINT', 'Instagram shows a challenge for this account');
  if (current && /\/accounts\/login/.test(current)) throw new AuthRequiredError('www.instagram.com', 'Instagram shows the login page');
  const uid = String(unwrap(await page.evaluate(viewerScript)) ?? '');
  if (!/^\d+$/.test(uid)) throw new AuthRequiredError('www.instagram.com', 'Instagram ds_user_id cookie missing: log in with this Chrome profile');
  const me = await api(page, `/api/v1/users/${uid}/info/`);
  const username = me.body?.user?.username;
  if (me.status !== 200 || typeof username !== 'string' || !username) throw new CommandExecutionError(`Cannot tell which account is logged in (users/info HTTP ${me.status})`);
  const mediaId = mediaIdFromCode(target.code);
  const info = await api(page, `/api/v1/media/${mediaId}/info/`);
  const item = Array.isArray(info.body?.items) ? info.body.items[0] : null;
  if (info.status === 404 || info.status === 400 || (info.status === 200 && !item)) throw new EmptyResultError('instagram comment', `Post is not available (deleted or private): ${target.url}`);
  if (info.status !== 200) throw new CommandExecutionError(`Instagram media info answered HTTP ${info.status}`);
  if (item.code !== target.code) throw new CommandExecutionError(`The URL's shortcode ${target.code} maps to media ${mediaId} whose code is ${item.code}; refusing to guess`);
  return { username, mediaId, commentsDisabled: item.comments_disabled === true };
}

/** The next page cursor of a comments answer, as a query parameter; null when none is given. */
function nextCursor(body) {
  if (typeof body?.next_min_id === 'string' && body.next_min_id) return `min_id=${encodeURIComponent(body.next_min_id)}`;
  if (typeof body?.next_max_id === 'string' && body.next_max_id) return `max_id=${encodeURIComponent(body.next_max_id)}`;
  return null;
}

/**
 * Every top-level comment of the post, or a throw. Shared by the pre-check and find-comment. The list is
 * complete only when a page says so itself: no cursor left, `has_more_comments` exactly false and no
 * `has_more_headload_comments`. A failed page, a repeated cursor or `maxPages` reached throws.
 */
async function allComments(page, mediaId, maxPages = 20) {
  const seen = new Map();
  let cursor = null;
  const used = new Set();
  for (let i = 0; i < maxPages; i++) {
    const q = `can_support_threading=true&permalink_enabled=false${cursor ? `&${cursor}` : ''}`;
    const r = await api(page, `/api/v1/media/${mediaId}/comments/?${q}`);
    if (r.status !== 200 || !Array.isArray(r.body?.comments)) throw new CommandExecutionError(`Instagram comments answered HTTP ${r.status}`);
    const rows = r.body.comments.map((c) => ({ id: String(c?.pk ?? c?.id ?? ''), username: String(c?.user?.username ?? ''), text: String(c?.text ?? '') }));
    if (rows.some((c) => !c.username)) throw new CommandExecutionError('An Instagram comment came without its author; cannot check the comments');
    mergeInto(seen, rows, (c) => c.id || `${c.username}|${c.text}`);
    cursor = nextCursor(r.body);
    if (!cursor) {
      if (r.body.has_more_comments === false && r.body.has_more_headload_comments !== true) return [...seen.values()];
      throw new CommandExecutionError('Instagram did not say the comment list is complete; cannot check the comments');
    }
    if (used.has(cursor)) throw new CommandExecutionError('Instagram returned the same comment page twice; cannot check the comments');
    used.add(cursor);
  }
  throw new CommandExecutionError(`More than ${maxPages} pages of comments; cannot check them all`);
}

const commentUrl = (code, id) => (/^\d+$/.test(id) ? `https://www.instagram.com/p/${code}/c/${id}/` : null);

/** Instagram's own refusal messages that mean "blocked for now", matched whole. */
const LIMIT_MESSAGES = new Set(['feedback_required', 'rate_limit_error', 'rate_limited', 'spam', 'please wait a few minutes before you try again.']);
const LIMIT_WORDS = /\b(rate[ -]limit(ed)?|too many requests|spam)\b/i;

/**
 * How a refused "add comment" answer maps to a not-posted code; null when the answer proves nothing (the
 * write is then unknown). Only a 429, or a 4xx whose message is one of Instagram's limit messages, is a
 * refusal; 401/403 is a login refusal. A 5xx, a timeout-like 4xx or anything else proves nothing.
 */
export function rejectedComment(status, body) {
  if (status === 429) return 'RATE_LIMITED';
  if (status === 401 || status === 403) return 'NEED_LOGIN';
  if (status < 400 || status >= 500 || status === 408 || status === 499) return null;
  const message = String(body?.message ?? '').trim();
  const title = String(body?.feedback_title ?? '').trim();
  if (LIMIT_MESSAGES.has(message.toLowerCase()) || LIMIT_WORDS.test(message) || LIMIT_WORDS.test(title)) return 'RATE_LIMITED';
  return null;
}

async function instagramPostComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for instagram post-comment');
  const startedAt = Date.now();
  const execute = isExecute(kwargs.execute);
  const dir = kwargs['screenshot-dir'];
  const { target, text, account, mediaId, shots, armedFile } = await beforeSubmit(async () => {
    const target = parsePostUrl(kwargs.url);
    const text = requireText(kwargs.text);
    const account = requireAccount(kwargs.account);
    const armedFile = execute ? requireArmedFile(kwargs) : null;
    const s = await openSession(page, target);
    if (!sameAccount(s.username, account)) throw scError('FORBIDDEN', `Logged in as @${s.username}, not @${account}; nothing was posted`);
    if (s.commentsDisabled) throw scError('NOT_FOUND', `Comments are turned off on ${target.url}`);
    if ((await allComments(page, s.mediaId)).some((c) => sameAccount(c.username, account))) throw scError('DUPLICATE', `@${account} already commented on ${target.url}`);
    const shots = [await screenshot(page, 'before', dir)].filter(Boolean);
    return { target, text, account, mediaId: s.mediaId, shots, armedFile };
  });
  if (!execute) {
    return [{ status: 'dry-run', post_url: target.url, account, comment_url: null, fill_mode: 'api', screenshots: shots, elapsed_ms: Date.now() - startedAt }];
  }

  // From the armed marker on, the comment may be live; only Instagram's explicit refusal says otherwise, and
  // the agent still reports that as unknown because the marker exists.
  const r = await armedSubmit(page, armedFile, apiScript(`/api/v1/web/comments/${mediaId}/add/`, { method: 'POST', body: `comment_text=${encodeURIComponent(text)}` }));
  if (!r || typeof r !== 'object' || r.status === 0) throw maybePosted(new Error(r?.error ?? 'no answer from the page'));
  if (r.status !== 200 || r.body?.status !== 'ok') {
    const code = rejectedComment(r.status, r.body);
    const detail = `Instagram refused the comment: HTTP ${r.status} ${String(r.body?.message ?? '').slice(0, 200)}`;
    throw code ? scError(code, detail) : maybePosted(new Error(detail));
  }
  shots.push(...[await screenshot(page, 'after', dir)].filter(Boolean));
  const id = String(r.body?.id ?? r.body?.comment?.pk ?? '');
  return [{ status: 'posted', post_url: target.url, account, comment_url: commentUrl(target.code, id), fill_mode: 'api', screenshots: shots, elapsed_ms: Date.now() - startedAt }];
}

async function instagramFindComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for instagram find-comment');
  return beforeSubmit(async () => {
    const target = parsePostUrl(kwargs.url);
    const text = requireText(kwargs.text);
    const account = requireAccount(kwargs.account);
    const s = await openSession(page, target);
    const mine = (await allComments(page, s.mediaId)).filter((c) => sameAccount(c.username, account));
    await screenshot(page, 'verify', kwargs['screenshot-dir']);
    const best = mine.find((c) => textMatches(c.text, text)) ?? mine[0];
    if (best) return [{ found: true, comment_url: commentUrl(target.code, best.id), account, post_url: target.url }];
    return [{ found: false, comment_url: null, account, post_url: target.url }];
  });
}

const common = { domain: 'www.instagram.com', strategy: Strategy.UI, browser: true, navigateBefore: false };

cli({
  ...common,
  site: 'instagram',
  name: 'post-comment',
  access: 'write',
  description: 'Comment on an Instagram post by URL as --account (dry-run unless --execute; refuses a second comment)',
  args: COMMENT_ARGS,
  columns: POST_COLUMNS,
  func: instagramPostComment,
});

cli({
  ...common,
  site: 'instagram',
  name: 'find-comment',
  access: 'read',
  description: 'Say whether --account commented on an Instagram post',
  args: FIND_ARGS,
  columns: FIND_COLUMNS,
  func: instagramFindComment,
});

export const __test__ = { parsePostUrl, mediaIdFromCode, rejectedComment, instagramPostComment, instagramFindComment };
