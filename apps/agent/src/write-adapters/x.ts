// X through the `twitter` browser commands. `twitter reply` has no dry-run and no account check, so the checks run first
// as separate reads: the logged-in profile and the conversation around the target post.
import { NotPostedError } from '../agent-error.ts';
import { CommandError, type CommandRunner } from '../command-runner.ts';
import { beforeSubmit, safeCommentUrl, sameAccount, str, textMatches, type CommentAdapter } from './shared.ts';

/** Posts of the conversation read to find the target and any earlier reply of the account. */
const THREAD_LIMIT = 100;

/**
 * Failures `twitter reply` reports before it clicks the reply button: the composer never opened, the text
 * never got in, or the button stayed disabled. Every other failure may come after the click.
 */
const BEFORE_CLICK = [
  /^Could not find the reply button on the target tweet/,
  /^Could not open the reply composer/,
  /^Could not find the reply text area/,
  /^Could not verify reply text in the composer/,
  /^Reply button is disabled or not found/,
];

export function tweetId(url: string): string {
  const id = /^\/[^/]+\/status\/(\d+)(?:\/|$)/.exec(new URL(url).pathname)?.[1];
  if (!id) throw new NotPostedError('BAD_INPUT', `not a post link on X: ${url}`);
  return id;
}

/** The failure of `twitter reply`, as "not posted" only when it provably stopped before the click. */
export function replyFailure(err: unknown): unknown {
  if (!(err instanceof CommandError)) return err;
  if (err.hostCode === 'ARGUMENT') return new NotPostedError('BAD_INPUT', err.message, err.hint);
  if (BEFORE_CLICK.some((re) => re.test(err.message))) {
    const code = /logged in/i.test(err.message) ? 'NEED_LOGIN' : 'UPSTREAM_BROKEN';
    return new NotPostedError(code, `twitter reply stopped before posting: ${err.message}`, err.hint);
  }
  return err;
}

/**
 * The conversation around the post. `twitter thread` stops at its limit (and silently on a page error), so a
 * full answer may hide replies: then no "not replied" answer is safe and this throws.
 */
async function conversation(runner: CommandRunner, id: string, profile: string, signal: AbortSignal) {
  const { rows } = await runner.run('twitter', 'thread', { limit: THREAD_LIMIT }, profile, signal, [id]);
  if (rows.length >= THREAD_LIMIT) throw new Error(`the conversation of post ${id} has ${THREAD_LIMIT} or more posts; the rest cannot be checked`);
  return rows.map((r) => ({ id: str(r.id), author: str(r.author), text: str(r.text), url: str(r.url) }));
}

export const xAdapter: CommentAdapter = {
  async post(runner, input, profile, signal) {
    const id = tweetId(input.url);
    await beforeSubmit(async () => {
      const { rows } = await runner.run('twitter', 'profile', {}, profile, signal);
      const me = str(rows[0]?.screen_name);
      if (!me) throw new NotPostedError('NEED_LOGIN', 'twitter profile did not name the logged-in account');
      if (!sameAccount(me, input.account)) throw new NotPostedError('FORBIDDEN', `logged in as @${me}, not @${input.account}; nothing was posted`);
      const posts = await conversation(runner, id, profile, signal);
      if (!posts.some((p) => p.id === id)) throw new NotPostedError('NOT_FOUND', `post ${id} is not available on X`);
      if (posts.some((p) => p.id !== id && sameAccount(p.author, input.account))) {
        throw new NotPostedError('DUPLICATE', `@${input.account} already replied in the conversation of post ${id}`);
      }
    });

    let rows;
    try {
      ({ rows } = await runner.run('twitter', 'reply', {}, profile, signal, [input.url, input.text]));
    } catch (err) {
      throw replyFailure(err);
    }
    const row = rows[0];
    if (row?.status !== 'success') throw new Error(`twitter reply returned ${row ? `status "${str(row.status)}"` : 'no row'}`);
    return { commentUrl: safeCommentUrl('x', row.url) };
  },

  async find(runner, input, profile, signal) {
    const id = tweetId(input.url);
    // Any reply by the account counts: its text may have been edited since.
    const posts = await conversation(runner, id, profile, signal);
    if (!posts.some((p) => p.id === id)) throw new Error(`post ${id} was not in its own conversation; replies cannot be checked`);
    const mine = posts.filter((p) => p.id !== id && sameAccount(p.author, input.account));
    const hit = mine.find((p) => textMatches(p.text, input.text)) ?? mine[0];
    return hit ? { found: true, commentUrl: safeCommentUrl('x', hit.url) } : { found: false, commentUrl: null };
  },
};
