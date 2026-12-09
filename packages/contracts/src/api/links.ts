import { z } from 'zod';
import { Timestamp } from './common.ts';

/**
 * Chat apps a member can link to their membership: Telegram and Discord approve leads from the
 * chat, Zalo only notifies (platform, score and a web link) and the lead is approved on the web.
 */
export const MEMBER_LINK_CHANNELS = ['telegram', 'discord', 'zalo'] as const;
export const MemberLinkChannel = z.enum(MEMBER_LINK_CHANNELS);
export type MemberLinkChannel = z.infer<typeof MemberLinkChannel>;

export const MemberLink = z.strictObject({
  channel: MemberLinkChannel,
  /** `@username` or the chat's name; display only. */
  display: z.string().nullable(),
  linkedAt: Timestamp,
  /** The member blocked the bot; no card is sent until they `/start` it again. */
  blocked: z.boolean(),
});
export type MemberLink = z.infer<typeof MemberLink>;

/** `GET /api/w/:ws/me/links` (`workspace:read`): the calling member's own links. */
export const MemberLinkList = z.strictObject({
  items: z.array(MemberLink),
  telegram: z.strictObject({
    /** The workspace has a Telegram bot configured. */
    available: z.boolean(),
    botUsername: z.string().nullable(),
  }),
  discord: z.strictObject({
    /** The workspace has a Discord bot that can link members now. */
    available: z.boolean(),
    botUsername: z.string().nullable(),
    /** The Discord server to run `/link CODE` in; null until the bot has joined it. */
    guildName: z.string().nullable(),
  }),
  /** Absent from hubs older than the Zalo channel: no bot then. */
  zalo: z
    .strictObject({
      /** The workspace has a Zalo bot that can link members now. */
      available: z.boolean(),
      /** The bot's display name in Zalo, to find it in the app. */
      botName: z.string().nullable(),
    })
    .default({ available: false, botName: null }),
});
export type MemberLinkList = z.infer<typeof MemberLinkList>;

/**
 * `POST /api/w/:ws/me/links/codes` (`draft:approve`) → 201 `LinkCode`. A new code replaces the
 * member's previous unused one. `BAD_INPUT` when the workspace has no bot; `CONFLICT` when its
 * bot cannot link anyone now (the chat app rejected its token, or the Discord bot is not in its
 * server); `RATE_LIMITED` past ten codes a minute.
 */
export const CreateLinkCode = z.strictObject({ channel: MemberLinkChannel });
export type CreateLinkCode = z.infer<typeof CreateLinkCode>;

/**
 * One-time code, valid ten minutes; sent to the bot as `/start CODE` or `/link CODE` (Telegram),
 * `/link code:CODE` in the Discord server, or `/link CODE` in a private chat with the Zalo bot.
 */
export const LinkCode = z.strictObject({
  channel: MemberLinkChannel,
  code: z.string(),
  expiresAt: Timestamp,
  /** `https://t.me/<bot>?start=<code>`; null when the channel has no deep link (Discord, Zalo). */
  deepLink: z.string().nullable(),
});
export type LinkCode = z.infer<typeof LinkCode>;

/** `DELETE /api/w/:ws/me/links/:channel` (`workspace:read`) → 204; removing a missing link is a no-op. */
