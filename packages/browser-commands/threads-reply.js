// threads post-comment --url=<post> --text=<text> --account=<handle> [--execute=true --armed-file=<path>] [--screenshot-dir=<dir>]
// threads find-comment --url=<post> --text=<text> --account=<handle>
//
// post-comment is a dry-run unless --execute: it opens the post, checks the logged-in account, the post and
// that the account has not replied yet, opens and fills the reply composer, screenshots and clears it. With
// --execute it writes the armed marker, submits exactly once and confirms the reply under the post.
// find-comment says whether the account replied, and only says "no" after every reply was read.
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import {
  COMMENT_ARGS,
  COMPOSER_MARK,
  FIND_ARGS,
  FIND_COLUMNS,
  POST_COLUMNS,
  POST_MARK,
  SHOT_MARK,
  armedSubmit,
  beforeSubmit,
  clearComposerScript,
  fillComposer,
  isExecute,
  maybePosted,
  mergeInto,
  readyState,
  requireAccount,
  requireArmedFile,
  requireSingleLine,
  requireText,
  sameAccount,
  scError,
  pause,
  takeScreenshot,
  textMatches,
  unwrap,
  waitFor,
} from './write-plugin-helpers.js';

/** https://www.threads.com|net/@user/post/<code> → { url, id, author } on threads.com. */
export function parsePostUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new ArgumentError(`--url is not a URL: ${raw}`);
  }
  const m = url.pathname.match(/^\/@([\w.]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
  if (url.protocol !== 'https:' || !/^(www\.)?threads\.(com|net)$/.test(url.hostname.toLowerCase()) || !m) {
    throw new ArgumentError(`--url must be a Threads post link like https://www.threads.com/@user/post/<code>: ${raw}`);
  }
  return { url: `https://www.threads.com/@${m[1]}/post/${m[2]}`, author: m[1], id: m[2] };
}

/**
 * Runs in the page (stringified, so self-contained). Classifies the post page, reads the logged-in username
 * from the "Profile" nav link, marks the single main region holding the target with `postMark`, and lists
 * the posts inside it (the target and the replies under it). `complete` facts: scrolled to the bottom, no
 * spinner, no "more replies" control left.
 */
export function inspectThreadsPage(doc, win, pathname, targetId, postMark) {
  const text = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  if (/^\/login/.test(pathname)) return { state: 'auth' };
  if (/Sorry, this page isn't available|Sorry, this page isn’t available|Rất tiếc, trang này hiện không khả dụng|Post unavailable|Bài viết không khả dụng/i.test(text(doc.body))) {
    return { state: 'missing' };
  }
  let account = null;
  for (const svg of doc.querySelectorAll('svg[aria-label="Profile"], svg[aria-label="Trang cá nhân"]')) {
    const m = ((svg.closest('a') && svg.closest('a').getAttribute('href')) || '').match(/^\/@([\w.]+)\/?$/);
    if (m) {
      account = m[1];
      break;
    }
  }
  if (!account && doc.querySelector('a[href*="/login"]')) return { state: 'auth' };
  const targetLink = (root) => root.querySelector('a[href*="/post/' + targetId + '"] time[datetime]');
  const regions = Array.from(new Set(doc.querySelectorAll('main, [role="main"]'))).filter((r) => targetLink(r));
  const outer = regions.filter((r) => !regions.some((o) => o !== r && o.contains(r)));
  for (const el of doc.querySelectorAll('[' + postMark + ']')) el.removeAttribute(postMark);
  if (outer.length === 0) return { state: 'loading', reason: 'target post not rendered', account };
  if (outer.length > 1) return { state: 'ambiguous', account };
  const root = outer[0];
  root.setAttribute(postMark, '1');
  const posts = [];
  for (const time of root.querySelectorAll('a[href*="/post/"] time[datetime]')) {
    const m = (time.closest('a').getAttribute('href') || '').match(/\/@([\w.]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
    if (!m) continue;
    const box = time.closest('[data-pressable-container]');
    posts.push({ author: m[1], id: m[2], text: text(box) });
  }
  const MORE = /^(Show more replies|View more replies|Show hidden replies|See more replies|Xem thêm câu trả lời|Hiện thêm câu trả lời|Xem câu trả lời bị ẩn)$/i;
  const more = Array.from(root.querySelectorAll('[role="button"], button')).some((b) => MORE.test(text(b)));
  const busy = !!root.querySelector('[role="progressbar"], [aria-busy="true"]');
  const se = doc.scrollingElement || doc.documentElement;
  const atBottom = (win.scrollY || 0) + (win.innerHeight || 0) >= (se ? se.scrollHeight : 0) - 4;
  return { state: busy ? 'loading' : 'ready', account, posts, more, atBottom };
}

/** Runs in the page: clicks one "more replies" control inside the post container; true when clicked. */
export function expandThreadsReplies(doc, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return false;
  const MORE = /^(Show more replies|View more replies|Show hidden replies|See more replies|Xem thêm câu trả lời|Hiện thêm câu trả lời|Xem câu trả lời bị ẩn)$/i;
  const btn = Array.from(root.querySelectorAll('[role="button"], button')).find((b) => MORE.test((b.textContent || '').replace(/\s+/g, ' ').trim()));
  if (!btn) return false;
  btn.click();
  return true;
}

/** Runs in the page: the number of open dialogs that hold a visible text box. */
export function threadsComposerDialogs(doc) {
  const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  return Array.from(doc.querySelectorAll('[role="dialog"]')).filter((d) => Array.from(d.querySelectorAll('[contenteditable="true"][role="textbox"]')).some(visible));
}

/**
 * Runs in the page: marks the composer of the single open reply dialog (the text box with `mark`, the dialog
 * with `shotMark` so screenshots show it). Null unless exactly one dialog with exactly one text box is open.
 */
export function markThreadsComposer(doc, mark, shotMark) {
  const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"]')).filter((d) => Array.from(d.querySelectorAll('[contenteditable="true"][role="textbox"]')).some(visible));
  if (dialogs.length !== 1) return null;
  const boxes = Array.from(dialogs[0].querySelectorAll('[contenteditable="true"][role="textbox"]')).filter(visible);
  if (boxes.length !== 1) return null;
  for (const el of doc.querySelectorAll('[' + mark + '], [' + shotMark + ']')) {
    el.removeAttribute(mark);
    el.removeAttribute(shotMark);
  }
  boxes[0].setAttribute(mark, '1');
  dialogs[0].setAttribute(shotMark, '1');
  return { label: boxes[0].getAttribute('aria-label') };
}

/** Runs in the page: clicks the Reply action of the target post, inside the post container. */
export function openThreadsComposer(doc, targetId, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  if (!root) return false;
  for (const time of root.querySelectorAll('a[href*="/post/' + targetId + '"] time[datetime]')) {
    const box = time.closest('[data-pressable-container]');
    const svg = box && box.querySelector('svg[aria-label="Reply"], svg[aria-label="Trả lời"]');
    const btn = svg && (svg.closest('[role="button"]') || svg.parentElement);
    if (btn) {
      btn.click();
      return true;
    }
  }
  return false;
}

/**
 * Runs in the page: the enabled "Post" button of the marked composer's dialog. With `click` it clicks it
 * (the single submit); without, it only says whether there is one.
 */
export function threadsPostButton(doc, mark, click) {
  const composer = doc.querySelector('[' + mark + ']');
  const dialog = composer && composer.closest('[role="dialog"]');
  if (!dialog) return { submitted: false, found: false, reason: 'composer disappeared' };
  const SEND = /^(Post|Reply|Đăng|Trả lời)$/i;
  const btn = Array.from(dialog.querySelectorAll('[role="button"], button')).find(
    (b) => SEND.test((b.textContent || '').replace(/\s+/g, ' ').trim()) && b.getAttribute('aria-disabled') !== 'true' && !b.disabled && !b.contains(composer),
  );
  if (!btn) return { submitted: false, found: false, reason: 'no Post button in the reply dialog' };
  if (!click) return { submitted: false, found: true };
  btn.click();
  return { submitted: true, found: true };
}

export const scripts = (targetId) => ({
  inspect: `(() => (${inspectThreadsPage.toString()})(document, window, location.pathname, ${JSON.stringify(targetId)}, ${JSON.stringify(POST_MARK)}))()`,
  expand: `(() => (${expandThreadsReplies.toString()})(document, ${JSON.stringify(POST_MARK)}))()`,
  dialogs: `(() => (${threadsComposerDialogs.toString()})(document).length)()`,
  mark: `(() => (${markThreadsComposer.toString()})(document, ${JSON.stringify(COMPOSER_MARK)}, ${JSON.stringify(SHOT_MARK)}))()`,
  open: `(() => (${openThreadsComposer.toString()})(document, ${JSON.stringify(targetId)}, ${JSON.stringify(POST_MARK)}))()`,
  send: (click) => `(() => (${threadsPostButton.toString()})(document, ${JSON.stringify(COMPOSER_MARK)}, ${click}))()`,
});

export async function openPost(page, target, s) {
  try {
    await page.goto(target.url, { waitUntil: 'load', settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open ${target.url}: ${err instanceof Error ? err.message : err}`);
  }
  let info = null;
  for (let i = 0; i < 20; i++) {
    info = unwrap(await page.evaluate(s.inspect).catch(() => null)) ?? info;
    if (info && info.state !== 'loading') break;
    await pause(page, 0.5);
  }
  if (info?.state === 'auth') throw new AuthRequiredError('www.threads.com', 'Threads shows the logged-out page: log in with this Chrome profile');
  if (info?.state === 'missing') throw new EmptyResultError('threads comment', `Post is not available (deleted or private): ${target.url}`);
  if (info?.state === 'ambiguous') throw new EmptyResultError('threads comment', `More than one region shows the target post on ${target.url}`);
  if (info?.state !== 'ready') throw new EmptyResultError('threads comment', `The target post never rendered on ${target.url}`);
  if (!info.account) throw new AuthRequiredError('www.threads.com', 'Cannot tell which account is logged in (no Profile link in the navigation)');
  return info;
}

/** Replies by `account` under the target (the target itself excluded). */
const repliesBy = (posts, account, targetId) => posts.filter((p) => p.id !== targetId && sameAccount(p.author, account));

/**
 * Every reply under the target, or a throw. Shared by the pre-check and find-comment. The list is
 * virtualized, so replies are merged by id across scroll rounds. Complete means: at the bottom of the page,
 * nothing loading, no "more replies" control, and no new reply for two rounds in a row.
 */
export async function allReplies(page, s, maxRounds = 30) {
  const seen = new Map();
  let stable = 0;
  for (let i = 0; i < maxRounds; i++) {
    const info = await readyState(page, s.inspect);
    if (!Array.isArray(info.posts)) throw new CommandExecutionError('The replies could not be read');
    const before = seen.size;
    mergeInto(seen, info.posts, (p) => p.id);
    stable = seen.size === before && i > 0 ? stable + 1 : 0;
    if (info.more) {
      if (unwrap(await page.evaluate(s.expand)) !== true) throw new CommandExecutionError('Could not expand the remaining replies');
      stable = 0;
    } else if (info.atBottom && stable >= 2) {
      return [...seen.values()];
    } else {
      await page.scroll('down', 1500);
    }
    await pause(page, 1);
  }
  throw new CommandExecutionError(`The replies did not finish loading after ${maxRounds} rounds; cannot check them all`);
}

async function threadsPostComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for threads post-comment');
  const startedAt = Date.now();
  const execute = isExecute(kwargs.execute);
  const dir = kwargs['screenshot-dir'];
  const { target, s, text, account, fillMode, shots, armedFile } = await beforeSubmit(async () => {
    const target = parsePostUrl(kwargs.url);
    const text = requireSingleLine(requireText(kwargs.text));
    const account = requireAccount(kwargs.account);
    const armedFile = execute ? requireArmedFile(kwargs) : null;
    const s = scripts(target.id);
    const info = await openPost(page, target, s);
    if (!sameAccount(info.account, account)) throw scError('FORBIDDEN', `Logged in as @${info.account}, not @${account}; nothing was posted`);
    if (repliesBy(await allReplies(page, s), account, target.id).length) throw scError('DUPLICATE', `@${account} already replied on ${target.url}`);
    await readyState(page, s.inspect);
    if (unwrap(await page.evaluate(s.dialogs)) !== 0) throw new CommandExecutionError('A composer is already open on the page; refusing to guess which post it replies to');
    if (unwrap(await page.evaluate(s.open)) !== true) throw new CommandExecutionError(`No Reply action on the target post on ${target.url}`);
    const composer = await waitFor(async () => unwrap(await page.evaluate(s.mark)), 10);
    if (!composer) throw new CommandExecutionError(`The reply dialog did not open on ${target.url}`);
    const filled = await fillComposer(page, text);
    if (!unwrap(await page.evaluate(s.send(false)))?.found) throw new CommandExecutionError('No Post button in the reply dialog; nothing was sent');
    const shots = [await takeScreenshot(page, 'threads', 'before', dir)].filter(Boolean);
    return { target, s, text, account, fillMode: filled.mode, shots, armedFile };
  });
  // Typing must never have sent the reply on its own.
  const check = unwrap(await page.evaluate(s.inspect).catch(() => null));
  if (!check || check.state !== 'ready' || repliesBy(check.posts ?? [], account, target.id).length > 0) {
    throw maybePosted(new Error('the post could not be re-read after filling the composer, or the reply appeared before any submit'));
  }
  if (!execute) {
    await page.evaluate(clearComposerScript).catch(() => false);
    return [{ status: 'dry-run', post_url: target.url, account, comment_url: null, fill_mode: fillMode, screenshots: shots, elapsed_ms: Date.now() - startedAt }];
  }

  // From the armed marker on, the reply may be live: every failure is "unknown", never "not posted".
  const submit = await armedSubmit(page, armedFile, s.send(true));
  if (!submit?.submitted) throw maybePosted(new Error(`the Post button was not clicked (${submit?.reason ?? 'no result'})`));
  try {
    const mine = await waitFor(async () => {
      const info = unwrap(await page.evaluate(s.inspect));
      return repliesBy(info?.posts ?? [], account, target.id).find((p) => textMatches(p.text, text)) ?? null;
    }, 30);
    shots.push(...[await takeScreenshot(page, 'threads', 'after', dir)].filter(Boolean));
    if (!mine) throw new CommandExecutionError('the reply did not show up under the post after submitting');
    return [
      {
        status: 'posted',
        post_url: target.url,
        account,
        comment_url: `https://www.threads.com/@${mine.author}/post/${mine.id}`,
        fill_mode: fillMode,
        screenshots: shots,
        elapsed_ms: Date.now() - startedAt,
      },
    ];
  } catch (err) {
    throw maybePosted(err);
  }
}

async function threadsFindComment(page, kwargs) {
  if (!page) throw scError('NEED_SETUP', 'Browser session required for threads find-comment');
  return beforeSubmit(async () => {
    const target = parsePostUrl(kwargs.url);
    const text = requireText(kwargs.text);
    const account = requireAccount(kwargs.account);
    const s = scripts(target.id);
    await openPost(page, target, s);
    const mine = repliesBy(await allReplies(page, s), account, target.id);
    await takeScreenshot(page, 'threads', 'verify', kwargs['screenshot-dir']);
    const best = mine.find((p) => textMatches(p.text, text)) ?? mine[0];
    const url = best ? `https://www.threads.com/@${best.author}/post/${best.id}` : null;
    return [{ found: !!best, comment_url: url, account, post_url: target.url }];
  });
}

const common = { domain: 'www.threads.com', strategy: Strategy.UI, browser: true, navigateBefore: false };

cli({
  ...common,
  site: 'threads',
  name: 'post-comment',
  access: 'write',
  description: 'Reply to a Threads post as --account (dry-run unless --execute; refuses a second reply)',
  args: COMMENT_ARGS,
  columns: POST_COLUMNS,
  func: threadsPostComment,
});

cli({
  ...common,
  site: 'threads',
  name: 'find-comment',
  access: 'read',
  description: 'Say whether --account replied under a Threads post',
  args: FIND_ARGS,
  columns: FIND_COLUMNS,
  func: threadsFindComment,
});

export const __test__ = { parsePostUrl, inspectThreadsPage, threadsPostButton, threadsPostComment, threadsFindComment };
