import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/** What a card button asks for. `accounts` opens the list of accounts, `back` closes it. */
export type CardAction = 'approve' | 'skip' | 'edit' | 'accounts' | 'back';

export interface CallbackPayload {
  action: CardAction;
  leadId: string;
  /** The lead version the card showed; the decision is refused when the lead changed since. */
  version: number;
  /** Approve only: the account to post with. */
  accountId?: string;
}

/**
 * Where a signed button was sent: the chat and the bot, as decimal ids. Telegram ids are signed
 * 64-bit integers, Discord ids (snowflakes) unsigned ones; both are 8 bytes in the MAC.
 */
export interface CallbackScope {
  chatId: string;
  botId: string;
  ids: 'int64' | 'uint64';
}

/** A signer of one button for one chat. */
export type SignButton = (payload: CallbackPayload) => string;

const FORMAT = 1;
const ACTIONS: readonly CardAction[] = ['approve', 'skip', 'edit', 'accounts', 'back'];
const MAC_BYTES = 10;
const UUID_BYTES = 16;
/** format + action + lead id + version. */
const HEAD_BYTES = 1 + 1 + UUID_BYTES + 4;
/** The longest encoded button (with an account): fits Telegram's 64 and Discord's 100 characters. */
export const ENCODED_MAX = 64;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT64 = /^-?\d{1,19}$/;
const UINT64 = /^\d{1,20}$/;
const UINT64_MAX = 0xffff_ffff_ffff_ffffn;

/** A chat app's button key of the workspace: derived from the KEK, salted with the workspace id. */
export function scopedKey(kek: Buffer, workspaceId: string, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', kek, Buffer.from(workspaceId, 'utf8'), info, 32));
}

function uuidBytes(id: string): Buffer {
  if (!UUID.test(id)) throw new TypeError('not a uuid');
  return Buffer.from(id.replace(/-/g, ''), 'hex');
}

function uuidOf(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Whether `value` is a well-formed id of the scope's kind. */
function validId(value: string, ids: CallbackScope['ids']): boolean {
  if (ids === 'int64') return INT64.test(value);
  return UINT64.test(value) && BigInt(value) <= UINT64_MAX;
}

function idBytes(value: string, ids: CallbackScope['ids']): Buffer {
  const out = Buffer.alloc(8);
  if (ids === 'int64') {
    if (!INT64.test(value)) throw new TypeError('not a Telegram id');
    out.writeBigInt64BE(BigInt(value));
  } else {
    if (!validId(value, 'uint64')) throw new TypeError('not a Discord id');
    out.writeBigUInt64BE(BigInt(value));
  }
  return out;
}

/** The MAC covers the button bytes and the chat and bot it was sent to: a button works nowhere else. */
function mac(key: Buffer, body: Buffer, scope: CallbackScope): Buffer {
  return createHmac('sha256', key)
    .update(body)
    .update(idBytes(scope.chatId, scope.ids))
    .update(idBytes(scope.botId, scope.ids))
    .digest()
    .subarray(0, MAC_BYTES);
}

/** A signed button for the scope's chat and bot; base64url, at most `ENCODED_MAX` characters. */
export function encodeScoped(key: Buffer, payload: CallbackPayload, scope: CallbackScope): string {
  if (!Number.isInteger(payload.version) || payload.version < 0 || payload.version > 0xffff_ffff) throw new RangeError('version out of range');
  if ((payload.action === 'approve') !== (payload.accountId !== undefined)) throw new TypeError('an approve button carries an account, no other does');
  const head = Buffer.alloc(HEAD_BYTES);
  head.writeUInt8(FORMAT, 0);
  head.writeUInt8(ACTIONS.indexOf(payload.action) + 1, 1);
  uuidBytes(payload.leadId).copy(head, 2);
  head.writeUInt32BE(payload.version, 2 + UUID_BYTES);
  const body = payload.accountId === undefined ? head : Buffer.concat([head, uuidBytes(payload.accountId)]);
  return Buffer.concat([body, mac(key, body, scope)]).toString('base64url');
}

/**
 * The payload of `data` when it was signed with `key` for this chat and bot; null when it was
 * not (a changed byte, a wrong length or format, another chat, bot or workspace, an old KEK).
 */
export function decodeScoped(key: Buffer, data: string, scope: CallbackScope): CallbackPayload | null {
  if (data.length > ENCODED_MAX || !/^[A-Za-z0-9_-]+$/.test(data) || !validId(scope.chatId, scope.ids) || !validId(scope.botId, scope.ids)) return null;
  const bytes = Buffer.from(data, 'base64url');
  // Re-encoding must give the same text: no trailing bits or other non-canonical forms.
  if (bytes.toString('base64url') !== data) return null;
  const withAccount = bytes.length === HEAD_BYTES + UUID_BYTES + MAC_BYTES;
  if (bytes.length !== HEAD_BYTES + MAC_BYTES && !withAccount) return null;
  const body = bytes.subarray(0, bytes.length - MAC_BYTES);
  if (!timingSafeEqual(bytes.subarray(bytes.length - MAC_BYTES), mac(key, body, scope))) return null;
  if (body.readUInt8(0) !== FORMAT) return null;
  const action = ACTIONS[body.readUInt8(1) - 1];
  if (!action || (action === 'approve') !== withAccount) return null;
  const payload: CallbackPayload = {
    action,
    leadId: uuidOf(body.subarray(2, 2 + UUID_BYTES)),
    version: body.readUInt32BE(2 + UUID_BYTES),
  };
  if (withAccount) payload.accountId = uuidOf(body.subarray(HEAD_BYTES));
  return payload;
}
