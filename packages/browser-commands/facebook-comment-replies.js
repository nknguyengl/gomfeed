// facebook comment-replies --url=<post> --comment-url=<post?comment_id=C> --text=<our comment> --account=<id|username>
//
// Reads the replies under one of our comments. Never writes. It opens the comment's link (Facebook shows that
// comment first), expands only the "View N replies" controls of comment C's own thread, and lists the replies
// of C (articles whose own link carries `comment_id=C&reply_comment_id=R`), leaving out the account's own.
// The rest of the post is expanded only while C is not on the page yet.
//
// Completeness rule, as for find-comment: `comment_missing` is only said after every comment of the post was
// shown. `post_missing` only when the page has no post at all and says it is not available outside any post
// (a post sharing deleted content shows that notice inside the post, and is not missing). A page that does
// not settle, an expand that fails or a round limit reached throws instead.
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { expandFacebookComments, loggedInAs, markFacebookPost, parseAccount, parsePostUrl, requireSameAccount, showAllFacebookComments } from './facebook-comment.js';
import { POST_MARK, REPLY_ARGS, REPLY_COLUMNS, beforeSubmit, clipText, mergeInto, pause, readyState, requireText, scError, unwrap, waitFor } from './write-plugin-helpers.js';

const MAX_REPLIES = 100;

/** The comment link: a single-post link (same rules as --url) with a numeric `comment_id`. */
export function parseCommentUrl(raw) {
  const url = new URL(parsePostUrl(raw));
  const commentId = url.searchParams.get('comment_id') ?? '';
  if (!/^\d{1,30}$/.test(commentId)) throw new ArgumentError(`--comment-url must carry the comment's numeric comment_id: ${raw}`);
  if (url.searchParams.has('reply_comment_id')) throw new ArgumentError(`--comment-url must point to the comment, not to a reply: ${raw}`);
  return { url: url.toString(), commentId };
}

/**
 * Runs in the page (stringified, so self-contained). Classifies the page and reads comment `commentId`'s
 * thread inside the marked post container:
 * - `missing` only when no post is rendered and the "not available" notice stands outside every article;
 * - `found`: comment C (an article whose own link has `comment_id=C` and no `reply_comment_id`) is shown;
 * - `replies`: articles labelled "Reply by …" / "Phản hồi của …" whose own link carries `comment_id=C` and a
 *   `reply_comment_id`; "See more" inside them is clicked first (`expanded`), and the text leaves out the
 *   author link, the reply's own link and the action buttons;
 * - `threadMore`: a "View N replies" control is left in C's thread: the block holding C up to the next other
 *   comment. With `expandThread`, the first of them is clicked (`clicked`);
 * - `postMore` / `filtered`: the post still hides comments (only used while C is not found).
 */
