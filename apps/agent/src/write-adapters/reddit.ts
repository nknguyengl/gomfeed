// Reddit through the `reddit` browser commands. `reddit comment` has no dry-run and no account check, so the checks run
// first as separate reads: whoami, the post itself, and the account's recent comments.
// `reddit comment` exits 0 even when Reddit refused the comment; its row says `status: failed` instead.
import type { ErrorCode } from '@gomfeed/contracts/agent';
import { NotPostedError } from '../agent-error.ts';
import type { CommandRunner } from '../command-runner.ts';
import { beforeSubmit, safeCommentUrl, sameAccount, str, textMatches, type CommentAdapter } from './shared.ts';

/** Comments read to recognise an earlier comment on the same post. */
const HISTORY = 100;

const onPost = (postId: string) => (c: { url: string }) => c.url.toLowerCase().includes(`/comments/${postId}/`);

/** Reddit API errors that are a refusal: the comment was not created. Any other code may come after it was. */
const REFUSALS: Readonly<Record<string, ErrorCode>> = {
  RATELIMIT: 'RATE_LIMITED',
  USER_REQUIRED: 'NEED_LOGIN',
  THREAD_LOCKED: 'NOT_FOUND',
  TOO_OLD: 'NOT_FOUND',
  DELETED_LINK: 'NOT_FOUND',
  DELETED_COMMENT: 'NOT_FOUND',
  SUBREDDIT_NOEXIST: 'NOT_FOUND',
  NO_TEXT: 'BAD_INPUT',
  TOO_LONG: 'BAD_INPUT',
  NO_LINKS: 'FORBIDDEN',
  SUBREDDIT_NOTALLOWED: 'FORBIDDEN',
  BANNED_FROM_SUBREDDIT: 'FORBIDDEN',
  USER_BLOCKED: 'FORBIDDEN',
};

export function redditPostId(url: string): string {
  const id = /\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(new URL(url).pathname)?.[1];
  if (!id) throw new NotPostedError('BAD_INPUT', `not a Reddit post link: ${url}`);
  return id.toLowerCase();
}

async function loggedInAs(runner: CommandRunner, profile: string, signal: AbortSignal): Promise<string> {
  const { rows } = await runner.run('reddit', 'whoami', {}, profile, signal);
  const name = str(rows.find((r) => r.field === 'Username')?.value);
  if (!name) throw new NotPostedError('NEED_LOGIN', 'reddit whoami did not name the logged-in user');
  return name;
}

async function accountComments(runner: CommandRunner, account: string, profile: string, signal: AbortSignal) {
  const name = account.replace(/^u\//i, '');
  const { rows } = await runner.run('reddit', 'user-comments', { limit: HISTORY }, profile, signal, [name]);
  return rows.map((r) => ({ url: str(r.url), body: str(r.body) }));
}

/**
 * The account's comments on the post, read from its whole history. `user-comments` makes one call without
 * paging, so a full page may hide older comments: then no answer is safe and this throws.
 */
async function commentsOnPost(runner: CommandRunner, account: string, postId: string, profile: string, signal: AbortSignal) {
  const all = await accountComments(runner, account, profile, signal);
  if (all.length >= HISTORY) throw new Error(`u/${account} has ${HISTORY} or more recent comments; older ones cannot be checked`);
  return all.filter(onPost(postId));
}


/**
 * What a `status: failed` row means. Only a known Reddit refusal code (`CODE: text`) or a 401/403/429 status
 * says the comment was not accepted; anything else (an unknown code, a script or network error, a 5xx) may
 * have happened after Reddit took it.
 */
export function redditRefusal(message: string): ErrorCode | null {
  const api = /^([A-Z_]+): /.exec(message)?.[1];
  if (api) return Object.hasOwn(REFUSALS, api) ? (REFUSALS[api] ?? null) : null;
  const status = /^HTTP (\d{3})$/.exec(message.trim())?.[1];
  if (status === '401' || status === '403') return 'NEED_LOGIN';
  if (status === '429') return 'RATE_LIMITED';
  return null;
}

export const redditAdapter: CommentAdapter = {
  async post(runner, input, profile, signal) {
    const postId = redditPostId(input.url);
    await beforeSubmit(async () => {
      const me = await loggedInAs(runner, profile, signal);
      if (!sameAccount(me, input.account)) throw new NotPostedError('FORBIDDEN', `logged in as ${me}, not u/${input.account}; nothing was posted`);
      const post = await runner.run('reddit', 'read', { limit: 1, depth: 1 }, profile, signal, [postId]);
      if (post.rows.length === 0) throw new NotPostedError('NOT_FOUND', `Reddit post ${postId} is not available`);
      if ((await commentsOnPost(runner, input.account, postId, profile, signal)).length > 0) {
        throw new NotPostedError('DUPLICATE', `u/${input.account} already commented on post ${postId}`);
      }
    });

    const { rows } = await runner.run('reddit', 'comment', {}, profile, signal, [postId, input.text]);
    const row = rows[0];
    if (row?.status === 'failed') {
      const message = str(row.message);
      const code = redditRefusal(message);
      if (code) throw new NotPostedError(code, `Reddit refused the comment: ${message}`);
      throw new Error(`reddit comment failed after it may have been sent: ${message}`);
    }
    if (row?.status !== 'success') throw new Error(`reddit comment returned ${row ? `status "${str(row.status)}"` : 'no row'}`);
    // The command does not return the comment's link; the account's newest comments do. Best effort only.
    const mine = await accountComments(runner, input.account, profile, signal).catch(() => []);
    const hit = mine.find((c) => onPost(postId)(c) && textMatches(c.body, input.text));
    return { commentUrl: safeCommentUrl('reddit', hit?.url) };
  },

  async find(runner, input, profile, signal) {
    const postId = redditPostId(input.url);
    // Any comment by the account counts: its text may have been edited since.
    const mine = await commentsOnPost(runner, input.account, postId, profile, signal);
    const hit = mine.find((c) => textMatches(c.body, input.text)) ?? mine[0];
    return hit ? { found: true, commentUrl: safeCommentUrl('reddit', hit.url) } : { found: false, commentUrl: null };
  },
};
