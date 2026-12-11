import { describe, expect, it } from 'vitest';
import { CreateLinkCode, DiscordIntegration, DiscordSnowflake, LinkCode, MemberLinkList, PutDiscordIntegration } from '../src/index.ts';

const token = `${'M'.repeat(26)}.${'G'.repeat(6)}.${'x'.repeat(38)}`;
const guildId = '123456789012345678';

describe('discord contracts', () => {
  it('accepts a bot token and a guild id, trimming the token', () => {
    expect(PutDiscordIntegration.parse({ token: ` ${token} `, guildId })).toEqual({ token, guildId });
  });

  it('refuses malformed tokens, ids and extra fields', () => {
    for (const bad of ['', 'abc', `${'M'.repeat(26)}.${'G'.repeat(6)}`, `${'M'.repeat(10)}.${'G'.repeat(6)}.${'x'.repeat(38)}`, `${token}!`]) {
      expect(PutDiscordIntegration.safeParse({ token: bad, guildId }).success).toBe(false);
    }
    for (const bad of ['', '1234', '1'.repeat(21), '12345678901234567a', '-123456789012345678']) {
      expect(DiscordSnowflake.safeParse(bad).success).toBe(false);
    }
    expect(DiscordSnowflake.safeParse('18446744073709551615').success).toBe(true);
    expect(PutDiscordIntegration.safeParse({ token, guildId, extra: 1 }).success).toBe(false);
  });

  it('describes an integration without a token', () => {
    const empty = {
      configured: false, status: null, botUsername: null, applicationId: null, guildId: null, guildName: null,
      tokenLast4: null, lastError: null, lastErrorCode: null, updatedAt: null, inviteUrl: null,
    };
    expect(DiscordIntegration.parse(empty)).toEqual(empty);
    const set = {
      ...empty, configured: true, status: 'no_guild', botUsername: 'leads', applicationId: '223456789012345678', guildId,
      tokenLast4: 'xxxx', updatedAt: '2026-11-26T00:00:00.000Z',
      inviteUrl: 'https://discord.com/oauth2/authorize?client_id=223456789012345678&scope=bot+applications.commands&permissions=0',
    };
    expect(DiscordIntegration.parse(set).status).toBe('no_guild');
    expect(DiscordIntegration.safeParse({ ...set, token }).success).toBe(false);
    expect(DiscordIntegration.safeParse({ ...set, status: 'conflict' }).success).toBe(false);
    expect(DiscordIntegration.parse({ ...set, lastError: 'Missing Access', lastErrorCode: 'FORBIDDEN' }).lastErrorCode).toBe('FORBIDDEN');
    expect(DiscordIntegration.safeParse({ ...set, lastErrorCode: 'MISSING_ACCESS' }).success).toBe(false);
  });

  it('creates Discord link codes without a deep link', () => {
    expect(CreateLinkCode.parse({ channel: 'discord' })).toEqual({ channel: 'discord' });
    expect(LinkCode.parse({ channel: 'discord', code: 'ABCD1234', expiresAt: '2026-11-26T00:10:00.000Z', deepLink: null }).deepLink).toBeNull();
  });

  it('lists links with the Discord server to link in', () => {
    const list = MemberLinkList.parse({
      items: [{ channel: 'discord', display: 'me', linkedAt: '2026-11-26T00:00:00.000Z', blocked: true }],
      telegram: { available: false, botUsername: null },
      discord: { available: true, botUsername: 'leads', guildName: 'Team' },
    });
    expect(list.discord.guildName).toBe('Team');
    expect(MemberLinkList.safeParse({ items: [], telegram: { available: false, botUsername: null } }).success).toBe(false);
  });
});
