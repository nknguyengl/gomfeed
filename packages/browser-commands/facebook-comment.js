// facebook post-comment --url=<post> --text=<text> --account=<id|username> [--execute=true --armed-file=<path>] [--screenshot-dir=<dir>]
// facebook find-comment --url=<post> --text=<text> --account=<id|username>
//
// post-comment is a dry-run unless --execute: it opens the post, checks the logged-in account, the post and
// that the account has not commented yet, fills the comment box, screenshots and clears it. With --execute
// it writes the armed marker, submits exactly once and confirms the comment on the page. find-comment says
// whether the account commented, and only says "no" after the whole comment list was read.
//
// The account is the hub handle: the numeric Facebook user id or the profile username (vanity). It is
// compared with the `c_user` cookie of the profile, never with a display name.
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import {
  COMMENT_ARGS,
  COMPOSER_MARK,
  FIND_ARGS,
  FIND_COLUMNS,
  POST_COLUMNS,
  POST_MARK,
  armedSubmit,
  beforeSubmit,
  clearComposerScript,
  fillComposer,
  isExecute,
  maybePosted,
  mergeInto,
  readCapture,
  readyState,
  requireAccount,
  requireArmedFile,
  requireSingleLine,
  requireText,
  scError,
  pause,
  startCapture,
  takeScreenshot,
  textMatches,
  unwrap,
  waitFor,
} from './write-plugin-helpers.js';

/** Accepts https links to a single Facebook post (group post, permalink, page/user post, story.php, share link). */
export function parsePostUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new ArgumentError(`--url is not a URL: ${raw}`);
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !/^((www|m|web)\.)?facebook\.com$/.test(host)) throw new ArgumentError(`--url must be an https facebook.com link: ${raw}`);
  const p = url.pathname;
  const ok =
    /^\/groups\/[^/]+\/(posts|permalink)\/[^/]+\/?$/.test(p) ||
    /^\/[^/]+\/posts\/[^/]+\/?$/.test(p) ||
    (/^\/(story|permalink)\.php$/.test(p) && url.searchParams.has('story_fbid')) ||
    /^\/share\/p\/[^/]+\/?$/.test(p);
  if (!ok) throw new ArgumentError(`--url does not point to a single Facebook post: ${raw}`);
  url.hostname = 'www.facebook.com';
  url.hash = '';
  return url.toString();
}

/** The hub handle as an identity: `{ id }` for a numeric user id, `{ vanity }` for a username. */
export function parseAccount(raw) {
  const handle = requireAccount(raw).replace(/^@/, '').toLowerCase();
  if (/^\d{5,20}$/.test(handle)) return { id: handle, vanity: undefined };
  if (/^[a-z0-9.]{3,80}$/.test(handle)) return { id: undefined, vanity: handle };
  throw new ArgumentError(`--account must be the Facebook user id or username, not a display name: ${raw}`);
}

/**
 * Runs in the page (stringified, so self-contained). Finds the single container of the target post: the one
 * dialog holding an article (a post opened over the feed), else the one main region. Marks it with `postMark`.
 * Returns 'ok', 'none' (nothing rendered yet) or 'many' (no single candidate).
 */
export function markFacebookPost(doc, postMark) {
  for (const el of doc.querySelectorAll('[' + postMark + ']')) el.removeAttribute(postMark);
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"]')).filter((d) => d.querySelector('[role="article"]'));
  const candidates = dialogs.length > 0 ? dialogs : Array.from(doc.querySelectorAll('[role="main"]'));
  if (candidates.length === 0) return 'none';
  if (candidates.length > 1) return 'many';
  candidates[0].setAttribute(postMark, '1');
  return 'ok';
}

/**
 * Runs in the page. Classifies the post page and lists the comments inside the marked post container.
 * Comments are articles labelled "Comment by <Name> <time>" / "Bình luận của <Name> <time>"; the comment's
 * own link carries `comment_id=`, the author's link gives the author id or username.
 */
