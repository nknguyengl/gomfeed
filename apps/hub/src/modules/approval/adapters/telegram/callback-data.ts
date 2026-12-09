import { decodeScoped, encodeScoped, scopedKey, type CallbackPayload, type CallbackScope } from '../chat/callback-codec.ts';

export type { CardAction, CallbackPayload } from '../chat/callback-codec.ts';

/** Telegram's limit on `callback_data`; every encoded button fits (see `ENCODED_MAX`). */
export const CALLBACK_DATA_MAX = 64;

const scope = (chatId: string, botId: string): CallbackScope => ({ chatId, botId, ids: 'int64' });

/** The workspace's Telegram button key: derived from the KEK, salted with the workspace id. */
export function callbackKey(kek: Buffer, workspaceId: string): Buffer {
  return scopedKey(kek, workspaceId, 'telegram-callback');
}

/** Signed `callback_data` for a button sent to `chatId` by bot `botId`; at most 64 characters. */
export function encodeCallback(key: Buffer, payload: CallbackPayload, chatId: string, botId: string): string {
  return encodeScoped(key, payload, scope(chatId, botId));
}

/**
 * The payload of `data` when it was signed with `key` for this chat and bot; null when it was
 * not (a changed byte, a wrong length or format, another chat, bot or workspace, an old KEK).
 */
export function decodeCallback(key: Buffer, data: string, chatId: string, botId: string): CallbackPayload | null {
  return decodeScoped(key, data, scope(chatId, botId));
}
