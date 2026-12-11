import { describe, expect, it } from 'vitest';
import { CreateLinkCode, LinkCode, MemberLinkList, PutTelegramIntegration, TelegramIntegration } from '../src/index.ts';

const token = `123456789:${'A'.repeat(35)}`;

describe('telegram contracts', () => {
  it('accepts a BotFather token and trims it', () => {
    expect(PutTelegramIntegration.parse({ token: ` ${token} ` })).toEqual({ token });
  });

  it('refuses malformed tokens and extra fields', () => {
    for (const bad of ['', 'abc', `12:${'A'.repeat(35)}`, `123456789:${'A'.repeat(10)}`, `123456789:${'A'.repeat(30)}!`]) {
      expect(PutTelegramIntegration.safeParse({ token: bad }).success).toBe(false);
    }
    expect(PutTelegramIntegration.safeParse({ token, extra: 1 }).success).toBe(false);
  });

  it('describes an integration without a token', () => {
    const empty = { configured: false, botId: null, botUsername: null, tokenLast4: null, status: null, lastError: null, lastErrorCode: null, updatedAt: null };
    expect(TelegramIntegration.parse(empty)).toEqual(empty);
    const set = { ...empty, configured: true, botId: '123456789', botUsername: 'my_bot', tokenLast4: 'AAAA', status: 'ok', updatedAt: '2026-11-26T00:00:00.000Z' };
    expect(TelegramIntegration.parse(set).status).toBe('ok');
    expect(TelegramIntegration.safeParse({ ...set, token }).success).toBe(false);
    expect(TelegramIntegration.safeParse({ ...set, status: 'broken' }).success).toBe(false);
    const failing = { ...set, status: 'conflict', lastError: 'Telegram 409: Conflict', lastErrorCode: 'CONFLICT' };
    expect(TelegramIntegration.parse(failing).lastErrorCode).toBe('CONFLICT');
    expect(TelegramIntegration.safeParse({ ...failing, lastErrorCode: 'Conflict' }).success).toBe(false);
  });

  it('creates link codes for the known chat apps only', () => {
    expect(CreateLinkCode.safeParse({ channel: 'telegram' }).success).toBe(true);
    expect(CreateLinkCode.safeParse({ channel: 'slack' }).success).toBe(false);
    expect(LinkCode.parse({ channel: 'telegram', code: 'ABCD1234', expiresAt: '2026-11-26T00:10:00.000Z', deepLink: null }).code).toBe('ABCD1234');
  });

  it('lists links with the bot availability', () => {
    const list = MemberLinkList.parse({
      items: [{ channel: 'telegram', display: '@me', linkedAt: '2026-11-26T00:00:00.000Z', blocked: false }],
      telegram: { available: true, botUsername: 'my_bot' },
      discord: { available: false, botUsername: null, guildName: null },
    });
    expect(list.items).toHaveLength(1);
  });
});
