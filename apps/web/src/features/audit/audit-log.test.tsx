import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { AUDIT_ENTRIES } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { AuditLog } from './audit-log';

const WS = TEST_WORKSPACE_ID;
const table = () => screen.getByRole('table', { name: 'Nhật ký hoạt động' });
const rows = () => within(table()).getAllByRole('row').slice(1);
const auditCalls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.includes('/audit?'));
const lastAuditCall = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(auditCalls(fetcher).at(-1)?.split('?')[1]);
const lastUrl = (onUrlUpdate: ReturnType<typeof vi.fn<(event: UrlUpdateEvent) => void>>) => new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
const columnFilter = (name: string | RegExp) => screen.getAllByRole('button', { name }).find((button) => !button.closest('thead'))!;

async function loaded() {
  await waitFor(() => expect(table().getAttribute('aria-busy')).toBeNull());
}

describe('AuditLog', () => {
  it('lists the entries newest first as sentences, with who did it, on what, and the details', async () => {
    renderWithApp(<AuditLog ws={WS} />);
    await loaded();
    expect(rows().map((row) => row.querySelectorAll('td')[1]!.textContent)).toEqual([
      'Đổi vai trò thành viên',
      'Đổi tên hoặc múi giờ của không gian làm việc',
      'Thu hồi quyền của máy',
      'Một thay đổi khác trong không gian làm việc',
      'Mời thành viên',
      'Tạo không gian làm việc',
    ]);
    const [roleChange, settings, revoked, unknown, invited, created] = rows();
    expect(within(roleChange!).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(roleChange!).getByText('Lê Quốc Huy')).toBeTruthy();
    expect(within(roleChange!).getByText('Từ Chỉ xem thành Nhân viên')).toBeTruthy();
    expect(within(settings!).getByText('Không gian làm việc này')).toBeTruthy();
    expect(within(settings!).getByText('Múi giờ: Asia/Bangkok → Asia/Ho_Chi_Minh')).toBeTruthy();
    expect(within(revoked!).getByText('Máy đã gỡ')).toBeTruthy();
    expect(within(invited!).getByText('mai@example.com')).toBeTruthy();
    expect(within(invited!).getByText('Vai trò: Chỉ xem')).toBeTruthy();
    expect(within(created!).getByText('Gomfeed')).toBeTruthy();
    // No id, verb or raw metadata reaches the page.
    rows().forEach((row, i) => {
      const entry = AUDIT_ENTRIES[i]!;
      expect(row.textContent).not.toContain(entry.action);
      if (entry.target) expect(row.textContent).not.toContain(entry.target);
      expect(row.textContent).not.toMatch(/[{}"]/);
    });
    expect(within(unknown!).getAllByText('—')).toHaveLength(2);
  });

  it('reads the first page from the hub and offers no pagination for a single page', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AuditLog ws={WS} />, { fetcher, searchParams: '?perPage=10' });
    await loaded();
    expect(AUDIT_ENTRIES.length).toBeGreaterThan(1);
    expect(lastAuditCall(fetcher).get('perPage')).toBe('10');
    expect(lastAuditCall(fetcher).get('page')).toBe('1');
    expect(lastAuditCall(fetcher).get('sort')).toBe('at.desc');
    expect(screen.queryByRole('button', { name: 'Mục cũ hơn' })).toBeNull();
    // One page only: the table shows no pagination to go anywhere with.
    expect(screen.queryByRole('button', { name: 'Đến trang sau' })).toBeNull();
  });

  it('asks the hub for the actions in the URL, an old one-action link included', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const { unmount } = renderWithApp(<AuditLog ws={WS} />, { fetcher, searchParams: '?action=member.invited' });
    await loaded();
    expect(rows()).toHaveLength(1);
    expect(auditCalls(fetcher).every((path) => path.includes('action=member.invited'))).toBe(true);
    expect(columnFilter(/^Việc đã làm/).textContent).toContain('Mời thành viên');
    unmount();

    renderWithApp(<AuditLog ws={WS} />, { fetcher, searchParams: '?action=inArray.member.invited,member.role_changed' });
    await waitFor(() => expect(lastAuditCall(fetcher).get('action')).toBe('member.invited,member.role_changed'));
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('ignores an action in the URL that is not a dotted verb', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AuditLog ws={WS} />, { fetcher, searchParams: '?action=DROP%20TABLE' });
    await loaded();
    expect(rows()).toHaveLength(AUDIT_ENTRIES.length);
    expect(auditCalls(fetcher).some((path) => path.includes('action='))).toBe(false);
  });

  it('sends a range of days as instants of the app time zone', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AuditLog ws={WS} />, { fetcher, searchParams: '?at=isBetween.2026-12-01,2026-12-03' });
    await waitFor(() => expect(lastAuditCall(fetcher).get('from')).toBe('2026-11-30T17:00:00.000Z'));
    expect(lastAuditCall(fetcher).get('to')).toBe('2026-12-03T17:00:00.000Z');
  });

  it('chooses actions from the toolbar and starts again from page 1', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AuditLog ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=2&perPage=10' });
    await loaded();
    await user.click(columnFilter('Việc đã làm'));
    await user.click(await screen.findByRole('option', { name: 'Tạo không gian làm việc' }));
    await waitFor(() => expect(lastUrl(onUrlUpdate).get('action')).toBe('workspace.created'));
    expect(lastUrl(onUrlUpdate).has('page')).toBe(false);
    await waitFor(() => expect(lastAuditCall(fetcher).get('action')).toBe('workspace.created'));
  });

  it('sorts by time on the hub', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AuditLog ws={WS} />, { fetcher });
    await loaded();
    await user.click(within(table()).getByRole('button', { name: 'Thời điểm' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Tăng dần' }));
    await waitFor(() => expect(lastAuditCall(fetcher).get('sort')).toBe('at.asc'));
    await waitFor(() => expect(within(rows()[0]!).getByText('Tạo không gian làm việc')).toBeTruthy());
  });

  it('says when nothing matches the filters, and when nothing is recorded', async () => {
    const { unmount } = renderWithApp(<AuditLog ws={WS} />, { searchParams: '?action=member.removed' });
    expect((await screen.findByText('Không có mục nào khớp bộ lọc.')).getAttribute('role')).toBe('status');
    unmount();
    renderWithApp(<AuditLog ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect((await screen.findByText('Chưa có gì được ghi.')).getAttribute('role')).toBe('status');
  });
});
