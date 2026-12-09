import { Injectable } from '@nestjs/common';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';
import { normalizeLinkCode } from '../../../identity/index.ts';
import { ACTION_MESSAGES, ApprovalActions } from '../chat/approval-actions.ts';
import { BotUnauthorized } from '../chat/chat-transport.ts';
import { ZALO_REPLIES } from './notice-render.ts';
import type { ZaloMessage } from './zalo-api.ts';
import { ZaloCards, ZaloQuota, type ZaloBotHandle } from './zalo-channel.ts';

/** A bot as the message handler sees it: its client, and a way to ask for a sync soon. */
export interface RunningZaloBot extends ZaloBotHandle {
  requestSync(): void;
}

/**
 * What a Zalo bot does with the messages it gets: `/link <code>` and `/unlink` in a private chat
 * (the chat is one person), a short help for anything else. Nothing in the chat acts on a lead.
 * Database steps are short tenant transactions; Zalo calls happen outside of one.
 */
@Injectable()
export class ZaloUpdates {
  /** Messages other than a well-formed code: one handled a minute per chat. */
  private readonly chatter = new RateLimiter(1);

  constructor(
    private readonly cards: ZaloCards,
    private readonly actions: ApprovalActions,
  ) {}

  /** A message to the bot. Throws `BotUnauthorized` when Zalo rejects the token on the reply. */
  async onMessage(bot: RunningZaloBot, message: ZaloMessage): Promise<void> {
    const replies = ZALO_REPLIES[bot.language];
    const chatId = message.chatId;
    if (message.chatType !== 'PRIVATE') {
      // A group would let anyone in it act as the linked member: refused, and said once in a while.
      if (this.actions.auditSlot(this.cards.zalo, bot.workspaceId, `group:${chatId}`)) await this.reply(bot, chatId, replies.privateOnly);
      return;
    }
    const command = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(message.text.trim());
    const name = command?.[1]?.toLowerCase();
    const argument = command?.[2]?.trim() ?? '';
    const linking = name === 'link' || name === 'start';
    if (linking && normalizeLinkCode(argument) !== null) {
      // A well-formed code has limits of its own (wrong attempts per chat and per bot).
      await this.unblock(bot, chatId);
      await this.link(bot, chatId, argument, message.displayName);
      return;
    }
    // Everything else is handled at most once a minute per chat; the rest of a flood costs nothing.
    if (!this.chatter.take(`${bot.workspaceId}:${chatId}`)) return;
    await this.unblock(bot, chatId);
    if (linking && argument !== '') await this.link(bot, chatId, argument, message.displayName);
    else if (name === 'unlink') await this.unlink(bot, chatId);
    else await this.reply(bot, chatId, replies.help);
  }

  /** A message from a chat Zalo had refused: it can get messages again. */
  private async unblock(bot: RunningZaloBot, chatId: string): Promise<void> {
    if (await this.actions.unblock(this.cards.zalo, bot.workspaceId, chatId)) bot.requestSync();
  }

  private async link(bot: RunningZaloBot, chatId: string, raw: string, displayName: string | null): Promise<void> {
    const replies = ZALO_REPLIES[bot.language];
    const display = displayName?.trim().slice(0, 64) || null;
    const result = await this.actions.link(this.cards.zalo, bot.workspaceId, chatId, raw, display);
    const text =
      result.linked && result.workspace !== undefined && result.member !== undefined
        ? replies.linked(result.workspace, result.member)
        : result.text === ACTION_MESSAGES.tooManyAttempts
          ? replies.tooManyAttempts
          : replies.invalidCode;
    await this.reply(bot, chatId, text);
    if (result.linked) bot.requestSync();
  }

  private async unlink(bot: RunningZaloBot, chatId: string): Promise<void> {
    const replies = ZALO_REPLIES[bot.language];
    const result = await this.actions.unlink(this.cards.zalo, bot.workspaceId, chatId);
    await this.reply(bot, chatId, result.removed ? replies.unlinked : replies.notLinked);
    // The chat's unsent notices go (a revoked card has nothing to take back on Zalo).
    if (result.removed) bot.requestSync();
  }

  /** A reply in the chat; a failure is logged (the message is handled either way), a rejected token stops the bot. */
  private async reply(bot: RunningZaloBot, chatId: string, text: string): Promise<void> {
    try {
      await bot.client.sendMessage(chatId, text);
    } catch (err) {
      try {
        this.cards.outcomeOf(bot, err);
      } catch (thrown) {
        if (thrown instanceof BotUnauthorized) throw thrown;
        // Over quota: the reply is lost, notices wait for the quota (the sync finds out by itself).
        if (!(thrown instanceof ZaloQuota)) throw thrown;
      }
    }
  }
}
