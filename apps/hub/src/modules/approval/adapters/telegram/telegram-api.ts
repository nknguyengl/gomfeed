import { autoRetry } from '@grammyjs/auto-retry';
import { Bot, GrammyError, HttpError } from 'grammy';
import { scrubString } from '../../../../platform/logger.ts';

/** Seconds a single Bot API call may take; above the long poll's 30 s. */
const CALL_TIMEOUT_SECONDS = 60;
/** An admin waits on the token check: no retries, a short timeout. */
const CHECK_TIMEOUT_SECONDS = 10;

export interface TelegramBotOptions {
  /** `HUB_TELEGRAM_API_ROOT`: Telegram, a self-hosted Bot API server, or a fake in tests. */
  apiRoot: string;
  /**
   * A person waits on the call (the token check of the settings page): no retries, a 10 s
   * timeout. Otherwise flood limits (429 `retry_after` up to 60 s), 5xx and network errors are
   * retried up to three times.
   */
  interactive?: boolean;
}

/**
 * The one place a grammY bot is made, so every Bot API URL comes from `apiRoot` and every call
 * goes through the same retry policy. grammY's debug output stays off: it would print the token.
 */
export function telegramBot(token: string, options: TelegramBotOptions): Bot {
  const bot = new Bot(token, {
    client: { apiRoot: options.apiRoot, timeoutSeconds: options.interactive ? CHECK_TIMEOUT_SECONDS : CALL_TIMEOUT_SECONDS },
  });
  if (!options.interactive) bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 60 }));
  return bot;
}

/** The Bot API error code of `err` (401, 403, 409, 429…), null for a network failure or anything else. */
export function telegramErrorCode(err: unknown): number | null {
  return err instanceof GrammyError ? err.error_code : null;
}

/** Telegram's description of `err` in lower case, for matching ("message is not modified"…). */
export function telegramDescription(err: unknown): string {
  return err instanceof GrammyError ? err.description.toLowerCase() : '';
}

/** Whether `err` is a failure to reach the Bot API at all (network, timeout). */
export function isTelegramNetworkError(err: unknown): err is HttpError {
  return err instanceof HttpError;
}

/** Anything shaped like a BotFather token (`<bot id>:<secret>`), wherever it appears. */
const TOKEN_PATTERN = /\d{5,20}:[A-Za-z0-9_-]{30,100}/g;

/**
 * A message for logs and `telegram_bots.last_error`: Telegram's description, or the network
 * failure, with any bot token removed (request URLs carry it, a description may echo it; `token`,
 * when known, is removed whatever its shape). At most 500 characters. Log this text, never the
 * raw error.
 */
export function telegramErrorText(err: unknown, token?: string): string {
  let text: string;
  if (err instanceof GrammyError) text = `${err.error_code}: ${err.description}`;
  else if (err instanceof HttpError) text = `network: ${err.message}${err.error instanceof Error ? ` (${err.error.message})` : ''}`;
  else if (err instanceof Error) text = err.message;
  else text = String(err);
  if (token) text = text.replaceAll(token, '[redacted]');
  return scrubString(text.replace(TOKEN_PATTERN, '[redacted]')).slice(0, 500);
}
