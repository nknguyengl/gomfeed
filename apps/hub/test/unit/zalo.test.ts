import { describe, expect, it } from 'vitest';
import { planCard, planRevoked, type CardLead, type CardRecipient } from '../../src/modules/approval/adapters/chat/card-model.ts';
import { BotUnauthorized } from '../../src/modules/approval/adapters/chat/chat-transport.ts';
import { leadNotice, noticeText, platformName, replyNotice, ZALO_REPLIES } from '../../src/modules/approval/adapters/zalo/notice-render.ts';
import { ZALO_TEXT_MAX, ZaloApiError, ZaloNetworkError, zaloErrorCode, zaloErrorText, type ZaloClient } from '../../src/modules/approval/adapters/zalo/zalo-api.ts';
import { ZaloCards, ZaloQuota, type ZaloBotHandle } from '../../src/modules/approval/adapters/zalo/zalo-channel.ts';
import { createLogger } from '../../src/platform/logger.ts';

const WEB = 'https://app.example.test/w/ws-1/leads/lead-1';
const TOKEN = `1234567890123456789:${'a1B2'.repeat(16)}`;

const lead = (overrides: Partial<CardLead> = {}): CardLead => ({
  id: 'lead-1',
  version: 3,
  status: 'drafted',
  score: 0.823,
  channel: 'facebook',
  author: 'Nguyễn Lan',
  postText: 'Cần tìm đơn vị làm app bán hàng, ngân sách 50 triệu',
  postUrl: 'https://facebook.com/groups/1/posts/2',
  draftText: 'Chào chị, bên em làm app bán hàng trọn gói',
  draftNeedsReview: false,
  assigneeMemberId: null,
  assigneeName: null,
  ...overrides,
});

const recipient: CardRecipient = { memberId: 'm-1', canApprove: true, canEdit: true, mayTakeOver: false, accounts: [], defaultAccount: null };