export function inspectFacebookPost(doc, pathname, postMark) {
  const text = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  if (/^\/checkpoint/.test(pathname)) return { state: 'checkpoint' };
  if (/^\/login/.test(pathname) || doc.querySelector('form#login_form, input[name="pass"]')) return { state: 'auth' };
  const body = text(doc.body);
  if (/This content isn't available|This content isn’t available|Nội dung này hiện không hiển thị|This page isn't available|Trang này không hiển thị/i.test(body)) {
    return { state: 'missing' };
  }
  const roots = doc.querySelectorAll('[' + postMark + ']');
  if (roots.length !== 1) return { state: 'loading', reason: 'post container not marked' };
  const root = roots[0];
  if (!root.querySelector('[role="article"]')) return { state: 'loading', reason: 'post not rendered' };
  const base = doc.location ? doc.location.href : 'https://www.facebook.com/';
  const RESERVED = /^(groups|pages|events|watch|reel|reels|stories|photo|photos|photo\.php|story\.php|permalink\.php|share|hashtag|marketplace|gaming|friends|messages|notifications|settings|help|login|checkpoint|me|search|bookmarks|saved|ads|business|privacy|policies|l\.php|profile\.php|people)$/i;
  const authorOf = (article) => {
    for (const link of article.querySelectorAll('a[href]')) {
      let u;
      try {
        u = new URL(link.getAttribute('href'), base);
      } catch {
        continue;
      }
      if (!/(^|\.)facebook\.com$/i.test(u.hostname)) continue;
      const segs = u.pathname.split('/').filter(Boolean);
      let m = u.pathname.match(/^\/groups\/[^/]+\/user\/(\d+)\/?$/);
      if (m) return { id: m[1], vanity: undefined };
      if (segs[0] === 'profile.php' && /^\d+$/.test(u.searchParams.get('id') || '')) return { id: u.searchParams.get('id'), vanity: undefined };
      m = u.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/);
      if (m) return { id: m[1], vanity: undefined };
      if (segs.length === 1 && !RESERVED.test(segs[0]) && /^[a-z0-9.]{3,80}$/i.test(segs[0])) return { id: undefined, vanity: segs[0].toLowerCase() };
    }
    return null;
  };
  const comments = [];
  for (const a of root.querySelectorAll('[role="article"][aria-label]')) {
    const m = (a.getAttribute('aria-label') || '').match(/^(?:Comment by|Reply by|Bình luận của|Phản hồi của)\s+(.+?)(?:\s+(?:\d|a |an |about |một |khoảng ).*)?$/i);
    if (!m) continue;
    // The comment's own link sits on the post path; author links may carry comment_id= too.
    let url = null;
    for (const link of a.querySelectorAll('a[href*="comment_id="]')) {
      try {
        const u = new URL(link.getAttribute('href'), base);
        if (/\/(posts|permalink)\/|^\/(story|permalink)\.php$/.test(u.pathname)) {
          url = u.toString();
          break;
        }
      } catch {
        // not a URL: skip it
      }
    }
    const author = authorOf(a);
    comments.push({ name: m[1].trim(), id: author ? author.id : undefined, vanity: author ? author.vanity : undefined, text: text(a), url });
  }
  const MORE = /^(View more comments|View previous comments|View \d+ more comments?|View (all )?\d+ repl(y|ies)|View \d+ more repl(y|ies)|Xem thêm bình luận|Xem các bình luận trước|Xem \d+ bình luận khác|Xem (tất cả )?\d+ phản hồi|Xem thêm \d+ phản hồi)$/i;
  const more = Array.from(root.querySelectorAll('[role="button"]')).some((b) => MORE.test(text(b)));
  const SORT = /^(Most relevant|Top comments|Phù hợp nhất|Bình luận hàng đầu)$/i;
  const filtered = Array.from(root.querySelectorAll('[role="button"]')).some((b) => SORT.test(text(b)));
  const busy = !!root.querySelector('[role="progressbar"]');
  return { state: busy ? 'loading' : 'ready', comments, moreComments: more, filtered };
}

/**
 * Runs in the page: marks the visible comment box inside the post container with `mark`. Only boxes labelled
 * as a comment box count ("Comment as …", "Write a comment…", and their Vietnamese and Q&A forms).
 */
export function markFacebookComposer(doc, mark, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return null;
  const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const LABEL = /^(?:Comment as|Answer as|Reply as|Bình luận dưới tên|Trả lời dưới tên|Write a comment|Write an answer|Viết bình luận|Viết câu trả lời)/i;
  const boxes = Array.from(root.querySelectorAll('[contenteditable="true"][role="textbox"]')).filter(
    (box) => visible(box) && LABEL.test((box.getAttribute('aria-label') || '').trim()),
  );
  if (boxes.length === 0) return null;
  for (const el of doc.querySelectorAll('[' + mark + ']')) el.removeAttribute(mark);
  boxes[0].setAttribute(mark, '1');
  return { label: boxes[0].getAttribute('aria-label') };
}

