import { z } from 'zod';
import { ErrorCode } from '../errors.ts';
import { Timestamp } from './common.ts';

export const TELEGRAM_BOT_STATUSES = ['ok', 'unauthorized', 'conflict'] as const;
export const TelegramBotStatus = z.enum(TELEGRAM_BOT_STATUSES);
export type TelegramBotStatus = z.infer<typeof TelegramBotStatus>;

/**
 * `GET`/`PUT /api/w/:ws/integrations/telegram` (`secret:manage`): the workspace's Telegram bot.
 * Never carries the token; `tokenLast4` is read from the stored secret without decrypting it.
 */
export const TelegramIntegration = z.strictObject({
  configured: z.boolean(),
  /** Telegram's bot id; a string because it is a 64-bit integer. */
  botId: z.string().regex(/^\d+$/).nullable(),
  botUsername: z.string().nullable(),
  tokenLast4: z.string().nullable(),
  status: TelegramBotStatus.nullable(),
  /** Last error from Telegram as Telegram worded it (tokens removed), shown only under the details; null while the bot runs fine. */
  lastError: z.string().nullable(),
  /** What the last error means, for the sentence shown to the member; null while the bot runs fine and on errors recorded before codes. */
  lastErrorCode: ErrorCode.nullable(),
  updatedAt: Timestamp.nullable(),
});
export type TelegramIntegration = z.infer<typeof TelegramIntegration>;

/** Shape of a token issued by BotFather: `<bot id>:<secret>`. */
export const TelegramBotToken = z
  .string()
  .trim()
  .regex(/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/, 'a bot token from BotFather, like 123456789:AA...');

/**
 * `PUT /api/w/:ws/integrations/telegram` (`secret:manage`) → `TelegramIntegration`. The hub checks
 * the token with Telegram first: a token Telegram rejects is `BAD_INPUT`, Telegram unreachable is
 * `UPSTREAM_BROKEN` (502), a bot already connected to another workspace is `CONFLICT`. Replacing
 * the bot with a different one removes every member's Telegram link of the workspace.
 *
 * `DELETE /api/w/:ws/integrations/telegram` (`secret:manage`) → 204: removes the token, the bot,
 * and every Telegram link, link code and card of the workspace.
 */
export const PutTelegramIntegration = z.strictObject({ token: TelegramBotToken });
export type PutTelegramIntegration = z.infer<typeof PutTelegramIntegration>;

export const DISCORD_BOT_STATUSES = ['ok', 'unauthorized', 'no_guild'] as const;
export const DiscordBotStatus = z.enum(DISCORD_BOT_STATUSES);
export type DiscordBotStatus = z.infer<typeof DiscordBotStatus>;

/** A Discord id (snowflake): an unsigned 64-bit integer, so it travels as a string. */
export const DiscordSnowflake = z.string().regex(/^\d{17,20}$/, 'Not a Discord id');

/** Shape of a bot token from the Discord developer portal: three dot-separated base64url parts. */
export const DiscordBotToken = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/,
    'This does not look like a Discord bot token',
  );

/**
 * `GET`/`PUT /api/w/:ws/integrations/discord` (`secret:manage`): the workspace's Discord bot and
 * the server (guild) it approves leads in. Never carries the token. `status` is `no_guild` while
 * the bot is not in the server (not invited yet, or kicked); `inviteUrl` adds it.
 */
export const DiscordIntegration = z.strictObject({
  configured: z.boolean(),
  status: DiscordBotStatus.nullable(),
  botUsername: z.string().nullable(),
  applicationId: DiscordSnowflake.nullable(),
  guildId: DiscordSnowflake.nullable(),
  guildName: z.string().nullable(),
  tokenLast4: z.string().nullable(),
  /** Last error from Discord as Discord worded it (tokens removed), shown only under the details; null while the bot runs fine. */
  lastError: z.string().nullable(),
  /** What the last error means, for the sentence shown to the member; null while the bot runs fine and on errors recorded before codes. */
  lastErrorCode: ErrorCode.nullable(),
  updatedAt: Timestamp.nullable(),
  /** OAuth2 link to add the bot to the guild (scope bot + applications.commands, permissions 0). */
  inviteUrl: z.string().url().nullable(),
});
export type DiscordIntegration = z.infer<typeof DiscordIntegration>;

