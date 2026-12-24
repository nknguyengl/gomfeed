import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher, TEST_READ_JOB_ID } from '@/test/fake-fetcher';
import { ACCOUNT_ID, ACCOUNT_LIST } from '@/test/fixtures/accounts';
import { AGENT_ID } from '@/test/fixtures/agents';
import { ahead } from '@/test/fixtures/workspace';
import { MEMBER_ROWS, TEAMMATE_NAME } from '@/test/fixtures/members';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { chooseOption } from '@/test/select';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { AccountsHeaderAction, AccountsScreen } from './accounts-screen';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const VIEWER = withPermissions(['workspace:read']);
const TABLE = 'Danh sách tài khoản';
const Screen = () => (
  <>
    <AccountsHeaderAction />
    <AccountsScreen ws={WS} />
  </>
);

const rowOf = (handle: string) => {
  const row = screen.getByText(handle).closest('tr');
  if (!row) throw new Error(`no row for ${handle}`);
  return within(row);
};

/** The body of the last call to `path` with `method`, parsed. */
function bodyOf(fetcher: ReturnType<typeof vi.fn<HubFetcher>>, method: string, path: string): unknown {
  const call = fetcher.mock.calls.findLast(([p, init]) => p.endsWith(path) && init?.method === method);
  if (!call) throw new Error(`no ${method} ${path}`);
  return JSON.parse(String(call[1]?.body));
}

/** The query of the last page read of the accounts table. */
function lastTableRead(fetcher: ReturnType<typeof vi.fn<HubFetcher>>): Record<string, string> {
  const reads = fetcher.mock.calls.map(([path]) => path).filter((path) => path.split('?')[0]!.endsWith('/accounts') && path.includes('?'));
  return Object.fromEntries(new URLSearchParams(reads.at(-1)?.split('?')[1]));
}

const recording = (base: HubFetcher = createFakeFetcher()) => vi.fn<HubFetcher>(base);

