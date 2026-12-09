import { DiscordAPIError, HTTPError, RateLimitError, REST, type RequestData, type RouteLike } from '@discordjs/rest';
import { Routes, type APIGatewayBotInfo } from 'discord-api-types/v10';
import { scrubString } from '../../../../platform/logger.ts';
import { BotUnauthorized, type Delivery } from '../chat/chat-transport.ts';

/** Discord's own REST root: with it, only a gateway on `*.discord.gg` is accepted. */
export const DEFAULT_DISCORD_API_ROOT = 'https://discord.com/api';
/** A gateway URL Discord would hand out, used in place of one that is not (see `safeGateway`). */
const FALLBACK_GATEWAY = 'wss://gateway.discord.gg';

/** Seconds a person waits on a call (the token check); bots wait longer and retry. */
const CHECK_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 15_000;
/** Answers to an interaction: Discord's clock for the first one is 3 s, so no call may wait past it. */
const INTERACTION_TIMEOUT_MS = 2_500;
/** A bot waits out a rate limit up to this long; a longer one fails the call, to be tried again later. */
export const MAX_RATE_LIMIT_WAIT_MS = 10_000;

/** JSON error codes of Discord this module acts on. */
export const DiscordCode = {
  UnknownChannel: 10003,
  UnknownGuild: 10004,
  UnknownMessage: 10008,
  UnknownInteraction: 10062,
  MissingAccess: 50001,
  CannotMessageUser: 50007,
} as const;

/**
 * What a REST client is for:
 * - `bot` (default): a running bot's own calls. 5xx and timeouts are retried once, a rate limit is
 *   waited out up to `MAX_RATE_LIMIT_WAIT_MS` and fails the call past it.
 * - `check`: a person waits on the call (the settings page): no retry, a 10 s timeout, and a rate
 *   limit fails at once.
 * - `interaction`: answers to interactions (callback, `@original`, follow-ups): no retry, a 2.5 s
 *   timeout, and a rate limit fails at once, so the bot's other calls never hold them up.
 */
export type DiscordRestUse = 'bot' | 'check' | 'interaction';

export interface DiscordRestOptions {
  /** `HUB_DISCORD_API_ROOT`: Discord, or a fake in tests. */
  apiRoot: string;
  use?: DiscordRestUse;
}

const REST_SETTINGS: Record<DiscordRestUse, { timeout: number; retries: number; maxWaitMs: number }> = {
  bot: { timeout: CALL_TIMEOUT_MS, retries: 1, maxWaitMs: MAX_RATE_LIMIT_WAIT_MS },
  check: { timeout: CHECK_TIMEOUT_MS, retries: 0, maxWaitMs: 0 },
  interaction: { timeout: INTERACTION_TIMEOUT_MS, retries: 0, maxWaitMs: 0 },
};

/**
 * The REST client of a bot. A request for the gateway goes through `safeGateway`, so the
 * gateway library never connects anywhere the API root would not vouch for.
 */
export class DiscordRest extends REST {
  constructor(
    token: string,
    private readonly apiRoot: string,
    use: DiscordRestUse,
  ) {
    const { timeout, retries, maxWaitMs } = REST_SETTINGS[use];
    super({
      api: apiRoot,
      version: '10',
      timeout,
      retries,
      // `retryAfter` is what Discord asked for, `timeToReset` what the bucket still has to wait.
      rejectOnRateLimit: (limit) => Math.max(limit.retryAfter, limit.timeToReset) > maxWaitMs,
      // Sweepers are timers: a bot that stops must not leave them behind (see `close`).
      hashSweepInterval: use === 'bot' ? 14_400_000 : 0,
      handlerSweepInterval: use === 'bot' ? 3_600_000 : 0,
    });
    this.setToken(token);
  }

  override async get(fullRoute: RouteLike, options?: RequestData): Promise<unknown> {
    const result = await super.get(fullRoute, options);
    if (fullRoute === Routes.gatewayBot()) return safeGateway(result as APIGatewayBotInfo, this.apiRoot);
    return result;
  }

