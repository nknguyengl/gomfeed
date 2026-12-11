import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ACCOUNT_ID } from '@/test/fixtures/accounts';
import { CUSTOM_LIMITS, OUTREACH_BUDGETS } from '@/test/fixtures/outreach';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { OutreachBudgets } from './outreach-budgets';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const recording = (base: HubFetcher = createFakeFetcher()) => vi.fn<HubFetcher>(base);

const rowOf = (handle: string) => {
  const row = screen.getByText(handle).closest('tr');
  if (!row) throw new Error(`no row for ${handle}`);
  return within(row);
};

function bodyOf(fetcher: ReturnType<typeof recording>, path: string): unknown {
  const call = fetcher.mock.calls.findLast(([p, init]) => p.endsWith(path) && init?.method === 'PUT');
  if (!call) throw new Error(`no PUT ${path}`);
  return JSON.parse(String(call[1]?.body));
}

const refuse: HubFetcher = (path, init) =>
  init?.method === 'PUT'
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }), { status: 403, headers: { 'content-type': 'application/json' } }))
    : createFakeFetcher()(path, init);

describe('OutreachBudgets', () => {
  it('shows each account with its limits, what it used, its next slot and why it may not post', async () => {
    renderWithApp(<OutreachBudgets ws={WS} />);
    const table = await findLoadedTable('Hạn mức đăng');
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(OUTREACH_BUDGETS.items.length);

    const sales = rowOf('sales-01');
    expect(sales.getByText('2/giờ · 8/ngày · cách nhau khoảng 15 phút')).toBeTruthy();
    expect(sales.getByText('mặc định')).toBeTruthy();
    expect(sales.getByTestId('budget-used').textContent).toBe('1/2 giờ qua4/8 hôm nay');
    expect(sales.getByText('Sẵn sàng')).toBeTruthy();

    const x = rowOf('northside_ops');
    expect(x.getByText('tùy chỉnh')).toBeTruthy();
    expect(x.getByText(/^Khóa đến/)).toBeTruthy();
    expect(x.getByText('Không tự đăng: bị khóa trong 7 ngày qua')).toBeTruthy();

    // During the ramp-up the account posts at half its limits.
    const threads = rowOf('studio.demo');
    expect(threads.getByTestId('budget-used').textContent).toBe('1/1 giờ qua3/6 hôm nay');
    expect(threads.getByText('Hết lượt đăng trong 24 giờ')).toBeTruthy();
    expect(threads.getByText(/^Nửa hạn mức đến/)).toBeTruthy();

    expect(rowOf('gomfeed_scout').getByText('Đã tắt nửa hạn mức cho tài khoản mới')).toBeTruthy();
  });

  it('turns the ramp-up off keeping the default limits', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('checkbox', { name: 'Tài khoản mới: nửa hạn mức cho sales-01' }));
    await waitFor(() => expect(bodyOf(fetcher, `/outreach/budgets/${ACCOUNT_ID.facebookSales}`)).toEqual({ limits: null, rampUp: false }));
  });

  it('keeps custom limits when the ramp-up changes', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('checkbox', { name: 'Tài khoản mới: nửa hạn mức cho northside_ops' }));
    await waitFor(() => expect(bodyOf(fetcher, `/outreach/budgets/${ACCOUNT_ID.xOps}`)).toEqual({ limits: CUSTOM_LIMITS, rampUp: false }));
  });

  it('says why the hub refused the change', async () => {
    const user = userEvent.setup();
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher: refuse });
    await user.click(await screen.findByRole('checkbox', { name: 'Tài khoản mới: nửa hạn mức cho sales-01' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('checks the limits before saving them, and saves the four numbers', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Sửa hạn mức của sales-01' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Hạn mức đăng của sales-01' }));
    expect(dialog.getByText('Mặc định của Facebook: 2/giờ · 8/ngày · cách nhau khoảng 15 phút.')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Khôi phục mặc định' })).toBeNull();

    const perHour = dialog.getByRole('textbox', { name: 'Mỗi giờ' });
    await user.clear(perHour);
    await user.type(perHour, '0');
    await user.click(dialog.getByRole('button', { name: 'Lưu hạn mức' }));
    expect(dialog.getByText('Từ 1 đến 50')).toBeTruthy();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);

    await user.clear(perHour);
    await user.type(perHour, '3');
    await user.click(dialog.getByRole('button', { name: 'Lưu hạn mức' }));
    await waitFor(() =>
      expect(bodyOf(fetcher, `/outreach/budgets/${ACCOUNT_ID.facebookSales}`)).toEqual({ limits: { perHour: 3, perDay: 8, minGapMinutes: 15, jitterMinutes: 10 } }),
    );
    expect(toast).toHaveBeenCalledWith('Đã lưu hạn mức của sales-01');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('restores the platform defaults of custom limits', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Sửa hạn mức của northside_ops' }));
    await user.click(await screen.findByRole('button', { name: 'Khôi phục mặc định' }));
    await waitFor(() => expect(bodyOf(fetcher, `/outreach/budgets/${ACCOUNT_ID.xOps}`)).toEqual({ limits: null }));
    expect(toast).toHaveBeenCalledWith('Đã khôi phục hạn mức mặc định của northside_ops');
  });

  it('shows the restore running on its own button while the save waits', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    // The restore request never answers, so it stays in flight.
    const fetcher = recording((path, init) => (init?.method === 'PUT' ? new Promise<Response>(() => {}) : base(path, init)));
    renderWithApp(<OutreachBudgets ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Sửa hạn mức của northside_ops' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Hạn mức đăng của northside_ops' }));
    await user.click(dialog.getByRole('button', { name: 'Khôi phục mặc định' }));
    const restore = dialog.getByRole('button', { name: 'Khôi phục mặc định' });
    await waitFor(() => expect(restore.getAttribute('aria-busy')).toBe('true'));
    expect(restore.getAttribute('aria-disabled')).toBe('true');
    const save = dialog.getByRole('button', { name: 'Lưu hạn mức' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.getAttribute('aria-busy')).toBeNull();
  });

  it('gives a member who does not manage accounts neither the switch nor the edit button', async () => {
    renderWithApp(<OutreachBudgets ws={WS} />, withPermissions(['workspace:read', 'lead:read']));
    await findLoadedTable('Hạn mức đăng');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Sửa hạn mức/ })).toBeNull();
  });
});