/** Runs in the page: clicks the post's "Comment" action (never a button next to a comment box). */
export function openFacebookComposer(doc, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return false;
  const nearBox = (b) => {
    let node = b.parentElement;
    for (let depth = 0; node && node !== root && depth < 3; depth++, node = node.parentElement) {
      if (node.querySelector('[contenteditable="true"]')) return true;
    }
    return false;
  };
  const btn = Array.from(root.querySelectorAll('[role="button"], [aria-label]')).find(
    (b) => /^(Leave a comment|Comment|Bình luận|Viết bình luận)$/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()) && !nearBox(b),
  );
  if (!btn) return false;
  btn.click();
  return true;
}

/** Runs in the page: expands one "View more comments/replies" inside the post container; true when clicked. */
export function expandFacebookComments(doc, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return false;
  const MORE = /^(View more comments|View previous comments|View \d+ more comments?|View (all )?\d+ repl(y|ies)|View \d+ more repl(y|ies)|Xem thêm bình luận|Xem các bình luận trước|Xem \d+ bình luận khác|Xem (tất cả )?\d+ phản hồi|Xem thêm \d+ phản hồi)$/i;
  const btn = Array.from(root.querySelectorAll('[role="button"]')).find((b) => MORE.test((b.textContent || '').replace(/\s+/g, ' ').trim()));
  if (!btn) return false;
  btn.click();
  return true;
}

/**
 * Runs in the page: switches the comment filter ("Most relevant" hides comments) to "All comments". Step 1
 * opens the filter menu, step 2 picks the entry. Returns what it did.
 */
export function showAllFacebookComments(doc, postMark, step) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return 'no-post';
  const text = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  if (step === 1) {
    const sort = Array.from(root.querySelectorAll('[role="button"]')).find((b) => /^(Most relevant|Top comments|Phù hợp nhất|Bình luận hàng đầu)$/i.test(text(b)));
    if (!sort) return 'no-filter';
    sort.click();
    return 'opened';
  }
  const item = Array.from(doc.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')).find((m) => /^(All comments|Tất cả bình luận)/i.test(text(m)));
  if (!item) return 'no-entry';
  item.click();
  return 'picked';
}

/**
 * Runs in the page: the enabled send button next to the marked composer, inside the post container. With
 * `click` it clicks it (the single submit); without, it only says whether there is one.
 */
export function facebookSendButton(doc, mark, postMark, click) {
  const root = doc.querySelector('[' + postMark + ']');
  const composer = root && root.querySelector('[' + mark + ']');
  if (!composer) return { submitted: false, found: false, reason: 'composer disappeared' };
  const SEND = /^(Comment|Post comment|Submit your comment|Bình luận|Đăng bình luận|Gửi bình luận)$/i;
  let node = composer.parentElement;
  for (let depth = 0; node && node !== root.parentElement && depth < 6; depth++, node = node.parentElement) {
    const btn = Array.from(node.querySelectorAll('[role="button"][aria-label], button[aria-label]')).find(
      (b) => SEND.test((b.getAttribute('aria-label') || '').trim()) && b.getAttribute('aria-disabled') !== 'true' && !b.disabled && !b.contains(composer),
    );
    if (btn) {
      if (!click) return { submitted: false, found: true };
      btn.click();
      return { submitted: true, found: true };
    }
  }
  return { submitted: false, found: false, reason: 'no send button next to the comment box' };
}

/**
 * Runs in the page: the username of user `uid`, read from where /profile.php?id=<uid> lands. `vanity: null`
 * means the profile has no username; `error` means it could not be told.
 */
export async function resolveFacebookVanity(uid) {
  try {
    const r = await fetch('/profile.php?id=' + encodeURIComponent(uid), { credentials: 'include', redirect: 'follow' });
    if (!r.ok) return { error: 'HTTP ' + r.status };
    const u = new URL(r.url, location.href);
    if (/^\/(login|checkpoint)/.test(u.pathname)) return { error: 'redirected to ' + u.pathname };
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs[0] === 'profile.php') return u.searchParams.get('id') === String(uid) ? { vanity: null } : { error: 'landed on another profile' };
    if (segs.length === 1 && /^[a-z0-9.]{3,80}$/i.test(segs[0])) return { vanity: segs[0].toLowerCase() };
    return { error: 'unexpected profile URL ' + u.pathname };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e) };
  }
}

