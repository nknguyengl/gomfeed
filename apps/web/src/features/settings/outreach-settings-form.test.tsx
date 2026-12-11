import { OutreachSettings } from '@gomfeed/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ACCOUNT_ID } from '@/test/fixtures/accounts';
import { TEAMMATE } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { chooseOption } from '@/test/select';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { OutreachSettingsForm } from './outreach-settings-form';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const NEVER_ACCEPTED = OutreachSettings.parse({
  activeHours: [8, 22],
  autoPost: { enabled: false, threshold: 0.85, accounts: [] },
  tosAcceptedBy: null,
  tosAcceptedAt: null,
  updatedAt: null,
});

/** The full workspace whose outreach settings were never saved; a save is accepted by a teammate's record. */
function neverAccepted() {
  const base = createFakeFetcher();
  return vi.fn<HubFetcher>(async (path, init) => {
    if (!path.endsWith('/settings/outreach')) return base(path, init);
    if (init?.method !== 'PUT') return Response.json(NEVER_ACCEPTED);
    const input = JSON.parse(String(init.body));
    const at = new Date().toISOString();
    return Response.json({ activeHours: input.activeHours, autoPost: input.autoPost, tosAcceptedBy: TEAMMATE, tosAcceptedAt: at, updatedAt: at });
  });
}

const autoPostBox = () => screen.getByRole('checkbox', { name: 'Tự duyệt và đăng cho khách điểm cao' });
const isDisabled = (el: HTMLElement) => el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');

describe('OutreachSettingsForm', () => {
  it('keeps auto-post locked until the risk is accepted, then sends the acceptance with the save', async () => {
    const user = userEvent.setup();
    const fetcher = neverAccepted();
    renderWithApp(<OutreachSettingsForm ws={WS} />, { fetcher });

    const tos = await screen.findByRole('checkbox', { name: /Tôi hiểu và chấp nhận rủi ro/ });
    expect(isDisabled(autoPostBox())).toBe(true);
    expect(screen.getByRole('button', { name: 'Lưu cài đặt' }).matches(':disabled')).toBe(true);
    await user.click(tos);
    expect(isDisabled(autoPostBox())).toBe(false);
    await user.click(autoPostBox());
    const threshold = screen.getByRole('spinbutton', { name: 'Điểm tối thiểu để tự đăng (%)' });
    await user.clear(threshold);
    await user.type(threshold, '90');
    await chooseOption(user, screen.getByRole('combobox', { name: 'Tài khoản tự đăng cho facebook' }), 'sales-01 — Facebook bán hàng');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt tiếp cận'));
    const put = fetcher.mock.calls.find(([path, init]) => path.endsWith('/settings/outreach') && init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ activeHours: [8, 22], autoPost: { enabled: true, threshold: 0.9, accounts: [ACCOUNT_ID.facebookSales] }, acceptTos: true });
    await waitFor(() => expect(screen.getByTestId('tos-accepted').textContent).toMatch(/^Lê Quốc Huy đã chấp nhận rủi ro/));
  });

  it('unticking the risk turns auto-post back off', async () => {
    const user = userEvent.setup();
    renderWithApp(<OutreachSettingsForm ws={WS} />, { fetcher: neverAccepted() });
    const tos = await screen.findByRole('checkbox', { name: /Tôi hiểu và chấp nhận rủi ro/ });
    await user.click(tos);
    await user.click(autoPostBox());
    await user.click(tos);
    expect(autoPostBox().getAttribute('aria-checked')).toBe('false');
    expect(isDisabled(autoPostBox())).toBe(true);
  });

  it('says who accepted the risk and refuses equal posting hours', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<OutreachSettingsForm ws={WS} />, { fetcher });
    await waitFor(() => expect(screen.getByTestId('tos-accepted').textContent).toMatch(/^Bạn đã chấp nhận rủi ro/));
    await chooseOption(user, screen.getByRole('combobox', { name: 'Đến' }), '08:00');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    expect(await screen.findByText('Giờ bắt đầu và kết thúc phải khác nhau')).toBeTruthy();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('is read only for a role without lead:configure', async () => {
    renderWithApp(<OutreachSettingsForm ws={WS} />, { fetcher: neverAccepted(), ...withPermissions(['workspace:read', 'lead:read']) });
    expect(await screen.findByText('Chỉ chủ sở hữu và quản trị viên được đổi cài đặt tiếp cận.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lưu cài đặt' })).toBeNull();
    expect(isDisabled(autoPostBox())).toBe(true);
  });
});
