import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { DELETED_WORKSPACE_ID, SYSTEM_WORKSPACES } from '@/test/fixtures/system';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { WorkspaceDetail } from './workspace-detail';
import { WorkspacesScreen } from './workspaces-screen';

const table = () => screen.getByRole('table', { name: 'Không gian làm việc' });
const rows = () => within(table()).getAllByRole('row').slice(1);
const calls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>, prefix: string) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.startsWith(prefix));
const lastParams = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(calls(fetcher, '/system/workspaces?').at(-1)?.split('?')[1]);

describe('WorkspacesScreen', () => {
  it('lists every workspace, each linked to its page, a deleted one marked', async () => {
    renderWithApp(<WorkspacesScreen />);
    await waitFor(() => expect(rows()).toHaveLength(SYSTEM_WORKSPACES.length));
    const link = within(table()).getByRole('link', { name: 'Nhà Đất Thủ Đức' });
    expect(link.getAttribute('href')).toBe(`/admin/workspaces/${TEST_WORKSPACE_ID}`);
    const deleted = rows().find((row) => within(row).queryByText('Nội thất Gỗ Việt'))!;
    expect(within(deleted).getByText('Đã xóa')).toBeTruthy();
  });

  it('asks the hub for the filters in the URL', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<WorkspacesScreen />, { fetcher, searchParams: '?state=deleted&q=go' });
    await waitFor(() => expect(rows()).toHaveLength(1));
    const params = lastParams(fetcher);
    expect(params.get('state')).toBe('deleted');
    expect(params.get('q')).toBe('go');
  });
});

describe('WorkspaceDetail', () => {
  it('reads the workspace once and shows its usage', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<WorkspaceDetail id={TEST_WORKSPACE_ID} />, { fetcher });
    expect(await screen.findByText('nha-dat-thu-duc')).toBeTruthy();
    expect(screen.getByText('4.200')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xem nhật ký' }).getAttribute('href')).toBe(`/admin/audit?workspace=${TEST_WORKSPACE_ID}`);
    expect(calls(fetcher, `/system/workspaces/${TEST_WORKSPACE_ID}`)).toHaveLength(1);
  });

  it('shows how the workspace runs: last 7 days, failing sources with their params, agents, accounts', async () => {
    renderWithApp(<WorkspaceDetail id={TEST_WORKSPACE_ID} />);
    expect(await screen.findByText('12 nguồn · 10 đang bật · 1 đang lỗi')).toBeTruthy();
    expect(screen.getByText('340')).toBeTruthy();

    const failing = within(screen.getByRole('table', { name: 'Nguồn đang lỗi' })).getAllByRole('row').slice(1);
    expect(failing).toHaveLength(1);
    expect(within(failing[0]!).getByText(/thuephanmem\.demo/)).toBeTruthy();
    expect(within(failing[0]!).getByText('3 lần liên tiếp')).toBeTruthy();
    expect(within(failing[0]!).getByText('CHECKPOINT')).toBeTruthy();

    const pool = within(screen.getByText('Bài từ nguồn hệ thống').closest<HTMLElement>('[data-slot="card"]')!);
    expect(pool.getByText('Có')).toBeTruthy();
    expect(pool.getByText('1')).toBeTruthy();

    const agents = within(screen.getByRole('table', { name: 'Agent' })).getAllByRole('row').slice(1);
    expect(within(agents.find((row) => within(row).queryByText('mac-mini-van-phong'))!).getByText('Mất kết nối')).toBeTruthy();
    expect(within(agents.find((row) => within(row).queryByText('laptop-sale'))!).getByText('Trực tuyến')).toBeTruthy();

    const accounts = within(screen.getByRole('table', { name: 'Tài khoản mạng xã hội' })).getAllByRole('row').slice(1);
    const locked = accounts.find((row) => within(row).queryByText(/nguyen\.sale/))!;
    expect(within(locked).getByText(/^Khóa tới/)).toBeTruthy();
    expect(within(locked).getByText('2 lần checkpoint')).toBeTruthy();
    expect(within(locked).getByText('7/40')).toBeTruthy();
    expect(within(accounts.find((row) => within(row).queryByText(/gomfeed\.dev/))!).getByText('Chưa gán')).toBeTruthy();
  });

  it('says what is missing when a workspace has no sources failing, agents or accounts', async () => {
    renderWithApp(<WorkspaceDetail id={DELETED_WORKSPACE_ID} />);
    expect(await screen.findByText('Không có nguồn nào đang lỗi.')).toBeTruthy();
    expect(screen.getByText('Chưa có agent.')).toBeTruthy();
    expect(screen.getByText('Chưa có tài khoản.')).toBeTruthy();
  });

  it('says when the purge is due for a deleted workspace', async () => {
    renderWithApp(<WorkspaceDetail id={DELETED_WORKSPACE_ID} />);
    expect(await screen.findByText(/^Xóa hẳn sau/)).toBeTruthy();
  });

  it('has no page for a workspace the hub does not know', async () => {
    renderWithApp(<WorkspaceDetail id="3a000000-0000-4000-8000-0000000000ff" />);
    expect(await screen.findByRole('heading', { name: /Không tìm thấy/ })).toBeTruthy();
  });
});
