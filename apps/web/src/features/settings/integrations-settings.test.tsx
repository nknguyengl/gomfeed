import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { DISCORD_INTEGRATION, TELEGRAM_INTEGRATION, ZALO_INTEGRATION } from '@/test/fixtures/settings';
import { cacheText } from '@/test/cache-text';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { IntegrationsSettings } from './integrations-settings';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
// Shaped like real tokens, made up for the tests.
const TELEGRAM_TOKEN = `7012345678:${'Q'.repeat(31)}wXyZ`;
const DISCORD_TOKEN = `${'M'.repeat(24)}.Gx1a2b.${'z'.repeat(26)}Kq9P`;
const GUILD = '123456789012345678';
const ZALO_TOKEN = `1234567890123456789:${'k'.repeat(60)}Zq8k`;

const recording = (mode?: 'empty') => vi.fn<HubFetcher>(createFakeFetcher(mode));
const callsTo = (fetcher: ReturnType<typeof recording>, suffix: string, method: string) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith(suffix) && (init?.method ?? 'GET') === method);
const region = async (name: string) => within(await screen.findByRole('region', { name }));

describe('IntegrationsSettings', () => {
  it('shows each bot, its state and its token by the last four characters only', async () => {
    renderWithApp(<IntegrationsSettings ws={WS} />);
    const telegram = await region('Bot Telegram');
    expect(telegram.getByText('@gomfeed_studio_bot')).toBeTruthy();
    expect(telegram.getByTestId('telegram-bot-status').textContent).toBe('Đang chạy');
    expect(telegram.getByTestId('secret-status').textContent).toMatch(/^Đã đặt, kết thúc bằng ••••x7Yw/);
    const discord = await region('Bot Discord');
    expect(discord.getByTestId('discord-bot-status').textContent).toBe('Chưa ở trong server');
    expect(discord.getByRole('link', { name: 'Thêm bot vào server' }).getAttribute('href')).toBe(DISCORD_INTEGRATION.inviteUrl);
    expect(discord.getByRole('textbox', { name: 'ID server' })).toHaveProperty('value', DISCORD_INTEGRATION.guildId);
  });

  it('saves a Telegram token with PUT, clears the field and never renders the token', async () => {
    const user = userEvent.setup();
    const fetcher = recording('empty');
    const { queryClient } = renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const telegram = await region('Bot Telegram');
    const input = telegram.getByLabelText('Mã bot (token)');
    await user.type(input, `  ${TELEGRAM_TOKEN} `);
    await user.click(telegram.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu bot Telegram'));
    expect(callsTo(fetcher, '/integrations/telegram', 'PUT').map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ token: TELEGRAM_TOKEN }]);
    expect(await telegram.findByText('@gomfeed_studio_bot')).toBeTruthy();
    expect(input).toHaveProperty('value', '');
    expect(document.body.innerHTML).not.toContain(TELEGRAM_TOKEN);
    await waitFor(() => expect(cacheText(queryClient)).not.toContain(TELEGRAM_TOKEN));
  });

  it('refuses a value that is not a bot token without calling the hub', async () => {
    const user = userEvent.setup();
    const fetcher = recording('empty');
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const telegram = await region('Bot Telegram');
    await user.type(telegram.getByLabelText('Mã bot (token)'), 'not-a-token');
    await user.click(telegram.getByRole('button', { name: 'Lưu' }));
    expect(await telegram.findByText('Mã bot chưa đúng. Chép lại toàn bộ mã từ BotFather hoặc Discord.')).toBeTruthy();
    expect(callsTo(fetcher, '/integrations/telegram', 'PUT')).toEqual([]);
  });

  it('shows why the hub refused a token, with the token gone from the page', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher('empty');
    const fetcher = vi.fn<HubFetcher>((path, init) =>
      path.endsWith('/integrations/telegram') && init?.method === 'PUT'
        ? Promise.resolve(Response.json({ error: { code: 'BAD_INPUT', message: 'Telegram rejected this token' } }, { status: 400 }))
        : base(path, init),
    );
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const telegram = await region('Bot Telegram');
    const input = telegram.getByLabelText('Mã bot (token)');
    await user.type(input, TELEGRAM_TOKEN);
    await user.click(telegram.getByRole('button', { name: 'Lưu' }));
    expect(await telegram.findByText(/Có thông tin chưa hợp lệ/)).toBeTruthy();
    expect(input).toHaveProperty('value', '');
    expect(document.body.innerHTML).not.toContain(TELEGRAM_TOKEN);
  });

  it('saves the Discord server id with the token, and refuses a missing server id first', async () => {
    const user = userEvent.setup();
    const fetcher = recording('empty');
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const discord = await region('Bot Discord');
    await user.type(discord.getByLabelText('Mã bot (token)'), DISCORD_TOKEN);
    await user.click(discord.getByRole('button', { name: 'Lưu' }));
    expect(await discord.findByText(/Nhập ID server/)).toBeTruthy();
    expect(callsTo(fetcher, '/integrations/discord', 'PUT')).toEqual([]);

    await user.type(discord.getByRole('textbox', { name: 'ID server' }), GUILD);
    await user.type(discord.getByLabelText('Mã bot (token)'), DISCORD_TOKEN);
    await user.click(discord.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu bot Discord'));
    expect(callsTo(fetcher, '/integrations/discord', 'PUT').map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ token: DISCORD_TOKEN, guildId: GUILD }]);
    expect(document.body.innerHTML).not.toContain(DISCORD_TOKEN);
  });

  it('disconnects the Telegram bot only after a confirmation', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const telegram = await region('Bot Telegram');
    await user.click(telegram.getByRole('button', { name: 'Ngắt kết nối' }));
    expect(callsTo(fetcher, '/integrations/telegram', 'DELETE')).toEqual([]);
    const dialog = within(screen.getByRole('alertdialog', { name: 'Ngắt kết nối Telegram?' }));
    await user.click(dialog.getByRole('button', { name: 'Ngắt kết nối' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã ngắt kết nối Telegram'));
    expect(callsTo(fetcher, '/integrations/telegram', 'DELETE')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('shows the Zalo bot by its name, the quota and the plan limits, and saves a token with PUT', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    const { queryClient } = renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const zalo = await region('Bot Zalo');
    expect(zalo.getByTestId('zalo-bot').textContent).toContain(ZALO_INTEGRATION.botName);
    expect(zalo.queryByText(`@${ZALO_INTEGRATION.botName}`)).toBeNull();
    expect(zalo.getByTestId('zalo-bot-status').textContent).toBe('Hết hạn mức tin');
    expect(zalo.getByText(/vượt hạn mức của gói/)).toBeTruthy();
    expect(zalo.getByText(/50 người dùng và 3.000 tin mỗi tháng/)).toBeTruthy();
    expect(zalo.getByText(/duyệt trên web|làm trên web/)).toBeTruthy();

    await user.type(zalo.getByLabelText('Mã bot (token)'), 'not-a-token');
    await user.click(zalo.getByRole('button', { name: 'Thay' }));
    expect(await zalo.findByText('Mã bot chưa đúng. Chép lại toàn bộ mã từ BotFather hoặc Discord.')).toBeTruthy();
    expect(callsTo(fetcher, '/integrations/zalo', 'PUT')).toEqual([]);

    await user.type(zalo.getByLabelText('Mã bot (token)'), ZALO_TOKEN);
    await user.click(zalo.getByRole('button', { name: 'Thay' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu bot Zalo'));
    expect(callsTo(fetcher, '/integrations/zalo', 'PUT').map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ token: ZALO_TOKEN }]);
    await waitFor(() => expect(zalo.getByTestId('zalo-bot-status').textContent).toBe('Đang chạy'));
    expect(document.body.innerHTML).not.toContain(ZALO_TOKEN);
    await waitFor(() => expect(cacheText(queryClient)).not.toContain(ZALO_TOKEN));
  });

  it("says a bot's last failure in plain words, with the platform's own message only under Details", async () => {
    const user = userEvent.setup();
    renderWithApp(<IntegrationsSettings ws={WS} />);
    const zalo = await region('Bot Zalo');
    const alert = within(zalo.getByRole('alert'));
    expect(alert.getByText('Zalo đang giới hạn số tin bot được gửi. Gomfeed sẽ tự gửi tiếp khi Zalo cho phép.')).toBeTruthy();
    expect(zalo.queryByText(/Zalo 429/)).toBeNull();
    await user.click(alert.getByRole('button', { name: 'Chi tiết' }));
    expect(await alert.findByText(/Zalo 429: Too many requests/)).toBeTruthy();
    expect(alert.getByText(/RATE_LIMITED/)).toBeTruthy();
  });

  it('reads a failure stored before codes by the bot status, and anything else as a general sentence', async () => {
    const fake = createFakeFetcher();
    const fetcher: HubFetcher = async (path, init) => {
      const answer = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if ((init?.method ?? 'GET') === 'GET' && path.endsWith('/integrations/telegram')) {
        return answer({ ...TELEGRAM_INTEGRATION, status: 'unauthorized', lastError: '401: Unauthorized', lastErrorCode: null });
      }
      if ((init?.method ?? 'GET') === 'GET' && path.endsWith('/integrations/discord')) {
        return answer({ ...DISCORD_INTEGRATION, status: 'ok', lastError: 'gateway closed 4013', lastErrorCode: null });
      }
      return fake(path, init);
    };
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const telegram = await region('Bot Telegram');
    expect(within(await telegram.findByRole('alert')).getByText(/^Telegram không nhận mã bot này nữa\./)).toBeTruthy();
    expect(telegram.queryByText(/401: Unauthorized/)).toBeNull();
    const discord = await region('Bot Discord');
    expect(within(await discord.findByRole('alert')).getByText(/^Bot Discord gặp lỗi\./)).toBeTruthy();
    expect(discord.queryByText(/4013/)).toBeNull();
  });

  it('disconnects the Zalo bot only after a confirmation', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<IntegrationsSettings ws={WS} />, { fetcher });
    const zalo = await region('Bot Zalo');
    await user.click(zalo.getByRole('button', { name: 'Ngắt kết nối' }));
    expect(callsTo(fetcher, '/integrations/zalo', 'DELETE')).toEqual([]);
    const dialog = within(screen.getByRole('alertdialog', { name: 'Ngắt kết nối Zalo?' }));
    await user.click(dialog.getByRole('button', { name: 'Ngắt kết nối' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã ngắt kết nối Zalo'));
    expect(callsTo(fetcher, '/integrations/zalo', 'DELETE')).toHaveLength(1);
  });
});
