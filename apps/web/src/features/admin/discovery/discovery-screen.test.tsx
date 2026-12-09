import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { PROPOSED_INDUSTRY_ID } from '@/test/fixtures/system';
import { INDUSTRY } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { chooseFilter, chooseOption } from '@/test/select';
import { hubFail, hubJson, systemWriteFetcher } from '@/test/system-writes';

import { DiscoveryScreen } from './discovery-screen';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const candidates = () => screen.getByRole('table', { name: 'Ứng viên nhóm' });
const candidateRows = () => within(candidates()).getAllByRole('row').slice(1);
const searchRows = () => within(screen.getByRole('table', { name: 'Lượt tìm nhóm' })).getAllByRole('row').slice(1);
const paths = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>, prefix: string) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.startsWith(prefix));

describe('DiscoveryScreen', () => {
  it('lists the groups found with their link, state and score per industry, and the searches', async () => {
    renderWithApp(<DiscoveryScreen />);
    await waitFor(() => expect(candidateRows()).toHaveLength(3));

    const probed = candidateRows().find((row) => within(row).queryByText('Thuê làm phần mềm, web, app'))!;
    expect(within(probed).getByRole('link', { name: 'https://www.facebook.com/groups/thuephanmem.demo' }).getAttribute('target')).toBe('_blank');
    expect(within(probed).getByText('Đã đọc thử')).toBeTruthy();
    expect(within(probed).getByText('Nhận')).toBeTruthy();
    expect(within(probed).getByText('Loại')).toBeTruthy();
    expect(within(probed).getByText(/6\/20 bài hỏi mua/, { selector: 'span.text-xs' })).toBeTruthy();

    const unreadable = candidateRows().find((row) => within(row).queryByText('Không đọc được'))!;
    expect(within(unreadable).getByText('Chưa có tên')).toBeTruthy();
    expect(within(unreadable).getByText('Chưa chấm')).toBeTruthy();

    await waitFor(() => expect(searchRows()).toHaveLength(3));
    const failed = searchRows().find((row) => within(row).queryByText('hội tìm đội làm app'))!;
    expect(within(failed).getByText('Lỗi')).toBeTruthy();
    expect(within(failed).getByText('RATE_LIMITED')).toBeTruthy();
  });

  it('asks the hub for the filters in the URL, and narrows the searches to the industry', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<DiscoveryScreen />, { fetcher, searchParams: `?industryId=${PROPOSED_INDUSTRY_ID}&state=probed` });
    await waitFor(() => expect(candidateRows()).toHaveLength(1));
    const params = new URLSearchParams(paths(fetcher, '/system/group-discovery?').at(-1)!.split('?')[1]);
    expect(params.get('industryId')).toBe(PROPOSED_INDUSTRY_ID);
    expect(params.get('state')).toBe('probed');

    await waitFor(() => expect(searchRows()).toHaveLength(1));
    expect(paths(fetcher, '/system/group-discovery/searches').at(-1)).toBe(`/system/group-discovery/searches?industryId=${PROPOSED_INDUSTRY_ID}`);
  });

  it('filters by state from the toolbar', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<DiscoveryScreen />, { fetcher });
    await waitFor(() => expect(candidateRows()).toHaveLength(3));
    await chooseFilter(user, 'Trạng thái', 'Chờ đọc thử');
    await waitFor(() => expect(candidateRows()).toHaveLength(1));
    expect(within(candidates()).getByText('Freelancer IT Việt Nam')).toBeTruthy();
  });

  it('says so when no group matches the filters', async () => {
    renderWithApp(<DiscoveryScreen />, { searchParams: '?state=duplicate' });
    expect(await screen.findByText('Không có nhóm nào khớp bộ lọc.')).toBeTruthy();
  });
});

