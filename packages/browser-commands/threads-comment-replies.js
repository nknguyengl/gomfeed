// threads comment-replies --url=<post> --comment-url=<our reply post> --text=<our comment> --account=<handle>
//
// Reads the replies under one of our Threads replies. Never writes. Our reply is a post of its own
// (`/@me/post/<code>`); its page shows the thread above it (the post we replied to), then our post, then
// the replies to it. Only the posts after ours count, and the account's own posts are left out.
//
// Completeness rule, as for find-comment: the list is read until its end (bottom of the page, nothing
// loading, no "more replies" control); anything short of that throws. A page saying the post is not
// available is `comment_missing`: our reply is gone.
import { CommandExecutionError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { allReplies, inspectThreadsPage, openPost, parsePostUrl, scripts as threadsScripts } from './threads-reply.js';
import { POST_MARK, REPLY_ARGS, REPLY_COLUMNS, beforeSubmit, clipText, requireAccount, requireText, sameAccount, scError, unwrap } from './write-plugin-helpers.js';

const MAX_REPLIES = 100;

/**
 * Runs in the page (stringified, so self-contained). Per post code inside the marked container: its time,
 * author link and text without the author link, the time link and the action buttons.
 */
export function threadsPostDetails(doc, postMark) {
  const root = doc.querySelector('[' + postMark + ']');
  const out = {};
  if (!root) return out;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  for (const time of root.querySelectorAll('a[href*="/post/"] time[datetime]')) {
    const link = time.closest('a');
    const m = (link.getAttribute('href') || '').match(/\/@([\w.]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
    const box = time.closest('[data-pressable-container]');
    if (!m || !box || out[m[2]]) continue;
    const body = box.cloneNode(true);
    for (const el of body.querySelectorAll('a[href], [role="button"], button')) {
      const href = el.getAttribute('href') || '';
      if (el.matches('[role="button"], button') || /^\/@[\w.]+\/?$/.test(href) || /\/post\//.test(href)) el.remove();
    }
    out[m[2]] = { publishedAt: time.getAttribute('datetime'), body: clean(body.innerText || body.textContent) };
  }
  return out;
}

/** The page script of threads-reply.js, with each post's time and own text added. */
function inspectWithDetails(targetId) {
  return `(() => {
    const info = (${inspectThreadsPage.toString()})(document, window, location.pathname, ${JSON.stringify(targetId)}, ${JSON.stringify(POST_MARK)});
    if (info && Array.isArray(info.posts)) {
      const details = (${threadsPostDetails.toString()})(document, ${JSON.stringify(POST_MARK)});
      info.posts = info.posts.map((p) => Object.assign({}, p, details[p.id] || {}));
    }
    return info;
  })()`;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

async function threadsCommentReplies(page, kwargs) {
  if (!page) throw new CommandExecutionError('Browser session required for threads comment-replies');
  return beforeSubmit(async () => {
    parsePostUrl(kwargs.url);
    const target = parsePostUrl(kwargs['comment-url']);
    requireText(kwargs.text);
    const account = requireAccount(kwargs.account);
    const s = { ...threadsScripts(target.id), inspect: inspectWithDetails(target.id) };
    let info;
    try {
      info = await openPost(page, target, s);
    } catch (err) {
      // Only a page that says the post is gone is "comment_missing"; any other failure stays a failure.
      if (err instanceof EmptyResultError && unwrap(await page.evaluate(s.inspect).catch(() => null))?.state === 'missing') {
        return [{ state: 'comment_missing', complete: true, replies: [] }];
      }
      throw err;
    }
    if (!sameAccount(info.account, account)) throw scError('FORBIDDEN', `Logged in as @${info.account}, not @${account}; nothing was read`);
    const posts = await allReplies(page, s);
    const at = posts.findIndex((p) => p.id === target.id);
    if (at < 0) throw new CommandExecutionError(`Our post ${target.id} was not in the thread it opens`);
    const theirs = posts.slice(at + 1).filter((p) => !sameAccount(p.author, account));
    // The thread lists replies oldest first: past the bound, keep the newest and say the list is not whole.
    const replies = theirs.slice(-MAX_REPLIES).map((p) => ({
      nativeId: p.id,
      author: clipText(p.author, 200),
      authorUrl: `https://www.threads.com/@${p.author}`,
      text: clipText(p.body ?? p.text, 5000),
      url: `https://www.threads.com/@${p.author}/post/${p.id}`,
      publishedAt: typeof p.publishedAt === 'string' && ISO.test(p.publishedAt) ? p.publishedAt : null,
    }));
    return [{ state: 'ok', complete: theirs.length <= MAX_REPLIES, replies }];
  });
}

cli({
  site: 'threads',
  name: 'comment-replies',
  domain: 'www.threads.com',
  strategy: Strategy.UI,
  browser: true,
  navigateBefore: false,
  access: 'read',
  description: 'List the replies under a Threads reply of --account',
  args: REPLY_ARGS,
  columns: REPLY_COLUMNS,
  func: threadsCommentReplies,
});

export const __test__ = { threadsPostDetails, threadsCommentReplies };
