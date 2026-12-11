import { describe, expect, it } from 'vitest';
import { CreateLinkCode, LinkCode, MemberLinkList, PutZaloIntegration, ZaloBotId, ZaloIntegration } from '../src/index.ts';

const token = `1234567890123456789:${'aB'.repeat(32)}`;

describe('zalo contracts', () => {
  it('accepts a Bot Creator token, trimming it', () => {
    expect(PutZaloIntegration.parse({ token: ` ${token} ` })).toEqual({ token });
  });

  it('refuses malformed tokens, ids and extra fields', () => {
    for (const bad of ['', 'abc', '1234:short', `abc:${'x'.repeat(64)}`, `${token}!`, `${token} extra`]) {
      expect(PutZaloIntegration.safeParse({ token: bad }).success).toBe(false);
    }
    expect(PutZaloIntegration.safeParse({ token, extra: 1 }).success).toBe(false);
    for (const bad of ['', '1234', '-12345', '1f4d2db6eef607a85ee7']) expect(ZaloBotId.safeParse(bad).success).toBe(false);
    expect(ZaloBotId.safeParse('1234567890123456789').success).toBe(true);
  });

  it('describes an integration without a token', () => {
    const empty = { configured: false, botId: null, botName: null, tokenLast4: null, status: null, lastError: null, lastErrorCode: null, updatedAt: null };
    expect(ZaloIntegration.parse(empty)).toEqual(empty);
    const set = { ...empty, configured: true, botId: '1234567890123456789', botName: 'Gom Feed', tokenLast4: 'aBaB', status: 'quota', updatedAt: '2026-12-08T00:00:00.000Z' };
    expect(ZaloIntegration.parse(set).status).toBe('quota');
    expect(ZaloIntegration.safeParse({ ...set, token }).success).toBe(false);
    expect(ZaloIntegration.safeParse({ ...set, status: 'conflict' }).success).toBe(false);
    expect(ZaloIntegration.parse({ ...set, lastError: 'Zalo 429: Too many requests', lastErrorCode: 'RATE_LIMITED' }).lastErrorCode).toBe('RATE_LIMITED');
    expect(ZaloIntegration.safeParse({ ...set, lastErrorCode: 'QUOTA' }).success).toBe(false);
  });

  it('creates Zalo link codes without a deep link', () => {
    expect(CreateLinkCode.parse({ channel: 'zalo' })).toEqual({ channel: 'zalo' });
    expect(LinkCode.parse({ channel: 'zalo', code: 'ABCD1234', expiresAt: '2026-12-08T00:10:00.000Z', deepLink: null }).deepLink).toBeNull();
  });

  it('lists links with the Zalo bot, and treats a list without it as no bot', () => {
    const base = {
      items: [{ channel: 'zalo', display: 'Lan', linkedAt: '2026-12-08T00:00:00.000Z', blocked: false }],
      telegram: { available: false, botUsername: null },
      discord: { available: false, botUsername: null, guildName: null },
    };
    expect(MemberLinkList.parse({ ...base, zalo: { available: true, botName: 'Gom Feed' } }).zalo.botName).toBe('Gom Feed');
    expect(MemberLinkList.parse(base).zalo).toEqual({ available: false, botName: null });
  });
});