export function facebookReplyPage(doc, pathname, postMark, commentId, expandThread) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const textOf = (el) => clean(el && (el.innerText || el.textContent));
  if (/^\/checkpoint/.test(pathname)) return { state: 'checkpoint' };
  if (/^\/login/.test(pathname) || doc.querySelector('form#login_form, input[name="pass"]')) return { state: 'auth' };
  const UNAVAILABLE = /This content isn't available|This content isn’t available|Nội dung này hiện không hiển thị|This page isn't available|This page isn’t available|Trang này không hiển thị/i;
  const roots = doc.querySelectorAll('[' + postMark + ']');
  const root = roots.length === 1 ? roots[0] : null;
  if (!root || !root.querySelector('[role="article"]')) {
    if (!doc.body) return { state: 'loading', reason: 'no page' };
    const outside = doc.body.cloneNode(true);
    for (const a of outside.querySelectorAll('[role="article"]')) a.remove();
    if (UNAVAILABLE.test(textOf(outside))) return { state: 'missing' };
    return { state: 'loading', reason: root ? 'post not rendered' : 'post container not marked' };
  }
  const base = doc.location ? doc.location.href : 'https://www.facebook.com/';
  const POST_PATH = /\/(posts|permalink)\/|^\/(story|permalink)\.php$/;
  const LABEL = /^(?:Comment by|Reply by|Bình luận của|Phản hồi của)\s+(.+?)(?:\s+(?:\d|a |an |about |một |khoảng ).*)?$/i;
  const REPLY = /^(?:Reply by|Phản hồi của)\s/i;
  const SEE_MORE = /^(See more|Xem thêm)$/i;
  const POST_MORE = /^(View more comments|View previous comments|View \d+ more comments?|View (all )?\d+ repl(y|ies)|View \d+ more repl(y|ies)|Xem thêm bình luận|Xem các bình luận trước|Xem \d+ bình luận khác|Xem (tất cả )?\d+ phản hồi|Xem thêm \d+ phản hồi)$/i;
  const THREAD_MORE = /^(View (all )?\d+ repl(y|ies)|View \d+ more repl(y|ies)|View (more|previous) replies|Xem (tất cả )?\d+ phản hồi|Xem thêm \d+ phản hồi|Xem thêm phản hồi|Xem các phản hồi trước)$/i;
  const SORT = /^(Most relevant|Top comments|Phù hợp nhất|Bình luận hàng đầu)$/i;
  const RESERVED = /^(groups|pages|events|watch|reel|reels|stories|photo|photos|photo\.php|story\.php|permalink\.php|share|hashtag|marketplace|gaming|friends|messages|notifications|settings|help|login|checkpoint|me|search|bookmarks|saved|ads|business|privacy|policies|l\.php|profile\.php|people)$/i;
  const parse = (href) => {
    try {
      return new URL(href, base);
    } catch {
      return null;
    }
  };
  /** The author link: the first profile link of the article (group member, profile.php, people, username). */
  const authorLink = (article) => {
    for (const link of article.querySelectorAll('a[href]')) {
      const u = parse(link.getAttribute('href'));
      if (!u || !/(^|\.)facebook\.com$/i.test(u.hostname)) continue;
      const segs = u.pathname.split('/').filter(Boolean);
      let m = u.pathname.match(/^\/groups\/[^/]+\/user\/(\d+)\/?$/);
      if (m) return { link, id: m[1], vanity: undefined };
      if (segs[0] === 'profile.php' && /^\d+$/.test(u.searchParams.get('id') || '')) return { link, id: u.searchParams.get('id'), vanity: undefined };
      m = u.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/);
      if (m) return { link, id: m[1], vanity: undefined };
      if (segs.length === 1 && !RESERVED.test(segs[0]) && /^[a-z0-9.]{3,80}$/i.test(segs[0])) return { link, id: undefined, vanity: segs[0].toLowerCase() };
    }
    return null;
  };
  /** The article's own link on the post path, with its comment_id and reply_comment_id. */
  const ownLink = (article) => {
    for (const link of article.querySelectorAll('a[href*="comment_id="]')) {
      const u = parse(link.getAttribute('href'));
      if (u && POST_PATH.test(u.pathname)) return { link, u };
    }
    return null;
  };
  /** A top-level comment article: its comment id, or null for anything else (replies, the post). */
  const commentOf = (a) => {
    const label = a.getAttribute('aria-label') || '';
    if (!LABEL.test(label) || REPLY.test(label)) return null;
    const own = ownLink(a);
    if (!own || own.u.searchParams.get('reply_comment_id')) return null;
    return own.u.searchParams.get('comment_id');
  };
  const articles = Array.from(root.querySelectorAll('[role="article"][aria-label]'));
  const target = articles.find((a) => commentOf(a) === commentId) || null;
  const buttons = (el) => (el.matches('[role="button"]') ? [el] : []).concat(Array.from(el.querySelectorAll('[role="button"]')));
  const busy = !!root.querySelector('[role="progressbar"]');
  const postMore = buttons(root).some((b) => POST_MORE.test(textOf(b)));
  const filtered = buttons(root).some((b) => SORT.test(textOf(b)));
  if (!target) return { state: busy ? 'loading' : 'ready', found: false, replies: [], expanded: 0, threadMore: false, postMore, filtered };

  // C's thread: the widest block around C that holds no other comment, then its following siblings up to the
  // next other comment (replies sit inside the comment's block on some layouts, right after it on others).
  const holdsOther = (el) => {
    const id = el.matches('[role="article"][aria-label]') ? commentOf(el) : null;
    if (id && id !== commentId) return true;
    return Array.from(el.querySelectorAll('[role="article"][aria-label]')).some((a) => {
      const other = commentOf(a);
      return other !== null && other !== commentId;
    });
  };
  let block = target;
  while (block.parentElement && block.parentElement !== root && !holdsOther(block.parentElement)) block = block.parentElement;
  const thread = [block];
  for (let s = block.nextElementSibling; s && !holdsOther(s); s = s.nextElementSibling) thread.push(s);
  const inThread = (el) => thread.some((part) => part === el || part.contains(el));

  const moreButtons = thread.flatMap((part) => buttons(part)).filter((b) => THREAD_MORE.test(textOf(b)));
  if (expandThread) {
    if (moreButtons.length === 0) return { state: 'ready', clicked: false };
    moreButtons[0].click();
    return { state: 'ready', clicked: true };
  }

  let expanded = 0;
  const replies = [];
  for (const a of articles) {
    const label = a.getAttribute('aria-label') || '';
    const m = label.match(LABEL);
    const own = ownLink(a);
    if (!m || !own || !REPLY.test(label) || !inThread(a)) continue;
    if (own.u.searchParams.get('comment_id') !== commentId) continue;
    const replyId = own.u.searchParams.get('reply_comment_id');
    if (!replyId) continue;
    for (const btn of buttons(a)) {
      if (SEE_MORE.test(textOf(btn))) {
        btn.click();
        expanded++;
      }
    }
    const author = authorLink(a);
    const body = a.cloneNode(true);
    const drop = new Set([own.link.getAttribute('href'), author ? author.link.getAttribute('href') : null]);
    for (const el of body.querySelectorAll('a[href], [role="button"]')) {
      if (el.getAttribute('role') === 'button' || drop.has(el.getAttribute('href'))) el.remove();
    }
    let authorUrl = null;
    if (author && author.id) authorUrl = 'https://www.facebook.com/profile.php?id=' + author.id;
    else if (author && author.vanity) authorUrl = 'https://www.facebook.com/' + author.vanity;
    own.u.hash = '';
    own.u.hostname = 'www.facebook.com';
    replies.push({
      nativeId: replyId,
      name: m[1].trim(),
      id: author ? author.id : undefined,
      vanity: author ? author.vanity : undefined,
      authorUrl,
      text: textOf(body),
      url: own.u.toString(),
    });
  }
  return { state: busy ? 'loading' : 'ready', found: true, replies, expanded, threadMore: moreButtons.length > 0, postMore, filtered };
}