describe('zalo notice text', () => {
  it('carries the platform, the score and the web link, never the author, the post or the draft', () => {
    const notice = leadNotice(planCard(lead(), recipient, WEB));
    expect(notice).toEqual({ kind: 'lead', platform: 'facebook', score: 0.823, webUrl: WEB });
    for (const language of ['vi', 'en'] as const) {
      const text = noticeText(notice as Exclude<typeof notice, { kind: 'none' }>, language);
      expect(text).toContain('Facebook');
      expect(text).toContain('82/100');
      expect(text).toContain(WEB);
      for (const secret of ['Nguyễn Lan', 'ngân sách', 'trọn gói', 'groups/1/posts/2']) expect(text).not.toContain(secret);
      // Plain text: Zalo prints markup as typed.
      expect(text).not.toMatch(/[*_<>`[\]]/);
    }
    expect(noticeText({ kind: 'lead', platform: 'reddit', score: 0.5, webUrl: WEB }, 'vi')).toBe(
      `Gomfeed: có khách tiềm năng mới trên Reddit (điểm 50/100).\nXem và duyệt trên web: ${WEB}`,
    );
    expect(noticeText({ kind: 'lead', platform: 'reddit', score: null, webUrl: WEB }, 'en')).toBe(`Gomfeed: new lead on Reddit.\nReview it on the web: ${WEB}`);
  });

  it('sends nothing for a revoked card', () => {
    expect(leadNotice(planRevoked(lead(), WEB))).toEqual({ kind: 'none' });
    expect(leadNotice(planRevoked(null, WEB))).toEqual({ kind: 'none' });
  });

  it('sends nothing for a lead decided before the notice went out', () => {
    for (const status of ['approved', 'skipped', 'posted'] as const) expect(leadNotice(planCard(lead({ status }), recipient, WEB))).toEqual({ kind: 'none' });
  });

  it('says a reply came without its text or author', () => {
    const notice = replyNotice({ platform: 'facebook', author: 'Trần Minh', text: 'Giá bao nhiêu vậy em?', replyUrl: 'https://facebook.com/r/1', postUrl: 'https://facebook.com/p/1', leadUrl: WEB });
    expect(notice).toEqual({ kind: 'reply', platform: 'facebook', webUrl: WEB });
    const text = noticeText(notice as Exclude<typeof notice, { kind: 'none' }>, 'vi');
    expect(text).toContain(WEB);
    for (const secret of ['Trần Minh', 'Giá bao nhiêu', 'facebook.com/r/1', 'facebook.com/p/1']) expect(text).not.toContain(secret);
  });

  it('names platforms, and keeps any text under the Zalo limit', () => {
    expect(platformName('tiktok')).toBe('TikTok');
    expect(platformName('voz')).toBe('Voz');
    expect(platformName('<b>x</b>')).toBe('Bxb');
    expect(noticeText({ kind: 'lead', platform: 'x', score: 1, webUrl: `${WEB}?${'q'.repeat(3000)}` }, 'en').length).toBe(ZALO_TEXT_MAX);
  });

  it('tells a newly linked member what the bot sends and how to stop it', () => {
    const vi = ZALO_REPLIES.vi.linked('Công ty A', 'Lan');
    expect(vi).toContain('Công ty A');
    expect(vi).toContain('bot tự động');
    expect(vi).toContain('/unlink');
    expect(ZALO_REPLIES.en.linked('Acme', 'Lan')).toContain('automated');
  });
});

describe('zalo errors', () => {
  it('never puts the token in a message for logs', () => {
    const leaked = new ZaloNetworkError(`network: fetch failed for https://bot-api.zaloplatforms.com/bot${TOKEN}/sendMessage`);
    expect(zaloErrorText(leaked, TOKEN)).not.toContain(TOKEN.split(':')[1]);
    // Without the token at hand, anything token-shaped is removed too.
    expect(zaloErrorText(leaked)).not.toContain(TOKEN.split(':')[1]);
    expect(zaloErrorText(new ZaloApiError(400, 'x'.repeat(2000)))).toHaveLength(500);
    expect(zaloErrorCode(new ZaloApiError(410, 'The chat_id is invaild'))).toBe(410);
    expect(zaloErrorCode(leaked)).toBeNull();
  });

  const cards = new ZaloCards({} as never, {} as never, createLogger({ name: 'zalo-test', level: 'fatal' }));
  const botWith = (sendMessage: ZaloClient['sendMessage']): ZaloBotHandle => ({
    workspaceId: 'ws-1',
    botId: '1234567890123456789',
    language: 'vi',
    client: { getMe: () => Promise.reject(new Error('unused')), getUpdates: () => Promise.resolve(null), sendMessage },
  });
  const notice = { kind: 'lead', platform: 'facebook', score: 0.8, webUrl: WEB } as const;

  it('maps what Zalo answers to the outcome of a send', async () => {
    expect(await cards.send(botWith(() => Promise.resolve('m-1')), 'chat', notice)).toEqual({ kind: 'sent', messageId: 'm-1' });
    expect(await cards.send(botWith(() => Promise.reject(new ZaloApiError(410, 'The chat_id is invaild'))), 'chat', notice)).toEqual({ kind: 'blocked' });
    expect(await cards.send(botWith(() => Promise.reject(new ZaloApiError(400, 'too long'))), 'chat', notice)).toEqual({ kind: 'failed', badRequest: true });
    expect(await cards.send(botWith(() => Promise.reject(new ZaloNetworkError('network: down'))), 'chat', notice)).toEqual({ kind: 'failed', badRequest: false });
    await expect(cards.send(botWith(() => Promise.reject(new ZaloApiError(401, 'Unauthorized'))), 'chat', notice)).rejects.toBeInstanceOf(BotUnauthorized);
    await expect(cards.send(botWith(() => Promise.reject(new ZaloApiError(429, 'Too many requests'))), 'chat', notice)).rejects.toBeInstanceOf(ZaloQuota);
    let called = false;
    const gone = await cards.send(
      botWith(() => {
        called = true;
        return Promise.resolve('m');
      }),
      'chat',
      { kind: 'none' },
    );
    expect(gone).toEqual({ kind: 'gone' });
    expect(called).toBe(false);
  });

  it('records a later version of a lead without sending again', async () => {
    let sends = 0;
    const bot = botWith(() => {
      sends++;
      return Promise.resolve('m-2');
    });
    expect(await cards.zalo.transport.edit(bot, 'chat', 'm-1', notice)).toEqual({ kind: 'sent', messageId: 'm-1' });
    expect(sends).toBe(0);
  });
});