describe('AccountsScreen', () => {
  it('lists every account with where it runs, its limits, health and who may post', async () => {
    renderWithApp(<Screen />);
    const table = await findLoadedTable(TABLE);
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(ACCOUNT_LIST.items.length);

    const sales = rowOf('sales-01');
    expect(sales.getByText('Facebook bán hàng')).toBeTruthy();
    expect(sales.getByText('30 lượt/ngày, 07:00–23:00')).toBeTruthy();
    expect(sales.getByText('Cần đăng nhập lại mạng xã hội').getAttribute('title')).toBe('Mạng xã hội đã đăng xuất tài khoản này trên máy chạy Gomfeed. Mở ứng dụng Gomfeed trên máy đó, đăng nhập lại rồi chạy lại.');
    await waitFor(() => expect(rowOf('sales-01').getByText(new RegExp(TEAMMATE_NAME))).toBeTruthy());

    const x = rowOf('northside_ops');
    expect(x.getByText(/^Khóa tới/)).toBeTruthy();
    expect(x.getByText('1 lần bị yêu cầu xác minh')).toBeTruthy();
    expect(x.getByText('48 lượt/ngày, mọi giờ')).toBeTruthy();
    expect(rowOf('gomfeed_scout').getByText('Chưa ai')).toBeTruthy();
  });

  it('shows the add, edit and row actions only to a member who manages accounts', async () => {
    renderWithApp(<Screen />, VIEWER);
    await findLoadedTable(TABLE);
    expect(screen.queryByRole('button', { name: 'Thêm tài khoản' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Sửa / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Thao tác khác/ })).toBeNull();
  });

  it('tells an account that waits for its machine to rest from a locked one', async () => {
    const base = createFakeFetcher();
    const fetcher: HubFetcher = async (path, init) => {
      const res = await base(path, init);
      if (init?.method === 'POST' || !path.split('?')[0]!.endsWith('/accounts')) return res;
      const page = (await res.json()) as typeof ACCOUNT_LIST;
      return Response.json({ ...page, items: page.items.map((a) => (a.assignment?.hostname === 'mac-mini-01' ? { ...a, assignment: { ...a.assignment, restsUntil: ahead(60) } } : a)) });
    };
    renderWithApp(<Screen />, { fetcher });
    await findLoadedTable(TABLE);
    expect(rowOf('gomfeed_scout').getByText(/^Máy nghỉ tới/)).toBeTruthy();
    // A lock is the account's own problem to solve, so it is the one shown.
    const x = rowOf('northside_ops');
    expect(x.getByText(/^Khóa tới/)).toBeTruthy();
    expect(x.queryByText(/^Máy nghỉ tới/)).toBeNull();
  });

  it('offers Unlock only on the locked account and unlocks it', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await findLoadedTable(TABLE);
    expect(screen.getAllByRole('button', { name: /^Mở khóa/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Mở khóa northside_ops' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã mở khóa northside_ops'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/accounts/${ACCOUNT_ID.xOps}/unlock`) && init?.method === 'POST')).toBe(true);
  });

  it('adds an account with the platform, handle and read limits', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Thêm tài khoản' }));
    const sheet = within(await screen.findByRole('dialog'));
    await chooseOption(user, 'Nền tảng', 'Reddit');
    await user.type(sheet.getByRole('textbox', { name: 'Tên đăng nhập' }), 'new_scout');
    const cap = sheet.getByRole('textbox', { name: 'Lượt đọc mỗi ngày' });
    await user.clear(cap);
    await user.type(cap, '12');
    await user.click(sheet.getByRole('button', { name: 'Thêm tài khoản' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thêm new_scout'));
    expect(bodyOf(fetcher, 'POST', '/accounts')).toEqual({ platform: 'reddit', handle: 'new_scout', readLimits: { dailyRunCap: 12, activeHours: null } });
  });

  it('moves an untouched daily cap to the default of the platform chosen, never a typed one', async () => {
    const user = userEvent.setup();
    renderWithApp(<Screen />);
    await user.click(await screen.findByRole('button', { name: 'Thêm tài khoản' }));
    const sheet = within(await screen.findByRole('dialog'));
    const cap = () => (sheet.getByRole('textbox', { name: 'Lượt đọc mỗi ngày' }) as HTMLInputElement).value;
    await chooseOption(user, 'Nền tảng', 'TikTok');
    expect(cap()).toBe('10');
    await chooseOption(user, 'Nền tảng', 'Reddit');
    expect(cap()).toBe('30');
    await user.clear(sheet.getByRole('textbox', { name: 'Lượt đọc mỗi ngày' }));
    await user.type(sheet.getByRole('textbox', { name: 'Lượt đọc mỗi ngày' }), '12');
    await chooseOption(user, 'Nền tảng', 'TikTok');
    expect(cap()).toBe('12');
  });

  it('refuses a handle left empty and a run cap out of range before sending', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher, searchParams: '?new=true' });
    const sheet = within(await screen.findByRole('dialog'));
    const cap = sheet.getByRole('textbox', { name: 'Lượt đọc mỗi ngày' });
    await user.clear(cap);
    await user.type(cap, '0');
    await user.click(sheet.getByRole('button', { name: 'Thêm tài khoản' }));
    expect(sheet.getByText('Bắt buộc')).toBeTruthy();
    expect(sheet.getByText('Ít nhất 1')).toBeTruthy();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('edits only the read limits that changed', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Sửa sales-01' }));
    const sheet = within(await screen.findByRole('dialog'));
    expect((sheet.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(sheet.getByRole('checkbox', { name: 'Cả ngày' }));
    await user.click(sheet.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu sales-01'));
    expect(bodyOf(fetcher, 'PATCH', `/accounts/${ACCOUNT_ID.facebookSales}`)).toEqual({ readLimits: { dailyRunCap: 30, activeHours: null } });
  });

  it('says when the active hours run past midnight', async () => {
    const user = userEvent.setup();
    renderWithApp(<Screen />, { searchParams: `?account=${ACCOUNT_ID.instagramStudio}` });
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.queryByTestId('overnight-hint')).toBeNull();
    await chooseOption(user, 'Đến', '06:00');
    expect(sheet.getByTestId('overnight-hint').textContent).toBe('Chạy qua nửa đêm: từ 08:00 đến 06:00 hôm sau.');
  });

  it('saves who may post with an account as each box is ticked', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher, searchParams: `?account=${ACCOUNT_ID.redditMain}` });
    const sheet = within(await screen.findByRole('dialog'));
    const teammate = MEMBER_ROWS.members.find((m) => m.user.name === TEAMMATE_NAME);
    if (!teammate) throw new Error('the teammate');
    await user.click(await sheet.findByRole('checkbox', { name: `${TEAMMATE_NAME} được đăng bằng gomfeed_scout` }));
    await waitFor(() =>
      expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/accounts/${ACCOUNT_ID.redditMain}/grants/${teammate.id}`) && init?.method === 'PUT')).toBe(true),
    );
  });

  it('deletes an account after a confirmation', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Thao tác khác với gomfeed_scout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Xóa gomfeed_scout' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Xóa tài khoản' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã xóa gomfeed_scout'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/accounts/${ACCOUNT_ID.redditMain}`) && init?.method === 'DELETE')).toBe(true);
  });

  it('queues a test read of the chosen feed and points at the Agents page', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Thao tác khác với northside_ops' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đọc thử bằng northside_ops' }));
    const dialog = within(await screen.findByRole('dialog'));
    await chooseOption(user, 'Bảng tin nào', 'Đang theo dõi');
    await user.click(dialog.getByRole('button', { name: 'Đọc thử' }));

    const status = await dialog.findByRole('status');
    expect(status.textContent).toContain('Đã gửi lệnh đọc thử.');
    // The job id means nothing to a seller.
    expect(status.textContent).not.toContain(TEST_READ_JOB_ID.slice(0, 8));
    expect(dialog.getByRole('link', { name: 'Xem ở trang Agent' }).getAttribute('href')).toBe(`/w/${WS}/agents`);
    expect(bodyOf(fetcher, 'POST', `/accounts/${ACCOUNT_ID.xOps}/test-read`)).toEqual({ feed: { source: 'x.feed', type: 'following' }, limit: 20 });
  });

  it('needs a group before a Facebook group read is queued', async () => {
    const user = userEvent.setup();
    renderWithApp(<Screen />);
    await user.click(await screen.findByRole('button', { name: 'Thao tác khác với sales-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đọc thử bằng sales-01' }));
    const dialog = within(await screen.findByRole('dialog'));
    const submit = dialog.getByRole('button', { name: 'Đọc thử' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Link hoặc tên nhóm' }), 'saigonsellers');
    expect(submit.disabled).toBe(false);
  });

  it('reads the group from a pasted group link', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Thao tác khác với sales-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đọc thử bằng sales-01' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Link hoặc tên nhóm' }), 'https://m.facebook.com/groups/saigonsellers/?ref=share');
    await user.click(dialog.getByRole('button', { name: 'Đọc thử' }));
    await dialog.findByRole('status');
    expect(bodyOf(fetcher, 'POST', `/accounts/${ACCOUNT_ID.facebookSales}/test-read`)).toEqual({
      feed: { source: 'facebook.group', group: 'saigonsellers' },
      limit: 20,
    });
  });

  it('offers no checkboxes to a member who cannot manage accounts', async () => {
    renderWithApp(<Screen />, VIEWER);
    await findLoadedTable(TABLE);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('assigns the checked accounts to one agent and lists the ones the hub skipped', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('checkbox', { name: 'Chọn sales-01' }));
    await user.click(screen.getByRole('checkbox', { name: 'Chọn tuyen-dung-td' }));
    const bar = screen.getByRole('region', { name: 'Đã chọn 2 trên trang này' });
    await user.click(within(bar).getByRole('button', { name: 'Gán máy' }));

    const dialog = await screen.findByRole('dialog', { name: 'Gán 2 tài khoản cho máy' });
    expect(dialog.textContent).toContain('Gomfeed tự chọn hồ sơ trình duyệt còn trống');
    const confirm = within(dialog).getByRole('button', { name: 'Gán' });
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
    await user.click(confirm);

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã gán 1 tài khoản'));
    expect(bodyOf(fetcher, 'POST', '/accounts/assignments')).toEqual({
      accountIds: [ACCOUNT_ID.facebookSales, ACCOUNT_ID.facebookHiring],
      agentId: AGENT_ID.macMini1,
    });
    const skipped = await screen.findByRole('list', { name: '1 tài khoản chưa được gán' });
    expect(skipped.textContent).toContain('sales-01');
    expect(skipped.textContent).toContain('đã ở máy này');
    // The selection did its job.
    expect(screen.queryByRole('region', { name: /^Đã chọn/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('clears the selection without assigning anything', async () => {
    const user = userEvent.setup();
    renderWithApp(<Screen />);
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('checkbox', { name: 'Chọn tất cả' }));
    expect(screen.getByRole('region', { name: `Đã chọn ${ACCOUNT_LIST.items.length} trên trang này` })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Bỏ chọn' }));
    expect(screen.queryByRole('region', { name: /^Đã chọn/ })).toBeNull();
  });

  it('sends the page, sort, filters and search the URL holds', async () => {
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher, searchParams: '?perPage=10&sort=handle.desc&platform=x,facebook&health=locked&assigned=true&q=ops' });
    await findLoadedTable(TABLE);
    expect(lastTableRead(fetcher)).toEqual({ page: '1', perPage: '10', sort: 'handle.desc', platform: 'facebook,x', health: 'locked', assigned: 'true', q: 'ops' });
  });

  it('says when no account matches the filters', async () => {
    renderWithApp(<Screen />, { searchParams: '?q=khong-co' });
    await findLoadedTable(TABLE);
    expect(screen.getByText('Không có tài khoản nào khớp bộ lọc.')).toBeTruthy();
  });

  it('checks rows on the page only, and starts the next page with none', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = recording();
    renderWithApp(<Screen />, { fetcher, onUrlUpdate, searchParams: '?perPage=2' });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('checkbox', { name: 'Chọn sales-01' }));
    expect(screen.getByRole('region', { name: 'Đã chọn 1 trên trang này' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Đến trang sau' }));
    await waitFor(() => expect(lastTableRead(fetcher).page).toBe('2'));
    await screen.findByText('gomfeed_scout');
    expect(screen.queryByRole('region', { name: /^Đã chọn/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Đến trang trước' }));
    expect(await screen.findByText('sales-01')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Chọn sales-01' }) as HTMLButtonElement).getAttribute('aria-checked')).toBe('false');
  });

  it('counts only the checked accounts a refresh still lists', async () => {
    const user = userEvent.setup();
    let deleted = false;
    const fetcher = recording(async (path, init) => {
      if (init?.method === 'DELETE' && path.endsWith(`/accounts/${ACCOUNT_ID.facebookSales}`)) deleted = true;
      const answer = await createFakeFetcher()(path, init);
      if (!deleted || (init?.method ?? 'GET') !== 'GET' || !path.split('?')[0]!.endsWith('/accounts') || !path.includes('?')) return answer;
      const page = (await answer.json()) as { items: { id: string }[]; total: number };
      return Response.json({ ...page, items: page.items.filter((account) => account.id !== ACCOUNT_ID.facebookSales), total: page.total - 1 });
    });
    renderWithApp(<Screen />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('checkbox', { name: 'Chọn sales-01' }));
    await user.click(screen.getByRole('checkbox', { name: 'Chọn tuyen-dung-td' }));
    expect(screen.getByRole('region', { name: 'Đã chọn 2 trên trang này' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Thao tác khác với sales-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Xóa sales-01' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Xóa tài khoản' }));
    await waitFor(() => expect(screen.queryByText('sales-01')).toBeNull());
    expect(screen.getByRole('region', { name: 'Đã chọn 1 trên trang này' })).toBeTruthy();
  });

  it('does not count the account open in the drawer as checked', async () => {
    renderWithApp(<Screen />, { searchParams: `?account=${ACCOUNT_ID.facebookSales}` });
    await screen.findByRole('dialog');
    // The drawer is modal, so the table behind it is out of the accessibility tree.
    await waitFor(() => expect(document.querySelector('tr[aria-current="true"]')?.textContent).toContain('sales-01'));
    expect(screen.queryByRole('region', { name: /^Đã chọn/ })).toBeNull();
  });
});
