import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Context } from 'grammy';
import { TenantTx } from '../../../../platform/nest/tenant-transaction.ts';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';
import { normalizeLinkCode } from '../../../identity/index.ts';
import { approvalCards } from '../../schema.ts';
import { ACTION_MESSAGES, ApprovalActions } from '../chat/approval-actions.ts';
import type { CardLead } from '../chat/card-model.ts';
import { renderEditPrompt } from './card-render.ts';
import { CardSync, type BotHandle } from './card-sync.ts';

export { FailureWindow } from '../chat/failure-window.ts';

const CHANNEL = 'telegram';

export const MESSAGES = {
  privateOnly: 'Use this bot in a private chat.',
  help: 'Get a link code in the web app (Profile, Telegram), then send /link <code> here. /unlink removes the link of this chat.',
  startWithoutCode: 'Get a link code in the web app (Profile, Telegram) and open its link, or send /link <code> here.',
  ...ACTION_MESSAGES,
} as const;

/** A bot as the update handlers see it: its API, and a way to ask for a card sync soon. */
export interface RunningBot extends BotHandle {
  requestSync(): void;
}

/**
 * What a bot does with its updates. Only private chats are served: the chat id is the user id,
 * so a link is one person. Every database step is a short tenant transaction; every Telegram call
 * happens outside of one.
 */
@Injectable()
export class TelegramUpdates {
  /** Messages other than a well-formed code or a draft reply: one handled a minute per chat. */
  private readonly chatter = new RateLimiter(1);

  constructor(
    private readonly tenant: TenantTx,
    private readonly cards: CardSync,
    private readonly actions: ApprovalActions,
  ) {}

  /** A text message. */
  async onMessage(bot: RunningBot, ctx: Context): Promise<void> {
    const message = ctx.message;
    if (!message || !ctx.from) return;
    if (message.chat.type !== 'private' || ctx.from.id !== message.chat.id) {
      // Groups would let anyone in them act as the linked member: refused, and the bot says why once.
      if (message.chat.type === 'private' || this.actions.auditSlot(this.cards.telegram, bot.workspaceId, `group:${message.chat.id}`)) {
        await this.reply(bot, ctx, MESSAGES.privateOnly);
      }
      return;
    }
    const chatId = String(message.chat.id);
    const text = message.text?.trim() ?? '';
    const replyTo = message.reply_to_message?.message_id;
    // A reply to one of the bot's messages may answer an edit prompt (the prompt is looked up).
    const draftReply = replyTo !== undefined && message.reply_to_message?.from?.id === Number(bot.botId) && !text.startsWith('/');
    const command = draftReply ? null : /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
    const name = command?.[1]?.toLowerCase();
    const argument = command?.[2]?.trim() ?? '';
    const linking = name === 'start' || name === 'link';
    if (replyTo !== undefined && draftReply) {
      await this.unblock(bot, chatId);
      await this.onDraftReply(bot, ctx, chatId, String(replyTo), message.text ?? '');
      return;
    }
    if (linking && normalizeLinkCode(argument) !== null) {
      // A well-formed code has limits of its own (wrong attempts per chat and per bot).
      await this.unblock(bot, chatId);
      await this.link(bot, ctx, chatId, argument);
      return;
    }
    // Everything else (chatter, `/start` or `/link` without a usable code, `/unlink`) is handled at
    // most once a minute per chat; the rest of a flood costs nothing.
    if (!this.chatter.take(`${bot.workspaceId}:${chatId}`)) return;
    await this.unblock(bot, chatId);
    if (linking) {
      if (argument === '') await this.reply(bot, ctx, name === 'start' ? MESSAGES.startWithoutCode : MESSAGES.help);
      else await this.link(bot, ctx, chatId, argument);
    } else if (name === 'unlink') await this.unlink(bot, ctx, chatId);
    else await this.reply(bot, ctx, MESSAGES.help);
  }

  /** A message from a chat that had blocked the bot: the user started it again. */
  private async unblock(bot: RunningBot, chatId: string): Promise<void> {
    if (await this.actions.unblock(this.cards.telegram, bot.workspaceId, chatId)) bot.requestSync();
  }

  private async link(bot: RunningBot, ctx: Context, chatId: string, raw: string): Promise<void> {
    const result = await this.actions.link(this.cards.telegram, bot.workspaceId, chatId, raw, displayOf(ctx));
    await this.reply(bot, ctx, result.text);
    if (result.linked) bot.requestSync();
  }