const markPostScript = `(() => (${markFacebookPost.toString()})(document, ${JSON.stringify(POST_MARK)}))()`;
const postScript = `(() => (${inspectFacebookPost.toString()})(document, location.pathname, ${JSON.stringify(POST_MARK)}))()`;
const markScript = `(() => (${markFacebookComposer.toString()})(document, ${JSON.stringify(COMPOSER_MARK)}, ${JSON.stringify(POST_MARK)}))()`;
const openScript = `(() => (${openFacebookComposer.toString()})(document, ${JSON.stringify(POST_MARK)}))()`;
const expandScript = `(() => (${expandFacebookComments.toString()})(document, ${JSON.stringify(POST_MARK)}))()`;
const showAllScript = (step) => `(() => (${showAllFacebookComments.toString()})(document, ${JSON.stringify(POST_MARK)}, ${step}))()`;
const sendScript = (click) => `(() => (${facebookSendButton.toString()})(document, ${JSON.stringify(COMPOSER_MARK)}, ${JSON.stringify(POST_MARK)}, ${click}))()`;
const vanityScript = (uid) => `(${resolveFacebookVanity.toString()})(${JSON.stringify(uid)})`;
const cookieScript = `(() => { const m = document.cookie.match(/(?:^|;\\s*)c_user=(\\d+)/); return m ? m[1] : null; })()`;

