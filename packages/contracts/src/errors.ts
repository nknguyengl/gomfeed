import { z } from 'zod';

/**
 * Error taxonomy shared by hub, agent and the collector backends.
 * The first ten codes are the collector's existing codes; then the write path and agents, then the
 * hub's HTTP errors.
 */
export const ERROR_CODES = [
  'NEED_SETUP',
  'NEED_LOGIN',
  'CHECKPOINT',
  'RATE_LIMITED',
  'UPSTREAM_BROKEN',
  'TIMEOUT',
  'NOT_FOUND',
  'BAD_INPUT',
  'BROWSER_OFFLINE', // Chrome or the account's profile is not open; not the account's fault
  'INTERRUPTED', // run was in progress when the process stopped
  'WRITE_UNKNOWN', // a write was dispatched but its outcome could not be confirmed; never retry blindly
  'AGENT_OFFLINE', // no agent with the required profile is connected
  'WRITES_OFF', // the agent of the account has posting turned off on its machine
  'AGENT_RESTING', // the agent takes no job for a while: several of its accounts were asked to verify themselves
  'LEASE_EXPIRED', // the agent's lease on a job ran out before it reported a result
  'VERSION_TOO_OLD', // the agent is below the minimum version the hub accepts
  'FORBIDDEN', // signed in, but not a member of the workspace or the role lacks the permission
  'WORKSPACE_LLM_DISABLED', // the hub runs every workspace on its own LLM provider (HUB_WORKSPACE_LLM=off)
  'BUDGET_EXHAUSTED', // the account has no free write slot within the budget horizon
  'DUPLICATE', // anti-spam: the post, the author (7 days) or a near-identical text already got a comment
  'CONFLICT', // the row changed since it was read (stale version) or another member already holds it
  'BUSY', // the hub is out of database connections or shutting down; retry later
  'INTERNAL', // unexpected server error; details are only in the server log
  'SITE_READING_DISABLED', // the hub has no page reader configured (no HUB_FIRECRAWL_API_KEY)
  'URL_BLOCKED', // the link is not a public web address, or the page reader refuses the site
  'UNREACHABLE', // the site did not answer, or answered an error
  'NOT_HTML', // the link is a file, not a web page
  'TOO_LITTLE_TEXT', // the page has almost no text to read
  'READER_UNAVAILABLE', // the page reader is down, out of credit, busy or refuses the hub's key
  'NAME_MISMATCH', // the name typed to confirm a deletion is not the workspace's name
  'WORKSPACE_DELETED', // the agent's workspace is deleted and may still be restored; retry later
  'DAILY_LIMIT_REACHED', // a hub-paid call (a free public tool, a suggestion before the workspace exists) used up its calls of the day, for the caller or for the whole hub
] as const;

export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

export function isErrorCode(value: unknown): value is ErrorCode {
  return ErrorCode.safeParse(value).success;
}

/** Body of every non-2xx answer from `/api/*` and `/agent/*`. Never carries stack traces. */
export const ErrorBody = z.strictObject({
  error: z.strictObject({
    code: ErrorCode,
    message: z.string(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;