/**
 * `PUT /api/w/:ws/integrations/discord` (`secret:manage`) → `DiscordIntegration`. The hub checks
 * the token with Discord first: a token Discord rejects is `BAD_INPUT`, Discord unreachable is
 * `UPSTREAM_BROKEN` (502), a bot already connected to another workspace is `CONFLICT`. A guild the
 * bot is not in yet is saved with status `no_guild`. Replacing the bot with a different
 * application removes every member's Discord link and card of the workspace; changing only the
 * guild keeps the links.
 *
 * `DELETE /api/w/:ws/integrations/discord` (`secret:manage`) → 204: removes the token, the bot,
 * and every Discord link, link code and card of the workspace.
 */
export const PutDiscordIntegration = z.strictObject({ token: DiscordBotToken, guildId: DiscordSnowflake });
export type PutDiscordIntegration = z.infer<typeof PutDiscordIntegration>;

export const ZALO_BOT_STATUSES = ['ok', 'unauthorized', 'quota'] as const;
export const ZaloBotStatus = z.enum(ZALO_BOT_STATUSES);
export type ZaloBotStatus = z.infer<typeof ZaloBotStatus>;

/** A Zalo bot id: the decimal number before the `:` of its token. */
export const ZaloBotId = z.string().regex(/^\d{5,25}$/, 'Not a Zalo bot id');

/**
 * `GET`/`PUT /api/w/:ws/integrations/zalo` (`secret:manage`): the workspace's Zalo bot. Zalo only
 * notifies linked members (platform, score and a web link); leads are approved on the web. Never
 * carries the token. `status` is `quota` while Zalo refuses messages over the bot's plan limit
 * (the hub tries again hourly), `unauthorized` once Zalo rejected the token.
 */
export const ZaloIntegration = z.strictObject({
  configured: z.boolean(),
  botId: ZaloBotId.nullable(),
  /** The bot's display name in Zalo. */
  botName: z.string().nullable(),
  tokenLast4: z.string().nullable(),
  status: ZaloBotStatus.nullable(),
  /** Last error from Zalo as Zalo worded it (tokens removed), shown only under the details; null while the bot runs fine. */
  lastError: z.string().nullable(),
  /** What the last error means, for the sentence shown to the member; null while the bot runs fine and on errors recorded before codes. */
  lastErrorCode: ErrorCode.nullable(),
  updatedAt: Timestamp.nullable(),
});
export type ZaloIntegration = z.infer<typeof ZaloIntegration>;

/** Shape of a token from Zalo Bot Creator: `<bot id>:<secret>`. */
export const ZaloBotToken = z
  .string()
  .trim()
  .regex(/^\d{5,25}:[A-Za-z0-9_-]{30,100}$/, 'a bot token from Zalo Bot Creator, like 1234567890:AbC...');

/**
 * `PUT /api/w/:ws/integrations/zalo` (`secret:manage`) → `ZaloIntegration`. The hub checks the
 * token with Zalo first: a token Zalo rejects is `BAD_INPUT`, Zalo unreachable is
 * `UPSTREAM_BROKEN` (502), a bot already connected to another workspace is `CONFLICT`. Replacing
 * the bot with a different one removes every member's Zalo link of the workspace.
 *
 * `DELETE /api/w/:ws/integrations/zalo` (`secret:manage`) → 204: removes the token, the bot, and
 * every Zalo link, link code and notice of the workspace.
 */
export const PutZaloIntegration = z.strictObject({ token: ZaloBotToken });
export type PutZaloIntegration = z.infer<typeof PutZaloIntegration>;
