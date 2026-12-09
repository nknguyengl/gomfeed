import { Inject, Injectable } from '@nestjs/common';
import { Routes, type APIDMChannel, type APIMessage } from 'discord-api-types/v10';
import type { Logger } from '../../../../platform/logger.ts';
import { LOGGER } from '../../../../platform/nest/tokens.ts';
import { CardOutbox } from '../chat/card-outbox.ts';
import { ReplyOutbox } from '../chat/reply-outbox.ts';
import type { ChatBot, ChatChannel, Delivery, SyncControl } from '../chat/chat-transport.ts';
import { renderNotice, renderPlan, type DiscordMessage } from './card-render.ts';
import { deliveryOf, discordErrorText, discordStatus, type DiscordRest } from './discord-api.ts';

/** A running Discord bot of one workspace; `botId` is the bot's user id (it is in every button's MAC). */
export interface DiscordBotHandle extends ChatBot {
  applicationId: string;
  guildId: string;
  rest: DiscordRest;
  /** Answers to interactions only (see `DiscordRestUse`). */
  answers: DiscordRest;
  /** DM channel of each user the bot wrote to (opening one is idempotent; a lost entry costs one call). */
  dmChannels: Map<string, string>;
  /** Ask for a card sync soon. */
  requestSync(): void;
}

/** Approval cards on Discord: the shared card outbox, sending embeds with buttons by DM. */
@Injectable()
export class DiscordCards {
  /** Discord as the shared card and action code sees it. */
  readonly discord: ChatChannel<DiscordBotHandle, DiscordMessage>;

  constructor(
    readonly outbox: CardOutbox,
    private readonly notices: ReplyOutbox,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.discord = {
      channel: 'discord',
      keyInfo: 'discord-callback',
      ids: 'uint64',
      transport: {
        send: (bot, userId, message, signal) => this.send(bot, userId, message, signal),
        edit: (bot, userId, messageId, message, signal) => this.edit(bot, userId, messageId, message, signal),
      },
      render: renderPlan,
      renderNotice,
      errorText: (err) => discordErrorText(err),
    };
  }

  /** The DM channel with `userId`; a user who takes no DM from the bot is `blocked`. */
  private async dmChannel(bot: DiscordBotHandle, userId: string, signal?: AbortSignal): Promise<string | Exclude<Delivery, { kind: 'sent' }>> {
    const known = bot.dmChannels.get(userId);
    if (known) return known;
    try {
      const channel = (await bot.rest.post(Routes.userChannels(), { body: { recipient_id: userId }, signal })) as APIDMChannel;
      bot.dmChannels.set(userId, channel.id);
      return channel.id;
    } catch (err) {
      if (discordStatus(err) === 403) return { kind: 'blocked' };
      return this.failure(bot, err);
    }
  }

  private async send(bot: DiscordBotHandle, userId: string, message: DiscordMessage, signal?: AbortSignal): Promise<Delivery> {
    const channelId = await this.dmChannel(bot, userId, signal);
    if (typeof channelId !== 'string') return channelId;
    try {
      const sent = (await bot.rest.post(Routes.channelMessages(channelId), { body: message, signal })) as APIMessage;
      return { kind: 'sent', messageId: sent.id };
    } catch (err) {
      return this.failure(bot, err, userId);
    }
  }

  private async edit(bot: DiscordBotHandle, userId: string, messageId: string, message: DiscordMessage, signal?: AbortSignal): Promise<Delivery> {
    const channelId = await this.dmChannel(bot, userId, signal);
    if (typeof channelId !== 'string') return channelId;
    try {
      await bot.rest.patch(Routes.channelMessage(channelId, messageId), { body: message, signal });
      return { kind: 'sent', messageId };
    } catch (err) {
      return this.failure(bot, err, userId);
    }
  }

  /** A failed call as a `Delivery`; throws `BotUnauthorized` on 401. A gone DM channel is forgotten. */
  private failure(bot: DiscordBotHandle, err: unknown, userId?: string): Exclude<Delivery, { kind: 'sent' }> {
    const delivery = deliveryOf(err);
    if (delivery.kind === 'gone' && userId !== undefined) bot.dmChannels.delete(userId);
    if (delivery.kind === 'failed') this.logger.warn({ workspaceId: bot.workspaceId, error: discordErrorText(err) }, 'discord card send failed');
    return delivery;
  }

  /** Sends the new cards and refreshes the changed ones of the workspace (see `CardOutbox.sync`). */
  sync(bot: DiscordBotHandle, control: SyncControl): Promise<void> {
    return this.outbox.sync(this.discord, bot, control);
  }

  /** Sends the workspace's due reply notices (see `ReplyOutbox.sync`). */
  replies(bot: DiscordBotHandle, control: SyncControl): Promise<void> {
    return this.notices.sync(this.discord, bot, control);
  }
}
