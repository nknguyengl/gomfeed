import { scrubString } from '../../../../platform/logger.ts';

/** An admin waits on the token check: a short timeout. */
const CHECK_TIMEOUT_MS = 10_000;
/** A send or any other short call. */
const CALL_TIMEOUT_MS = 30_000;
/** A long poll may take its own timeout and this much more before the call is given up. */
const POLL_SLACK_MS = 15_000;
/** Zalo refuses longer texts (400). */
export const ZALO_TEXT_MAX = 2000;

/** The bot, as `getMe` describes it. */
export interface ZaloBotInfo {
  id: string;
  /** `bot.xxxx` */
  accountName: string | null;
  displayName: string | null;
}

/** A message someone sent the bot (`getUpdates`); only private text messages are acted on. */
export interface ZaloMessage {
  chatId: string;
  /** `PRIVATE` for a chat with one person. */
  chatType: string;
  fromId: string | null;
  displayName: string | null;
  /** Empty for anything that is not text (sticker, image…). */
  text: string;
}

/**
 * Zalo answered with `ok: false`. Business errors come with HTTP 200 and the code in the body:
 * 401 a rejected token, 408 a long poll with nothing (or one cut short by another poll), 410 an
 * unknown chat, 429 over the bot's quota, 400 a refused message.
 */
export class ZaloApiError extends Error {
  constructor(
    readonly code: number,
    readonly description: string,
  ) {
    super(`${code}: ${description}`);
  }
}

/** Zalo could not be reached (network, timeout) or answered something that is not the Bot API. */
export class ZaloNetworkError extends Error {}

export interface ZaloClientOptions {
  /** `HUB_ZALO_API_ROOT`: Zalo, or a fake in tests. */
  apiRoot: string;
  /** A person waits on the call (the token check of the settings page): a 10 s timeout. */
  interactive?: boolean;
}

/** The Zalo Bot API calls the hub uses, for one token. */
export interface ZaloClient {
  getMe(signal?: AbortSignal): Promise<ZaloBotInfo>;
  /** One message, or null when the long poll ended without one (408). */
  getUpdates(timeoutSeconds: number, signal?: AbortSignal): Promise<ZaloMessage | null>;
  /** The id of the message sent. Plain text only: Zalo shows markup as typed. */
  sendMessage(chatId: string, text: string, signal?: AbortSignal): Promise<string>;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null);

/**
 * The one place a Zalo bot is called (`<root>/bot<token>/<method>`, POST with a JSON body). The
 * token is in every URL: errors never carry the URL, and text for logs goes through `zaloErrorText`.
 */
export function zaloClient(token: string, options: ZaloClientOptions): ZaloClient {
  const base = `${options.apiRoot.replace(/\/+$/, '')}/bot${token}`;
  const call = async (method: string, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let payload: unknown;
    try {
      response = await fetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      payload = await response.json().catch(() => null);
    } catch (err) {
      if (signal?.aborted) throw err;
      const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
      throw new ZaloNetworkError(`network: ${err instanceof Error ? err.message : String(err)}${cause}`);
    }
    const reply = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    if (reply?.ok === true) return reply.result;
    if (reply && typeof reply.error_code === 'number') throw new ZaloApiError(reply.error_code, str(reply.description) ?? '');
    throw new ZaloNetworkError(`HTTP ${response.status} without a Bot API answer`);
  };
  const short = options.interactive ? CHECK_TIMEOUT_MS : CALL_TIMEOUT_MS;
  return {
    async getMe(signal) {
      const result = (await call('getMe', {}, short, signal)) as Record<string, unknown> | null;
      const id = str(result?.id);
      if (!id) throw new ZaloNetworkError('getMe answered without a bot id');
      return { id, accountName: str(result?.account_name), displayName: str(result?.display_name) };
    },
    async getUpdates(timeoutSeconds, signal) {
      let result: unknown;
      try {
        result = await call('getUpdates', { timeout: String(timeoutSeconds) }, timeoutSeconds * 1000 + POLL_SLACK_MS, signal);
      } catch (err) {
        if (err instanceof ZaloApiError && err.code === 408) return null;
        throw err;
      }
      // One update per call, without an offset: Zalo marks it delivered once it answered.
      const update = (Array.isArray(result) ? result[0] : result) as Record<string, unknown> | null | undefined;
      const message = update?.message as Record<string, unknown> | undefined;
      const chat = message?.chat as Record<string, unknown> | undefined;
      const chatId = str(chat?.id);
      if (!message || !chatId) return null;
      const from = message.from as Record<string, unknown> | undefined;
      return {
        chatId,
        chatType: str(chat?.chat_type) ?? '',
        fromId: str(from?.id),
        displayName: str(from?.display_name),
        text: str(message.text) ?? '',
      };
    },
    async sendMessage(chatId, text, signal) {
      const result = (await call('sendMessage', { chat_id: chatId, text }, short, signal)) as Record<string, unknown> | null;
      return str(result?.message_id) ?? '';
    },
  };
}

/** The Zalo error code of `err`, null for a network failure or anything else. */
export function zaloErrorCode(err: unknown): number | null {
  return err instanceof ZaloApiError ? err.code : null;
}

/** Anything shaped like a Bot Creator token (`<bot id>:<secret>`), wherever it appears. */
const TOKEN_PATTERN = /\d{5,25}:[A-Za-z0-9_-]{30,100}/g;

/**
 * A message for logs and `zalo_bots.last_error`: Zalo's code and description, or the network
 * failure, with any bot token removed (`token`, when known, whatever its shape). At most 500
 * characters. Log this text, never the raw error.
 */
export function zaloErrorText(err: unknown, token?: string): string {
  let text = err instanceof Error ? err.message : String(err);
  if (token) text = text.replaceAll(token, '[redacted]');
  return scrubString(text.replace(TOKEN_PATTERN, '[redacted]')).slice(0, 500);
}
