import { SocialAccountId } from '@gomfeed/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACCOUNT_ID } from '@/test/fixtures/accounts';
import { renderWithApp } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';
import type { AccountAlert } from '@/providers/hub-events-provider';

const SALES = SocialAccountId.parse(ACCOUNT_ID.facebookSales);
const UNKNOWN_ACCOUNT = SocialAccountId.parse('0193a000-0000-7000-8000-0000000000c9');

const events = vi.hoisted(() => ({ alerts: [] as AccountAlert[], dismiss: vi.fn() }));
vi.mock('@/providers/hub-events-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/providers/hub-events-provider')>()),
  useHubEventsState: () => ({ status: 'live', alerts: events.alerts, dismiss: events.dismiss }),
}));

const { AccountAlerts } = await import('./account-alerts');

afterEach(() => {
  events.alerts = [];
  vi.clearAllMocks();
});

describe('AccountAlerts', () => {
  it('names the account, links to the accounts and dismisses one alert', async () => {
    events.alerts = [
      { accountId: SALES, alert: 'locked' },
      { accountId: UNKNOWN_ACCOUNT, alert: 'agent_offline' },
    ];
    const user = userEvent.setup();
    renderWithApp(<AccountAlerts />);
    const region = screen.getByRole('region', { name: 'Cảnh báo tài khoản' });
    expect(await within(region).findByText(/^Mạng xã hội đang yêu cầu xác minh sales-01 \(facebook\)\. Gomfeed đã hủy các bình luận chờ đăng/)).toBeTruthy();
    expect(within(region).getByText(/^Máy đăng bài cho một tài khoản đã mất kết nối 30 phút/)).toBeTruthy();
    expect(within(region).getAllByRole('link', { name: 'Tài khoản' })[0]?.getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/accounts`);
    await user.click(within(region).getAllByRole('button', { name: 'Ẩn' })[0]!);
    expect(events.dismiss).toHaveBeenCalledWith(events.alerts[0]);
  });

  it('says the whole computer rests, for the account that made it', async () => {
    events.alerts = [{ accountId: SALES, alert: 'agent_resting' }];
    renderWithApp(<AccountAlerts />);
    expect(await screen.findByText(/^Cả máy đang tạm nghỉ .* gần nhất là sales-01 \(facebook\)\. Bình luận đã duyệt của các tài khoản khác vẫn chờ/)).toBeTruthy();
  });

  it('shows nothing without alerts', () => {
    const { container } = renderWithApp(<AccountAlerts />);
    expect(container.textContent).toBe('');
  });

  it('shows nothing to a member who cannot manage the accounts', () => {
    events.alerts = [{ accountId: SALES, alert: 'locked' }];
    const permissions = ['workspace:read', 'lead:read'] as typeof TEST_WORKSPACE.permissions;
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, role: 'viewer' as const, permissions } : w)) };
    const { container } = renderWithApp(<AccountAlerts />, { me, workspace: { ...TEST_WORKSPACE, permissions } });
    expect(container.textContent).toBe('');
  });
});