const markScript = `(() => (${markFacebookPost.toString()})(document, ${JSON.stringify(POST_MARK)}))()`;
const pageScript = (commentId, expandThread) =>
  `(() => (${facebookReplyPage.toString()})(document, location.pathname, ${JSON.stringify(POST_MARK)}, ${JSON.stringify(commentId)}, ${expandThread}))()`;
const expandPostScript = `(() => (${expandFacebookComments.toString()})(document, ${JSON.stringify(POST_MARK)}))()`;
const showAllScript = (step) => `(() => (${showAllFacebookComments.toString()})(document, ${JSON.stringify(POST_MARK)}, ${step}))()`;

/**
 * Opens the comment's link and waits for the post. Returns 'missing' or 'ready'; throws for a checkpoint, the
 * login page, or a page that never shows one single post.
 */
async function openThread(page, url, commentId) {
  try {
    await page.goto(url, { waitUntil: 'load', settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open ${url}: ${err instanceof Error ? err.message : err}`);
  }
  let info = null;
  for (let i = 0; i < 20; i++) {
    const marked = unwrap(await page.evaluate(markScript).catch(() => null));
    info = unwrap(await page.evaluate(pageScript(commentId, false)).catch(() => null)) ?? info;
    if (info && info.state !== 'loading') break;
    if (marked === 'many' && i >= 2) {
      info = { state: 'loading', reason: 'more than one post container on the page' };
      break;
    }
    await pause(page, 0.5);
  }
  if (info?.state === 'checkpoint') throw scError('CHECKPOINT', 'Facebook shows a checkpoint for this account');
  if (info?.state === 'auth') throw new AuthRequiredError('www.facebook.com', 'Facebook shows the login page: log in with this Chrome profile');
  if (info?.state === 'missing') return 'missing';
  if (info?.state !== 'ready') throw new EmptyResultError('facebook comment', `No single post container on ${url} (${info?.reason ?? 'never rendered'})`);
  return 'ready';
}

/** Switches "Most relevant" (which hides comments) to "All comments"; throws when the filter stays on. */
async function showAllComments(page, script) {
  if (unwrap(await page.evaluate(showAllScript(1))) !== 'opened') throw new CommandExecutionError('Could not open the comment filter');
  const picked = await waitFor(async () => (unwrap(await page.evaluate(showAllScript(2))) === 'picked' ? true : null), 6);
  if (!picked) throw new CommandExecutionError('Could not switch the comments to "All comments"');
  const after = await waitFor(async () => {
    const i = unwrap(await page.evaluate(script));
    return i?.state === 'ready' && !i.filtered ? i : null;
  }, 6);
  if (!after) throw new CommandExecutionError('The comments are still filtered; cannot read them all');
}

/**
 * Comment C's replies and whether C was seen, or a throw when that cannot be read in full. Once C is shown,
 * only its own thread is expanded; before that, the post's comments are (to find C, or to prove it gone).
 */
async function readThread(page, commentId, rounds = 15) {
  const script = pageScript(commentId, false);
  const seen = new Map();
  let switched = false;
  for (let i = 0; ; i++) {
    let info = await readyState(page, script);
    // "See more" was clicked: read the replies again once they show their whole text.
    if (info.expanded > 0) {
      await pause(page, 0.5);
      info = await readyState(page, script);
    }
    if (!Array.isArray(info.replies)) throw new CommandExecutionError('The replies could not be read');
    if (info.found) {
      mergeInto(seen, info.replies, (r) => r.nativeId);
      if (!info.threadMore) return { found: true, replies: [...seen.values()] };
    } else if (info.filtered && !switched) {
      switched = true;
      await showAllComments(page, script);
      continue;
    } else if (!info.postMore) {
      return { found: false, replies: [] };
    }
    if (i >= rounds) throw new CommandExecutionError(`Comments or replies were still left to load after ${rounds} rounds; cannot read them all`);
    const clicked = info.found ? unwrap(await page.evaluate(pageScript(commentId, true)))?.clicked : unwrap(await page.evaluate(expandPostScript));
    if (clicked !== true) throw new CommandExecutionError('Could not expand the remaining comments or replies');
    await pause(page, 1);
  }
}

/** Is the reply by this account? By user id, else by username: the logged-in one or the hub handle's. */
function byMe(r, me, account) {
  if (r.id) return r.id === me.id || r.id === account.id;
  if (r.vanity) return r.vanity === me.vanity || r.vanity === account.vanity;
  return false;
}

async function facebookCommentReplies(page, kwargs) {
  if (!page) throw new CommandExecutionError('Browser session required for facebook comment-replies');
  return beforeSubmit(async () => {
    parsePostUrl(kwargs.url);
    const { url, commentId } = parseCommentUrl(kwargs['comment-url']);
    requireText(kwargs.text);
    const account = parseAccount(kwargs.account);
    if ((await openThread(page, url, commentId)) === 'missing') return [{ state: 'post_missing', complete: true, replies: [] }];
    const me = await loggedInAs(page);
    requireSameAccount(me, account);
    const thread = await readThread(page, commentId);
    if (!thread.found) return [{ state: 'comment_missing', complete: true, replies: [] }];
    const theirs = thread.replies.filter((r) => r.nativeId !== commentId && !byMe(r, me, account));
    // Replies show oldest first: past the bound, keep the newest and say the list is not whole.
    const replies = theirs.slice(-MAX_REPLIES).map((r) => ({
      nativeId: r.nativeId,
      author: clipText(r.name, 200),
      authorUrl: r.authorUrl,
      text: clipText(r.text, 5000),
      url: r.url,
      publishedAt: null,
    }));
    return [{ state: 'ok', complete: theirs.length <= MAX_REPLIES, replies }];
  });
}

cli({
  site: 'facebook',
  name: 'comment-replies',
  domain: 'www.facebook.com',
  strategy: Strategy.UI,
  browser: true,
  navigateBefore: false,
  access: 'read',
  description: 'List the replies under a comment of --account (user id or username) on a Facebook post',
  args: REPLY_ARGS,
  columns: REPLY_COLUMNS,
  func: facebookCommentReplies,
});

export const __test__ = { parseCommentUrl, facebookReplyPage, facebookCommentReplies };
