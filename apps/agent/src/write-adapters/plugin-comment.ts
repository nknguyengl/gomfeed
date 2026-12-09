// Facebook, Threads and Instagram: the agent's own browser commands `<site> post-comment` / `<site> find-comment`.
// They do their own checks (account, post, earlier comment) before the submit and name the outcome with an
// `SC_<ErrorCode>` code. Right before the submit the command creates the armed marker file the agent names; the
// file outlives a crash of the command, so the agent trusts a "not posted" code only while the marker is absent.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NotPostedError } from '../agent-error.ts';
import { ReplyRow, type ReadRepliesInput, type ReadRepliesOutput, type ReplyPlatform } from '@gomfeed/contracts/agent';
import { CommandError, type CommandArgs, type CommandRunner } from '../command-runner.ts';
import { safeCommentUrl, str, type CommentAdapter, type WriteContext } from './shared.ts';

/** Codes the commands raise for bad arguments, before they touch the page. The host's own refusals are `SC_` codes. */
const BEFORE_COMMAND = new Set(['ARGUMENT']);

/**
 * The failure of a plugin post, as "not posted" when the command (or the command host before it) says so and the submit
 * was never armed; else unchanged (the caller reports it as unknown).
 */
export function pluginPostFailure(err: unknown, armed: boolean): unknown {
  if (armed || !(err instanceof CommandError) || !err.hostCode) return err;
  const own = /^SC_([A-Z_]+)$/.exec(err.hostCode)?.[1];
  if (own && own !== 'WRITE_UNKNOWN' && err.code !== 'WRITE_UNKNOWN') return new NotPostedError(err.code, err.message, err.hint);
  if (BEFORE_COMMAND.has(err.hostCode)) return new NotPostedError(err.hostCode === 'ARGUMENT' ? 'BAD_INPUT' : err.code, err.message, err.hint);
  return err;
}

const commonArgs = (input: { url: string; text: string; account: string }, ctx: WriteContext): CommandArgs => ({
  url: input.url,
  text: input.text,
  account: input.account,
  ...(ctx.jobDir ? { 'screenshot-dir': ctx.jobDir } : {}),
});

export function pluginCommentAdapter(site: 'facebook' | 'threads' | 'instagram'): CommentAdapter {
  return {
    async post(runner, input, profile, signal, ctx) {
      if (!ctx.jobDir) throw new NotPostedError('UPSTREAM_BROKEN', 'no job folder for the armed marker; nothing was run');
      // The key is a UUID (contract), so it is safe as a file name.
      const armedFile = join(ctx.jobDir, `armed-${input.idempotencyKey}`);
      if (existsSync(armedFile)) throw new NotPostedError('UPSTREAM_BROKEN', 'a stale armed marker is in the fresh job folder; nothing was run');
      let rows;
      try {
        ({ rows } = await runner.run(site, 'post-comment', { ...commonArgs(input, ctx), 'armed-file': armedFile, execute: true }, profile, signal));
      } catch (err) {
        throw pluginPostFailure(err, existsSync(armedFile));
      }
      const row = rows[0];
      // A dry-run row or no row at all after an --execute run: the outcome is not known.
      if (row?.status !== 'posted') throw new Error(`${site} post-comment returned ${row ? `status "${str(row.status)}"` : 'no row'}`);
      return { commentUrl: safeCommentUrl(input.platform, row.comment_url) };
    },
    async find(runner, input, profile, signal, ctx) {
      const { rows } = await runner.run(site, 'find-comment', commonArgs(input, ctx), profile, signal);
      const row = rows[0];
      if (!row || typeof row.found !== 'boolean') throw new Error(`${site} find-comment returned no answer`);
      return { found: row.found, commentUrl: row.found ? safeCommentUrl(input.platform, row.comment_url) : null };
    },
  };
}

/** Reads the replies under one of our comments. Never posts. */
export type RepliesReader = (runner: CommandRunner, input: ReadRepliesInput, profile: string, signal: AbortSignal) => Promise<ReadRepliesOutput>;

const REPLY_STATES: ReadonlySet<string> = new Set(['ok', 'comment_missing', 'post_missing']);
const MAX_REPLIES = 100;

/**
 * Page text made safe to store: NUL removed (Postgres refuses it), lone surrogates replaced, and cut between
 * code points so an emoji is never split in half. `max` counts UTF-16 units, as the contract's bound does.
 */
export function clipText(value: string, max: number): string {
  let out = '';
  for (const ch of value.replace(/\u0000/g, '').toWellFormed()) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/**
 * One reply as the contract wants it, or null when it names no author. Fields the page gave in an odd shape
 * become null (links off the platform, a time that is not ISO with an offset) or are cut to the bound.
 */
function replyRow(platform: ReplyPlatform, raw: unknown): ReplyRow | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const author = clipText(str(r.author).trim(), 200).trim();
  if (!author) return null;
  const nativeId = str(r.nativeId).trim();
  const publishedAt = ReplyRow.shape.publishedAt.safeParse(r.publishedAt);
  return {
    nativeId: nativeId && nativeId.length <= 200 && !nativeId.includes('\u0000') ? nativeId : null,
    author,
    authorUrl: safeCommentUrl(platform, r.authorUrl),
    text: clipText(str(r.text), 5000),
    url: safeCommentUrl(platform, r.url),
    publishedAt: publishedAt.success ? publishedAt.data : null,
  };
}

/** Facebook and Threads: the plugin's `<site> comment-replies`, one row `{ state, complete, replies }`. */
export function pluginRepliesReader(site: ReplyPlatform): RepliesReader {
  return async (runner, input, profile, signal) => {
    const args: CommandArgs = { url: input.url, 'comment-url': input.commentUrl, text: input.text, account: input.account };
    const { rows } = await runner.run(site, 'comment-replies', args, profile, signal);
    const row = rows[0];
    if (!row || typeof row.state !== 'string' || !REPLY_STATES.has(row.state) || typeof row.complete !== 'boolean' || !Array.isArray(row.replies)) {
      throw new Error(`${site} comment-replies returned ${row ? 'a row without state, complete and replies' : 'no row'}`);
    }
    const replies = row.replies.map((r) => replyRow(input.platform, r)).filter((r): r is ReplyRow => r !== null);
    // Past the bound, keep the newest (the plugin lists them oldest first) and say the list is not whole.
    const cut = replies.length > MAX_REPLIES;
    return { state: row.state as ReadRepliesOutput['state'], complete: row.complete && !cut, replies: replies.slice(-MAX_REPLIES) };
  };
}
