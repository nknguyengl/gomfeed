import type { MemberLinkList } from '@gomfeed/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher, LINK_CODE } from '@/test/fake-fetcher';
import { MEMBER_LINKS } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { formatLeft, LINK_POLL_MS, MemberLinks } from './member-links';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const unlinked: MemberLinkList = { ...MEMBER_LINKS, items: [] };
const telegramLinked = MEMBER_LINKS;
const discordLinked: MemberLinkList = { ...MEMBER_LINKS, items: [{ channel: 'discord', display: 'An', linkedAt: '2026-11-26T03:00:00.000Z', blocked: false }] };

/** The fixtures, except that the link list is whatever `list()` returns at the time of the call. */
function hub(list: () => MemberLinkList) {
  const base = createFakeFetcher();
  return vi.fn<HubFetcher>(async (path, init) => ((init?.method ?? 'GET') === 'GET' && path.endsWith('/me/links') ? Response.json(list()) : base(path, init)));
}
const callsTo = (fetcher: ReturnType<typeof hub>, suffix: string, method: string) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith(suffix) && (init?.method ?? 'GET') === method);
const region = async (name: string) => within(await screen.findByRole('region', { name }));

describe('formatLeft', () => {
  it('rounds up to whole seconds and never goes below zero', () => {
    expect(formatLeft(600_000)).toBe('10:00');
    expect(formatLeft(59_001)).toBe('1:00');
    expect(formatLeft(-5)).toBe('0:00');
  });
});

