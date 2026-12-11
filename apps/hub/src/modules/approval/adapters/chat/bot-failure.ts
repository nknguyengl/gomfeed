import type { ErrorCode } from '@gomfeed/contracts';

/**
 * Why a bot stopped or is failing, as stored on its row: `code` picks the sentence the settings
 * page shows, `detail` is the chat app's own words (tokens removed), shown only under the details.
 */
export interface BotFailure {
  code: ErrorCode;
  detail: string;
}

/**
 * What an HTTP-like status from a chat app means for the bot: the token is no longer accepted
 * (401), the bot lacks access (403), another process runs it (409), the app limits it (429).
 * `null` is a failure to reach the app at all; anything else is the app failing.
 */
export function botFailureCode(status: number | null): ErrorCode {
  switch (status) {
    case null:
      return 'UNREACHABLE';
    case 401:
      return 'NEED_SETUP';
    case 403:
      return 'FORBIDDEN';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'UPSTREAM_BROKEN';
  }
}