/** The comment URL from the comment-create GraphQL response, when the capture caught it. */
export function commentUrlFromCapture(entries) {
  for (const e of entries) {
    const body = typeof e.responsePreview === 'string' ? e.responsePreview : '';
    if (!/graphql/.test(String(e.url ?? '')) || !/comment_create|CreateComment/i.test(body)) continue;
    const m = body.match(/"url":"(https:(?:\\\/|\/){2}(?:www\.)?facebook\.com(?:\\\/|\/)[^"]*?comment_id=\d+[^"]*)"/);
    if (m) return m[1].replace(/\\\//g, '/').replace(/\\u0025/g, '%').replace(/\\u0026/g, '&');
  }
  return null;
}

/**
 * Who the profile is logged in as: the `c_user` cookie gives the user id; the username is resolved only
 * when needed (`vanity`: string, null = none, undefined = could not be told).
 */
export async function loggedInAs(page) {
  let id = null;
  if (typeof page.getCookies === 'function') {
    const cookies = await page.getCookies({ domain: 'facebook.com' }).catch(() => []);
    const c = Array.isArray(cookies) ? cookies.find((k) => k && k.name === 'c_user') : null;
    if (c && /^\d+$/.test(String(c.value))) id = String(c.value);
  }
  if (!id) {
    const v = unwrap(await page.evaluate(cookieScript).catch(() => null));
    if (typeof v === 'string' && /^\d+$/.test(v)) id = v;
  }
  if (!id) throw new AuthRequiredError('www.facebook.com', 'Cannot tell which Facebook account is logged in (no c_user cookie): log in with this Chrome profile');
  const r = unwrap(await page.evaluate(vanityScript(id)).catch((err) => ({ error: String(err) })));
  const vanity = r && 'vanity' in r && (r.vanity === null || typeof r.vanity === 'string') ? r.vanity : undefined;
  return { id, vanity };
}

/** Checks the hub handle against the logged-in account. Throws NEED_LOGIN when that cannot be told. */
export function requireSameAccount(me, account) {
  if (account.id) {
    if (account.id !== me.id) throw scError('FORBIDDEN', `Logged in as Facebook user ${me.id}, not ${account.id}; nothing was posted`);
    return;
  }
  if (me.vanity === undefined) throw scError('NEED_LOGIN', `Cannot tell the username of Facebook user ${me.id}, so cannot check it is "${account.vanity}"; nothing was posted`);
  if (me.vanity !== account.vanity) throw scError('FORBIDDEN', `Logged in as Facebook user ${me.id} (${me.vanity ?? 'no username'}), not "${account.vanity}"; nothing was posted`);
}

/** Is the comment `c` by the logged-in account `me`? Throws when that cannot be told. */
function byMe(c, me) {
  if (c.id) return c.id === me.id;
  if (c.vanity) {
    if (me.vanity === undefined) throw new CommandExecutionError(`Cannot tell whether "${c.name}" (${c.vanity}) is this account: its username is unknown`);
    return c.vanity === me.vanity;
  }
  throw new CommandExecutionError(`The author of a comment ("${c.name}") could not be identified, so the comment list cannot be checked`);
}

async function openPost(page, postUrl) {
  try {
    await page.goto(postUrl, { waitUntil: 'load', settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open ${postUrl}: ${err instanceof Error ? err.message : err}`);
  }
  let info = null;
  for (let i = 0; i < 20; i++) {
    const marked = unwrap(await page.evaluate(markPostScript).catch(() => null));
    info = unwrap(await page.evaluate(postScript).catch(() => null)) ?? info;
    if (info && info.state !== 'loading') break;
    if (marked === 'many') info = { state: 'loading', reason: 'more than one post container on the page' };
    if (marked === 'many' && i >= 2) break;
    await pause(page, 0.5);
  }
  if (info?.state === 'checkpoint') throw scError('CHECKPOINT', 'Facebook shows a checkpoint for this account');
  if (info?.state === 'auth') throw new AuthRequiredError('www.facebook.com', 'Facebook shows the login page: log in with this Chrome profile');
  if (info?.state === 'missing') throw new EmptyResultError('facebook comment', `Post is not available (deleted, private or no access): ${postUrl}`);
  if (info?.state !== 'ready') throw new EmptyResultError('facebook comment', `No single post container on ${postUrl} (${info?.reason ?? 'never rendered'})`);
  return info;
}

/** Switches "Most relevant" to "All comments"; throws when the filter stays on. */
async function showAllComments(page) {
  const info = await readyState(page, postScript);
  if (!info.filtered) return;
  if (unwrap(await page.evaluate(showAllScript(1))) !== 'opened') throw new CommandExecutionError('Could not open the comment filter');
  const picked = await waitFor(async () => (unwrap(await page.evaluate(showAllScript(2))) === 'picked' ? true : null), 6);
  if (!picked) throw new CommandExecutionError('Could not switch the comments to "All comments"');
  const after = await waitFor(async () => {
    const i = unwrap(await page.evaluate(postScript));
    return i?.state === 'ready' && !i.filtered ? i : null;
  }, 6);
  if (!after) throw new CommandExecutionError('The comments are still filtered; cannot read them all');
}

/**
 * Every comment on the post, or a throw. Used the same way by the pre-check and by find-comment: it expands
 * "more comments/replies" until none is left, merges what each round shows, and refuses to answer when a
 * round does not settle, an expand fails, an author cannot be identified or `rounds` runs out.
 */
async function allComments(page, me, rounds = 15) {
  await showAllComments(page);
  const seen = new Map();
  for (let i = 0; ; i++) {
    const info = await readyState(page, postScript);
    if (!Array.isArray(info.comments)) throw new CommandExecutionError('The comment list could not be read');
    for (const c of info.comments) byMe(c, me);
    mergeInto(seen, info.comments, (c) => c.url ?? `${c.id ?? c.vanity}|${c.text}`);
    if (!info.moreComments) return [...seen.values()];
    if (i >= rounds) throw new CommandExecutionError(`Comments were still left to load after ${rounds} rounds; cannot check them all`);
    if (unwrap(await page.evaluate(expandScript)) !== true) throw new CommandExecutionError('Could not expand the remaining comments');
    await pause(page, 1);
  }
}

async function findComposer(page) {
  let mark = unwrap(await page.evaluate(markScript).catch(() => null));
  if (!mark && unwrap(await page.evaluate(openScript).catch(() => false))) {
    mark = await waitFor(async () => unwrap(await page.evaluate(markScript)), 10);
  }
  return mark;
}

async function facebookPostComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for facebook post-comment');
  const startedAt = Date.now();
  const execute = isExecute(kwargs.execute);
  const dir = kwargs['screenshot-dir'];
  const { postUrl, text, me, fillMode, shots, armedFile } = await beforeSubmit(async () => {
    const postUrl = parsePostUrl(kwargs.url);
    const text = requireSingleLine(requireText(kwargs.text));
    const account = parseAccount(kwargs.account);
    const armedFile = execute ? requireArmedFile(kwargs) : null;
    await openPost(page, postUrl);
    const me = await loggedInAs(page);
    requireSameAccount(me, account);
    const comments = await allComments(page, me);
    if (comments.some((c) => byMe(c, me))) throw scError('DUPLICATE', `${kwargs.account} already commented on ${postUrl}`);
    if (!(await findComposer(page))) throw new CommandExecutionError(`Comment box not found in the post on ${postUrl}`);
    const filled = await fillComposer(page, text);
    if (!unwrap(await page.evaluate(sendScript(false)))?.found) throw new CommandExecutionError('No send button next to the comment box; nothing was sent');
    const shots = [await takeScreenshot(page, 'facebook', 'before', dir)].filter(Boolean);
    return { postUrl, text, me, fillMode: filled.mode, shots, armedFile };
  });
  // Typing must never have sent the comment on its own.
  const check = unwrap(await page.evaluate(postScript).catch(() => null));
  if (!check || check.state !== 'ready' || (check.comments ?? []).some((c) => (c.id && c.id === me.id) || (c.vanity && c.vanity === me.vanity))) {
    throw maybePosted(new Error('the post could not be re-read after filling the comment box, or the comment appeared before any submit'));
  }
  const account = String(kwargs.account);
  if (!execute) {
    await page.evaluate(clearComposerScript).catch(() => false);
    return [{ status: 'dry-run', post_url: postUrl, account, comment_url: null, fill_mode: fillMode, screenshots: shots, elapsed_ms: Date.now() - startedAt }];
  }

  const capturing = await startCapture(page, 'graphql');
  // From the armed marker on, the comment may be live: every failure is "unknown", never "not posted".
  const submit = await armedSubmit(page, armedFile, sendScript(true));
  if (!submit?.submitted) throw maybePosted(new Error(`the send button was not clicked (${submit?.reason ?? 'no result'})`));
  try {
    const mine = await waitFor(async () => {
      const info = unwrap(await page.evaluate(postScript));
      return (info?.comments ?? []).find((c) => c.id === me.id && textMatches(c.text, text)) ??
        (info?.comments ?? []).find((c) => c.vanity && c.vanity === me.vanity && textMatches(c.text, text)) ??
        null;
    }, 30);
    const captured = capturing ? commentUrlFromCapture(await readCapture(page)) : null;
    shots.push(...[await takeScreenshot(page, 'facebook', 'after', dir)].filter(Boolean));
    if (!mine && !captured) throw new CommandExecutionError('the comment did not show up on the post after submitting');
    return [{ status: 'posted', post_url: postUrl, account, comment_url: captured ?? mine?.url ?? null, fill_mode: fillMode, screenshots: shots, elapsed_ms: Date.now() - startedAt }];
  } catch (err) {
    throw maybePosted(err);
  }
}

async function facebookFindComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for facebook find-comment');
  return beforeSubmit(async () => {
    const postUrl = parsePostUrl(kwargs.url);
    const text = requireText(kwargs.text);
    const account = parseAccount(kwargs.account);
    await openPost(page, postUrl);
    const me = await loggedInAs(page);
    requireSameAccount(me, account);
    const mine = (await allComments(page, me)).filter((c) => byMe(c, me));
    await takeScreenshot(page, 'facebook', 'verify', kwargs['screenshot-dir']);
    const best = mine.find((c) => textMatches(c.text, text)) ?? mine[0];
    if (best) return [{ found: true, comment_url: best.url, account: String(kwargs.account), post_url: postUrl }];
    return [{ found: false, comment_url: null, account: String(kwargs.account), post_url: postUrl }];
  });
}

const common = { domain: 'www.facebook.com', strategy: Strategy.UI, browser: true, navigateBefore: false };

cli({
  ...common,
  site: 'facebook',
  name: 'post-comment',
  access: 'write',
  description: 'Comment on a Facebook post as --account (user id or username; dry-run unless --execute; refuses a second comment)',
  args: COMMENT_ARGS,
  columns: POST_COLUMNS,
  func: facebookPostComment,
});

cli({
  ...common,
  site: 'facebook',
  name: 'find-comment',
  access: 'read',
  description: 'Say whether --account (user id or username) commented on a Facebook post',
  args: FIND_ARGS,
  columns: FIND_COLUMNS,
  func: facebookFindComment,
});

export const __test__ = {
  parsePostUrl,
  parseAccount,
  markFacebookPost,
  inspectFacebookPost,
  markFacebookComposer,
  facebookSendButton,
  commentUrlFromCapture,
  facebookPostComment,
  facebookFindComment,
};