  /** Stops the sweep timers. */
  close(): void {
    this.clearHashSweeper();
    this.clearHandlerSweeper();
  }
}

export function discordRest(token: string, options: DiscordRestOptions): DiscordRest {
  return new DiscordRest(token, options.apiRoot, options.use ?? 'bot');
}

/** Whether `url` is a gateway Discord itself would hand out (`wss://*.discord.gg`). */
export function isDiscordGateway(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'wss:' && (parsed.hostname === 'discord.gg' || parsed.hostname.endsWith('.discord.gg'));
  } catch {
    return false;
  }
}

/**
 * With Discord's own API root, a gateway outside `*.discord.gg` is replaced by Discord's default
 * one; with another root (a proxy, a fake in tests) the root is trusted with the gateway too.
 */
export function safeGateway(info: APIGatewayBotInfo, apiRoot: string): APIGatewayBotInfo {
  if (apiRoot !== DEFAULT_DISCORD_API_ROOT || isDiscordGateway(info.url)) return info;
  return { ...info, url: FALLBACK_GATEWAY };
}

/** HTTP status of a failed call (null: never answered, a network failure or a timeout). */
export function discordStatus(err: unknown): number | null {
  if (err instanceof DiscordAPIError || err instanceof HTTPError) return err.status;
  if (err instanceof RateLimitError) return 429;
  return null;
}

/** Discord's JSON error code of a failed call (50007, 10008…), null when it has none. */
export function discordCode(err: unknown): number | null {
  return err instanceof DiscordAPIError && typeof err.code === 'number' ? err.code : null;
}

/** Anything shaped like a bot token, wherever it appears. */
const TOKEN_PATTERN = /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}/g;
/** Interaction tokens ride in webhook and callback paths. */
const INTERACTION_PATH = /\/(webhooks\/\d+|interactions\/\d+)\/[A-Za-z0-9._-]+/g;

/**
 * A message for logs and `discord_bots.last_error`: Discord's status, code and message, or the
 * network failure, with any bot or interaction token removed (`token`, when known, whatever its
 * shape). At most 500 characters. Log this text, never the raw error.
 */
export function discordErrorText(err: unknown, token?: string): string {
  let text: string;
  if (err instanceof DiscordAPIError) text = `${err.status} ${err.code}: ${err.message}`;
  else if (err instanceof HTTPError) text = `${err.status}: ${err.message}`;
  else if (err instanceof RateLimitError) text = `rate limited for ${Math.ceil(err.retryAfter / 1000)} s`;
  else if (err instanceof Error) text = err.name === 'AbortError' || err.name === 'TimeoutError' ? 'network: timed out' : `network: ${err.message}`;
  else text = String(err);
  if (token) text = text.replaceAll(token, '[redacted]');
  return scrubString(text.replace(TOKEN_PATTERN, '[redacted]').replace(INTERACTION_PATH, '/$1/[redacted]')).slice(0, 500);
}

/**
 * The outcome of a failed send or edit. 401 throws `BotUnauthorized` (the bot stops); a user who
 * takes no DM (50007, or no access to the DM at all) is `blocked`; a message or DM channel that
 * is gone is `gone`; rate limits, 5xx and network failures are tried again later; any other 4xx
 * is a bad request.
 */
export function deliveryOf(err: unknown): Exclude<Delivery, { kind: 'sent' }> {
  const status = discordStatus(err);
  const code = discordCode(err);
  if (status === 401) throw new BotUnauthorized(discordErrorText(err), 'Discord');
  if (code === DiscordCode.CannotMessageUser || code === DiscordCode.MissingAccess) return { kind: 'blocked' };
  if (code === DiscordCode.UnknownMessage || code === DiscordCode.UnknownChannel) return { kind: 'gone' };
  if (status === null || status === 429 || status >= 500) return { kind: 'failed', badRequest: false };
  return { kind: 'failed', badRequest: true };
}
