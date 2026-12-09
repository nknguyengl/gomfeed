import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from '../../../../platform/logger.ts';
import { LOGGER } from '../../../../platform/nest/tokens.ts';
import { CardOutbox } from '../chat/card-outbox.ts';
import { BotUnauthorized, type ChatChannel, type Delivery, type SyncControl } from '../chat/chat-transport.ts';
import { ReplyOutbox } from '../chat/reply-outbox.ts';
import { leadNotice, noticeText, replyNotice, type ZaloLanguage, type ZaloNotice } from './notice-render.ts';
import { zaloErrorCode, zaloErrorText, type ZaloClient } from './zalo-api.ts';

/** A running Zalo bot of one workspace. */
export interface ZaloBotHandle {
  workspaceId: string;
  /** Zalo's id of the bot (the number before the token's `:`). */
  botId: string;
  client: ZaloClient;
  /** The workspace's language, read before each sync. */
  language: ZaloLanguage;
}

/** Zalo refused a message over the bot's quota (429): the bot sends nothing until the next hour. */
export class ZaloQuota extends Error {
  constructor(readonly detail: string) {
    super('Zalo refused the message over the bot quota');
  }
}

/**
 * Lead and reply notices on Zalo, through the shared card and reply outboxes. A card is one
 * message, sent once: later versions of the lead are recorded without a message (Zalo only
 * notifies; the lead is decided on the web), and a card whose link went away has nothing to
 * take back.
 */
@Injectable()
export class ZaloCards {
  readonly zalo: ChatChannel<ZaloBotHandle, ZaloNotice>;

  constructor(
    readonly outbox: CardOutbox,
    private readonly notices: ReplyOutbox,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.zalo = {
      channel: 'zalo',
      keyInfo: 'zalo-callback',
      // Zalo shows no buttons, so nothing is ever signed with these.
      ids: 'uint64',
      transport: {
        send: (bot, chatId, notice, signal) => this.send(bot, chatId, notice, signal),
        edit: async (_bot, _chatId, messageId) => ({ kind: 'sent', messageId }),
      },
      render: (plan) => leadNotice(plan),
      renderNotice: replyNotice,
      errorText: (err) => zaloErrorText(err),
    };
  }

  /** A tenant transaction of `workspaceId` with the request-style frame set (for module services). */
  inTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    return this.outbox.inTenant(workspaceId, fn);
  }

  /** Sends the notice as plain text. Throws `BotUnauthorized` on 401 and `ZaloQuota` on 429. */
  async send(bot: ZaloBotHandle, chatId: string, notice: ZaloNotice, signal?: AbortSignal): Promise<Delivery> {
    if (notice.kind === 'none') return { kind: 'gone' };
    try {
      const messageId = await bot.client.sendMessage(chatId, noticeText(notice, bot.language), signal);
      return { kind: 'sent', messageId };
    } catch (err) {
      return this.outcomeOf(bot, err);
    }
  }

  /** The outcome of a failed send; throws `BotUnauthorized` on 401 and `ZaloQuota` on 429. */
  outcomeOf(bot: ZaloBotHandle, err: unknown): Delivery {
    const code = zaloErrorCode(err);
    if (code === 401) throw new BotUnauthorized(zaloErrorText(err), 'Zalo');
    if (code === 429) throw new ZaloQuota(zaloErrorText(err));
    // An unknown chat (410), or one that cannot get messages from the bot (422).
    if (code === 410 || code === 422) return { kind: 'blocked' };
    this.logger.warn({ workspaceId: bot.workspaceId, error: zaloErrorText(err) }, 'zalo notice send failed');
    return { kind: 'failed', badRequest: code !== null && code >= 400 && code < 500 };
  }

  /** Sends the notices of new leads (see `CardOutbox.sync`). */
  sync(bot: ZaloBotHandle, control: SyncControl): Promise<void> {
    return this.outbox.sync(this.zalo, bot, control);
  }

  /** Sends the workspace's due reply notices (see `ReplyOutbox.sync`). */
  replies(bot: ZaloBotHandle, control: SyncControl): Promise<void> {
    return this.notices.sync(this.zalo, bot, control);
  }
}
