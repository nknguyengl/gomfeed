import { Inject, Injectable } from '@nestjs/common';
import type { Api } from 'grammy';
import type { Logger } from '../../../../platform/logger.ts';
import { LOGGER } from '../../../../platform/nest/tokens.ts';
import { CardOutbox } from '../chat/card-outbox.ts';
import { ReplyOutbox } from '../chat/reply-outbox.ts';
import { BotUnauthorized, type ChatChannel, type Delivery, type SyncControl } from '../chat/chat-transport.ts';
import { renderNotice, renderPlan, type RenderedCard } from './card-render.ts';
import { telegramDescription, telegramErrorCode, telegramErrorText } from './telegram-api.ts';

export { CARDS_PER_HOUR, CARDS_PER_SYNC, type RecipientView } from '../chat/card-outbox.ts';
export { BotUnauthorized, type Delivery, type SyncControl } from '../chat/chat-transport.ts';

/** A running bot of one workspace. */
export interface BotHandle {
  workspaceId: string;
  /** Telegram's id of the bot, as a decimal string. */
  botId: string;
  api: Api;
}

/**
 * grammY types the signal of its calls with the `abort-controller` polyfill, which the global
 * `AbortSignal` does not match structurally; at runtime grammY hands it to `fetch`, which expects
 * the global one.
 */
type ApiSignal = Parameters<Api['sendMessage']>[3];
const apiSignal = (signal: AbortSignal | undefined): ApiSignal => signal as unknown as ApiSignal;

/** Approval cards on Telegram: the shared card outbox, sending HTML messages with inline keyboards. */
@Injectable()
export class CardSync {
  /** Telegram as the shared card and action code sees it. */
  readonly telegram: ChatChannel<BotHandle, RenderedCard>;

  constructor(
    readonly outbox: CardOutbox,
    private readonly notices: ReplyOutbox,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.telegram = {
      channel: 'telegram',
      keyInfo: 'telegram-callback',
      ids: 'int64',
      transport: {
        send: (bot, chatId, card, signal) => this.deliver(bot, chatId, null, card, signal),
        edit: (bot, chatId, messageId, card, signal) => this.deliver(bot, chatId, messageId, card, signal),
      },
      render: renderPlan,
      renderNotice,
      errorText: telegramErrorText,
    };
  }

  /** A tenant transaction of `workspaceId` with the request-style frame set (for module services). */
  inTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    return this.outbox.inTenant(workspaceId, fn);
  }

  /**
   * Sends `card` as a new message (`messageId` null) or puts it in place of an existing one.
   * No keyboard removes the buttons. Throws `BotUnauthorized` when Telegram rejects the token.
   */
  async deliver(bot: BotHandle, chatId: string, messageId: string | null, card: RenderedCard, signal?: AbortSignal): Promise<Delivery> {
    const options = {
      parse_mode: 'HTML' as const,
      link_preview_options: { is_disabled: true },
      ...(card.keyboard ? { reply_markup: { inline_keyboard: card.keyboard } } : {}),
    };
    try {
      if (messageId === null) {
        const sent = await bot.api.sendMessage(chatId, card.text, options, apiSignal(signal));
        return { kind: 'sent', messageId: String(sent.message_id) };
      }
      await bot.api.editMessageText(chatId, Number(messageId), card.text, options, apiSignal(signal));
      return { kind: 'sent', messageId };
    } catch (err) {
      return this.outcomeOf(bot, err, messageId);
    }
  }

  /** Only the buttons of a message (the account list of a card, and back). */
  async deliverKeyboard(bot: BotHandle, chatId: string, messageId: string, card: RenderedCard): Promise<Delivery> {
    try {
      await bot.api.editMessageReplyMarkup(chatId, Number(messageId), card.keyboard ? { reply_markup: { inline_keyboard: card.keyboard } } : {});
      return { kind: 'sent', messageId };
    } catch (err) {
      return this.outcomeOf(bot, err, messageId);
    }
  }

  /** The outcome of a failed send or edit; throws `BotUnauthorized` on 401. */
  outcomeOf(bot: BotHandle, err: unknown, messageId: string | null): Delivery {
    const code = telegramErrorCode(err);
    const description = telegramDescription(err);
    if (code === 401) throw new BotUnauthorized(telegramErrorText(err));
    if (code === 403) return { kind: 'blocked' };
    if (code === 400 && description.includes('message is not modified') && messageId !== null) return { kind: 'sent', messageId };
    if (code === 400 && (description.includes('message to edit not found') || description.includes("message can't be edited"))) return { kind: 'gone' };
    this.logger.warn({ workspaceId: bot.workspaceId, error: telegramErrorText(err) }, 'telegram card send failed');
    return { kind: 'failed', badRequest: code === 400 };
  }

  /** Sends the new cards and refreshes the changed ones of the workspace (see `CardOutbox.sync`). */
  sync(bot: BotHandle, control: SyncControl): Promise<void> {
    return this.outbox.sync(this.telegram, bot, control);
  }

  /** Sends the workspace's due reply notices (see `ReplyOutbox.sync`). */
  replies(bot: BotHandle, control: SyncControl): Promise<void> {
    return this.notices.sync(this.telegram, bot, control);
  }
}
