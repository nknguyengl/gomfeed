import type { MemberLinkChannel } from '@gomfeed/contracts';
import type { CallbackScope, SignButton } from './callback-codec.ts';
import type { CardPlan } from './card-model.ts';
import type { ReplyNotice } from './reply-notice.ts';

/**
 * What a send or edit did. `gone`: the message no longer exists; `blocked`: the user cannot be
 * messaged (blocked the bot, closed their DMs); `failed`: anything else, tried again with backoff
 * (`badRequest`: the chat app refused the message itself, given up after a few).
 */
export type Delivery = { kind: 'sent'; messageId: string } | { kind: 'gone' } | { kind: 'blocked' } | { kind: 'failed'; badRequest: boolean };

/** A running bot of one workspace; `botId` is the chat app's id of the bot (it is in every button's MAC). */
export interface ChatBot {
  workspaceId: string;
  botId: string;
}

/** Sends and edits the messages of one chat app. Throws `BotUnauthorized` when the app rejects the token. */
export interface ChatTransport<B extends ChatBot, R> {
  send(bot: B, chatId: string, message: R, signal?: AbortSignal): Promise<Delivery>;
  edit(bot: B, chatId: string, messageId: string, message: R, signal?: AbortSignal): Promise<Delivery>;
}

/** One chat app as the shared card and action code sees it. */
export interface ChatChannel<B extends ChatBot, R> {
  readonly channel: MemberLinkChannel;
  /** HKDF info of the workspace's button key; one per chat app, so a button of one never works on another. */
  readonly keyInfo: string;
  readonly ids: CallbackScope['ids'];
  readonly transport: ChatTransport<B, R>;
  /** A card plan as a message of the app, with buttons signed by `sign`. */
  render(plan: CardPlan, sign: SignButton): R;
  /** A reply notice as a message of the app: links only, nothing to sign. */
  renderNotice(notice: ReplyNotice): R;
  /** A text for logs from any error, without tokens. */
  errorText(err: unknown): string;
}

/** How a running sync is stopped: `stopping` starts no further card or notice; `signal` aborts the call in flight. */
export interface SyncControl {
  readonly stopping: boolean;
  readonly signal: AbortSignal;
}

/** The chat app rejected the bot token (401): the bot must stop. */
export class BotUnauthorized extends Error {
  constructor(
    readonly detail: string,
    app = 'Telegram',
  ) {
    super(`${app} rejected the bot token`);
  }
}

/** Events of a workspace that can change what its cards show, or bring a reply notice to send. */
export const CARD_EVENTS: ReadonlySet<string> = new Set(['lead.changed', 'member.removed', 'resync', 'reply.new']);