  private async unlink(bot: RunningBot, ctx: Context, chatId: string): Promise<void> {
    const result = await this.actions.unlink(this.cards.telegram, bot.workspaceId, chatId);
    await this.reply(bot, ctx, result.text);
    // The chat's cards lose their buttons.
    if (result.removed) bot.requestSync();
  }

  /** A reply to an edit prompt: the new draft of the prompt's lead. */
  private async onDraftReply(bot: RunningBot, ctx: Context, chatId: string, promptId: string, text: string): Promise<void> {
    const result = await this.actions.editDraft(this.cards.telegram, bot.workspaceId, chatId, text, async () => {
      const [prompt] = await this.tenant.tx
        .select({ id: approvalCards.id, leadId: approvalCards.leadId, memberId: approvalCards.memberId, version: approvalCards.renderedVersion })
        .from(approvalCards)
        .where(and(eq(approvalCards.channel, CHANNEL), eq(approvalCards.chatId, chatId), eq(approvalCards.kind, 'edit_prompt'), eq(approvalCards.messageId, promptId)));
      if (!prompt) return null;
      return {
        leadId: prompt.leadId,
        version: prompt.version,
        memberId: prompt.memberId,
        done: async () => {
          await this.tenant.tx.delete(approvalCards).where(eq(approvalCards.id, prompt.id));
        },
      };
    });
    await this.reply(bot, ctx, result.text);
    if (result.updated) bot.requestSync();
  }

  /** A button press on a card. */
  async onCallback(bot: RunningBot, ctx: Context): Promise<void> {
    const query = ctx.callbackQuery;
    if (!query) return;
    const chat = query.message?.chat;
    if ((chat && chat.type !== 'private') || (chat && chat.id !== query.from.id)) {
      await this.answer(bot, ctx, MESSAGES.privateOnly, true);
      return;
    }
    const chatId = String(chat?.id ?? query.from.id);
    const messageId = query.message ? String(query.message.message_id) : null;
    const result = await this.actions.press(this.cards.telegram, bot, chatId, query.data);
    await this.answer(bot, ctx, result.text, result.alert);
    if (result.card && messageId) await this.cards.deliverKeyboard(bot, chatId, messageId, result.card);
    if (result.edit) await this.sendPrompt(bot, chatId, result.edit.lead, result.edit.memberId);
    if (result.sync) bot.requestSync();
  }

  /** Sends the edit prompt (outside any transaction), then remembers it so the reply finds its lead. */
  private async sendPrompt(bot: RunningBot, chatId: string, lead: CardLead, memberId: string): Promise<void> {
    let messageId: number;
    try {
      const sent = await bot.api.sendMessage(chatId, renderEditPrompt(lead), {
        parse_mode: 'HTML',
        reply_markup: { force_reply: true, input_field_placeholder: 'New draft' },
      });
      messageId = sent.message_id;
    } catch (err) {
      this.cards.outcomeOf(bot, err, null);
      return;
    }
    await this.cards.inTenant(bot.workspaceId, async () => {
      await this.tenant.tx.insert(approvalCards).values({
        workspaceId: bot.workspaceId,
        leadId: lead.id,
        channel: CHANNEL,
        chatId,
        memberId,
        kind: 'edit_prompt',
        messageId: String(messageId),
        renderedVersion: lead.version,
      });
    });
  }

  /** A reply in the chat; a failure is logged (the update is done either way). */
  private async reply(bot: RunningBot, ctx: Context, text: string): Promise<void> {
    try {
      await ctx.reply(text, { link_preview_options: { is_disabled: true } });
    } catch (err) {
      this.cards.outcomeOf(bot, err, null);
    }
  }

  private async answer(bot: RunningBot, ctx: Context, text: string, alert: boolean): Promise<void> {
    try {
      await ctx.answerCallbackQuery(text ? { text, show_alert: alert } : undefined);
    } catch (err) {
      this.cards.outcomeOf(bot, err, null);
    }
  }
}

/** How the link shows the chat in the web app: the Telegram username, else the first name. */
function displayOf(ctx: Context): string | null {
  const from = ctx.from;
  if (!from) return null;
  const display = from.username ? `@${from.username}` : [from.first_name, from.last_name].filter(Boolean).join(' ');
  return display ? display.slice(0, 64) : null;
}