describe('RequestSearchButton', () => {
  const requested = { industryId: INDUSTRY.id, industry: INDUSTRY.nameVi, requestedAt: '2026-12-04T07:00:00.000Z' };

  async function openRequest(fetcher: HubFetcher, searchParams = '') {
    const user = userEvent.setup();
    renderWithApp(<DiscoveryScreen />, { fetcher, searchParams });
    await waitFor(() => expect(candidateRows().length).toBeGreaterThan(0));
    await user.click(screen.getByRole('button', { name: 'Yêu cầu tìm' }));
    return { user, dialog: within(await screen.findByRole('alertdialog')) };
  }

  async function confirm(user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof within>) {
    await user.type(dialog.getByLabelText('Lý do'), 'ngành mới');
    await user.click(dialog.getByRole('button', { name: 'Gửi yêu cầu' }));
  }

  it('waits for an industry, then sends it with the reason', async () => {
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, requested));
    const { user, dialog } = await openRequest(fetcher);
    expect(dialog.getByRole('button', { name: 'Gửi yêu cầu' })).toHaveProperty('disabled', true);

    await chooseOption(user, dialog.getByRole('combobox', { name: 'Ngành' }), INDUSTRY.nameVi);
    await confirm(user, dialog);

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^Đã yêu cầu tìm nhóm cho ${INDUSTRY.nameVi} lúc`))));
    expect(writes).toEqual([{ method: 'POST', path: '/system/group-discovery/requests', body: { industryId: INDUSTRY.id, reason: 'ngành mới' } }]);
  });

  it('offers only the industries a workspace uses or that are priority', async () => {
    const base = createFakeFetcher();
    // Approved industries nobody is on yet: the finder refuses the one that is not priority.
    const fetcher: HubFetcher = async (path, init) => {
      const res = await base(path, init);
      if (!path.startsWith('/system/industries?')) return res;
      const page = (await res.json()) as { items: Record<string, unknown>[] };
      const unused = { ...page.items[0], id: '00000000-0000-4000-8000-0000000000aa', nameVi: 'Ngành chưa ai dùng', nameEn: 'Unused', workspaces: 0, priority: false };
      const warm = { ...unused, id: '00000000-0000-4000-8000-0000000000ab', nameVi: 'Ngành ưu tiên chưa ai dùng', nameEn: 'Warm', priority: true };
      return hubJson(200, { ...page, items: [...page.items, unused, warm] });
    };
    const { user, dialog } = await openRequest(fetcher);
    await user.click(dialog.getByRole('combobox', { name: 'Ngành' }));
    expect(await screen.findByRole('option', { name: INDUSTRY.nameVi })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Ngành ưu tiên chưa ai dùng' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Ngành chưa ai dùng' })).toBeNull();
  });

  it('starts on the industry the screen is filtered by', async () => {
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, requested));
    const { user, dialog } = await openRequest(fetcher, `?industryId=${INDUSTRY.id}`);
    await confirm(user, dialog);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body.industryId).toBe(INDUSTRY.id);
  });

  it('shows the hub refusing an industry no workspace uses, and keeps the dialog open', async () => {
    const message = `no workspace uses industry ${INDUSTRY.id} and it is not priority, so it is not searched`;
    const { fetcher } = systemWriteFetcher(() => hubFail(409, 'CONFLICT', message));
    const { user, dialog } = await openRequest(fetcher, `?industryId=${INDUSTRY.id}`);
    await confirm(user, dialog);
    expect(await dialog.findByText(message, { exact: false })).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('RequestSearchButton with Chạy ngay ticked', () => {
  const started = { industryId: INDUSTRY.id, industry: INDUSTRY.nameVi, startedAt: '2026-12-04T07:00:00.000Z' };

  async function openRun(fetcher: HubFetcher) {
    const user = userEvent.setup();
    renderWithApp(<DiscoveryScreen />, { fetcher, searchParams: `?industryId=${INDUSTRY.id}` });
    await waitFor(() => expect(candidateRows().length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Chạy ngay' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Yêu cầu tìm' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('checkbox', { name: 'Chạy ngay' }));
    await user.type(dialog.getByLabelText('Lý do'), 'thử Serper');
    await user.click(dialog.getByRole('button', { name: 'Chạy ngay' }));
    return dialog;
  }

  it('starts a run for the industry with the reason', async () => {
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(202, started));
    await openRun(fetcher);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^Đã bắt đầu tìm nhóm cho ${INDUSTRY.nameVi} lúc`))));
    expect(writes).toEqual([{ method: 'POST', path: '/system/group-discovery/runs', body: { industryId: INDUSTRY.id, reason: 'thử Serper' } }]);
  });

  it('shows the hub refusing while a run is in progress, and keeps the dialog open', async () => {
    const message = 'a group search run is in progress, try again when it is done';
    const { fetcher } = systemWriteFetcher(() => hubFail(409, 'CONFLICT', message));
    const dialog = await openRun(fetcher);
    expect(await dialog.findByText(message, { exact: false })).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });
});
