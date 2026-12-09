// The comment writer the job loop uses: picks the platform's adapter and runs it through the command host.
import type { ReadRepliesInput, ReplyPlatform, SocialPlatform } from '@gomfeed/contracts/agent';
import type { ReadReplies, WriteRunner } from '../job-execution.ts';
import type { CommandRunner } from '../command-runner.ts';
import { pluginCommentAdapter, pluginRepliesReader, type RepliesReader } from './plugin-comment.ts';
import { redditAdapter } from './reddit.ts';
import type { CommentAdapter } from './shared.ts';
import { xAdapter } from './x.ts';

export const COMMENT_ADAPTERS: Record<SocialPlatform, CommentAdapter> = {
  facebook: pluginCommentAdapter('facebook'),
  threads: pluginCommentAdapter('threads'),
  // The built-in `instagram comment` picks a post by author + index; the plugin targets the post's URL.
  instagram: pluginCommentAdapter('instagram'),
  reddit: redditAdapter,
  x: xAdapter,
};

export function createWriteRunner(runner: CommandRunner, adapters: Record<SocialPlatform, CommentAdapter> = COMMENT_ADAPTERS): WriteRunner {
  return {
    post: (input, profile, signal, ctx = {}) => adapters[input.platform].post(runner, input, profile, signal, ctx),
    verify: (input, profile, signal, ctx = {}) => adapters[input.platform].find(runner, input, profile, signal, ctx),
  };
}

export const REPLY_READERS: Record<ReplyPlatform, RepliesReader> = {
  facebook: pluginRepliesReader('facebook'),
  threads: pluginRepliesReader('threads'),
};

export function createRepliesReader(runner: CommandRunner, readers: Record<ReplyPlatform, RepliesReader> = REPLY_READERS): ReadReplies {
  return (input: ReadRepliesInput, profile, signal) => readers[input.platform](runner, input, profile, signal);
}
