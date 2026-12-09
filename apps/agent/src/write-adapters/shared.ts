// What every comment adapter shares: the runner contract, the "before the submit" boundary, and the
// comparisons used to recognise the account and a comment's text.
import type { SocialPlatform, VerifyCommentInput, WriteCommentInput } from '@gomfeed/contracts/agent';
import { AgentError, NotPostedError, errorMessage } from '../agent-error.ts';
import { isAllowedPostUrl } from '../job-allowlist.ts';
import type { CommandRunner } from '../command-runner.ts';

export interface WriteContext {
  /**
   * A private folder made fresh for this job and removed after it: commands leave screenshots here (uploaded
   * as job artifacts) and the plugins' armed marker (see plugin-comment.ts).
   */
  jobDir?: string;
}

export interface CommentOutput {
  commentUrl: string | null;
}
export interface FindOutput {
  found: boolean;
  commentUrl: string | null;
}

/** One platform's way to post and to look for a comment. */
export interface CommentAdapter {
  post(runner: CommandRunner, input: WriteCommentInput, profile: string, signal: AbortSignal, ctx: WriteContext): Promise<CommentOutput>;
  find(runner: CommandRunner, input: VerifyCommentInput, profile: string, signal: AbortSignal, ctx: WriteContext): Promise<FindOutput>;
}

/**
 * Runs the reads that come before a submit. Whatever they throw (including a stop) is a definite
 * "not posted": nothing that could write has run yet.
 */
export async function beforeSubmit<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof NotPostedError) throw err;
    if (err instanceof AgentError) throw new NotPostedError(err.code, err.message, err.hint);
    throw new NotPostedError('UPSTREAM_BROKEN', errorMessage(err));
  }
}

/** A comment URL worth reporting: https, on the platform's own hosts, within the contract's bound. */
export function safeCommentUrl(platform: SocialPlatform, raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  return isAllowedPostUrl(platform, raw) ? raw : null;
}

export const normalizeText = (s: unknown): string =>
  String(s ?? '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Handles compare without case, a leading "@" or "u/". */
export const normalizeAccount = (s: unknown): string =>
  normalizeText(s)
    .replace(/^(@|u\/)/i, '')
    .toLowerCase();
export const sameAccount = (a: unknown, b: unknown): boolean => {
  const x = normalizeAccount(a);
  return x !== '' && x === normalizeAccount(b);
};

/**
 * Does a shown comment hold the posted text? Listings truncate long bodies ("...", "See more"), so a long
 * enough prefix of the posted text also counts.
 */
export function textMatches(shown: unknown, posted: unknown): boolean {
  const a = normalizeText(shown)
    .replace(/(…|\.\.\.)?\s*(See more|Xem thêm)?$/i, '')
    .trim();
  const b = normalizeText(posted);
  if (!a || !b) return false;
  if (a === b || a.includes(b)) return true;
  return a.length >= Math.min(80, b.length) && b.startsWith(a);
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