describe('MemberLinks', () => {
  it('asks for an admin when the workspace has no bot, and hides Discord and Zalo without one', async () => {
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => ({ items: [], telegram: { available: false, botUsername: null }, discord: { available: false, botUsername: null, guildName: null }, zalo: { available: false, botName: null } })) });
    const telegram = await region('Telegram');
    expect(telegram.getByRole('status').textContent).toBe('Nhờ quản trị viên kết nối Telegram.');
    expect(telegram.queryByRole('button', { name: 'Lấy mã liên kết Telegram' })).toBeNull();
    expect(screen.getByText('Bạn chưa liên kết chat nào.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Discord' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Zalo' })).toBeNull();
  });

  it('does not offer a code to a role that cannot approve', async () => {
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => unlinked), ...withPermissions(['workspace:read', 'lead:read']) });
    const discord = await region('Discord');
    expect(discord.getByText('Vai trò của bạn không duyệt được trả lời cho khách tiềm năng, nên thẻ Discord không gửi tới bạn.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lấy mã liên kết/ })).toBeNull();
  });

  it('creates a Telegram code and shows the deep link, the /link command and the time left', async () => {
    const user = userEvent.setup();
    const fetcher = hub(() => unlinked);
    renderWithApp(<MemberLinks ws={WS} />, { fetcher });
    const telegram = await region('Telegram');
    await user.click(telegram.getByRole('button', { name: 'Lấy mã liên kết Telegram' }));

    const box = within(await telegram.findByTestId('link-code'));
    expect(callsTo(fetcher, '/me/links/codes', 'POST').map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ channel: 'telegram' }]);
    expect(box.getByTestId('link-code-value').textContent).toBe(LINK_CODE);
    expect(box.getByRole('link', { name: 'Mở trong Telegram' }).getAttribute('href')).toBe(`https://t.me/gomfeed_studio_bot?start=${LINK_CODE}`);
    expect(box.getByText(/cho @gomfeed_studio_bot/).textContent).toBe(`hoặc gõ đúng dòng /link ${LINK_CODE} rồi gửi cho @gomfeed_studio_bot`);
    expect(box.getByTestId('link-code-left').textContent).toMatch(/^hết hạn sau (10:00|9:5\d)$/);
    expect(telegram.getByRole('button', { name: 'Lấy mã mới' })).toBeTruthy();
    // The Discord section keeps its own state.
    expect((await region('Discord')).queryByTestId('link-code')).toBeNull();
  });

  it('creates a Discord code that is run in the server, without a deep link', async () => {
    const user = userEvent.setup();
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => unlinked) });
    const discord = await region('Discord');
    await user.click(discord.getByRole('button', { name: 'Lấy mã liên kết Discord' }));
    const box = within(await discord.findByTestId('link-code'));
    expect(box.queryByRole('link')).toBeNull();
    expect(box.getByText(/trong Gomfeed Studio/).textContent).toBe(`trong Gomfeed Studio, gõ đúng dòng /link code:${LINK_CODE} vào ô chat rồi gửi`);
  });

  it(
    'reads the links while a code is open and shows the chat once it is linked',
    async () => {
      let list = unlinked;
      const user = userEvent.setup();
      renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => list) });
      const telegram = await region('Telegram');
      await user.click(telegram.getByRole('button', { name: 'Lấy mã liên kết Telegram' }));
      await telegram.findByTestId('link-code');
      list = telegramLinked;

      expect((await telegram.findByRole('status', {}, { timeout: LINK_POLL_MS * 2 })).textContent).toMatch(/^Telegram đã liên kết/);
      expect(telegram.queryByTestId('link-code')).toBeNull();
      const row = within(screen.getByTestId('link-telegram'));
      expect(row.getByText('@an_demo')).toBeTruthy();
      expect(row.getByText('Đã liên kết')).toBeTruthy();
    },
    LINK_POLL_MS * 4,
  );

  it('closes an expired code so a new one can be asked for', async () => {
    const user = userEvent.setup();
    const base = hub(() => unlinked);
    const fetcher = vi.fn<HubFetcher>(async (path, init) =>
      path.endsWith('/me/links/codes') ? Response.json({ channel: 'telegram', code: LINK_CODE, expiresAt: new Date(Date.now() + 1500).toISOString(), deepLink: null }, { status: 201 }) : base(path, init),
    );
    renderWithApp(<MemberLinks ws={WS} />, { fetcher });
    const telegram = await region('Telegram');
    await user.click(telegram.getByRole('button', { name: 'Lấy mã liên kết Telegram' }));
    await telegram.findByTestId('link-code');
    await waitFor(() => expect(telegram.queryByTestId('link-code')).toBeNull(), { timeout: 3000 });
    expect(telegram.getByRole('button', { name: 'Lấy mã liên kết Telegram' })).toBeTruthy();
  });

  it('unlinks a chat', async () => {
    let list = telegramLinked;
    const user = userEvent.setup();
    const fetcher = hub(() => list);
    renderWithApp(<MemberLinks ws={WS} />, { fetcher });
    const row = await screen.findByTestId('link-telegram');
    list = unlinked;
    await user.click(within(row).getByRole('button', { name: 'Hủy liên kết Telegram' }));
    await waitFor(() => expect(screen.queryByTestId('link-telegram')).toBeNull());
    expect(callsTo(fetcher, '/me/links/telegram', 'DELETE')).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith('Đã hủy liên kết Telegram');
  });

  it('shows a refused code request', async () => {
    const user = userEvent.setup();
    const base = hub(() => unlinked);
    const fetcher = vi.fn<HubFetcher>(async (path, init) =>
      path.endsWith('/me/links/codes') ? Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many link codes, try again in a minute' } }, { status: 429 }) : base(path, init),
    );
    renderWithApp(<MemberLinks ws={WS} />, { fetcher });
    const telegram = await region('Telegram');
    await user.click(telegram.getByRole('button', { name: 'Lấy mã liên kết Telegram' }));
    expect(await telegram.findByRole('alert')).toBeTruthy();
    expect(telegram.queryByTestId('link-code')).toBeNull();
  });

  it('shows a link whose direct messages are closed, with the fix', async () => {
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => ({ ...discordLinked, items: discordLinked.items.map((link) => ({ ...link, blocked: true })) })) });
    const row = within(await screen.findByTestId('link-discord'));
    expect(row.getByText('Đóng tin nhắn riêng')).toBeTruthy();
    expect(screen.getByText(/Bot không nhắn riêng cho bạn được/)).toBeTruthy();
    expect(screen.queryByText(/Bạn đã chặn bot/)).toBeNull();
  });

  it('creates a Zalo code to send to the bot by hand, and says Zalo only notifies', async () => {
    const user = userEvent.setup();
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => unlinked) });
    const zalo = await region('Zalo');
    expect(zalo.getByText(/chỉ có nền tảng, điểm và link/)).toBeTruthy();
    await user.click(zalo.getByRole('button', { name: 'Lấy mã liên kết Zalo' }));
    const box = within(await zalo.findByTestId('link-code'));
    expect(box.queryByRole('link')).toBeNull();
    expect(box.getByText(/Gomfeed Studio/).textContent).toBe(`Trong Zalo, mở chat riêng với bot Gomfeed Studio, chép nguyên dòng /link ${LINK_CODE} rồi gửi cho bot`);
  });

  it('shows a Zalo link that Zalo refuses messages to, with the fix', async () => {
    const zaloLinked: MemberLinkList = { ...MEMBER_LINKS, items: [{ channel: 'zalo', display: 'An', linkedAt: '2026-11-26T03:00:00.000Z', blocked: true }] };
    renderWithApp(<MemberLinks ws={WS} />, { fetcher: hub(() => zaloLinked) });
    const row = within(await screen.findByTestId('link-zalo'));
    expect(row.getByText('Zalo không nhận tin')).toBeTruthy();
    expect(screen.getByText(/Nhắn một tin bất kỳ cho bot trong Zalo/)).toBeTruthy();
  });
});
