import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ACCOUNT_ID } from '@/test/fixtures/accounts';
import { TEAMMATE_NAME } from '@/test/fixtures/members';
import { OUTREACH_POSTS } from '@/test/fixtures/outreach';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { OutreachHistory } from './outreach-history';

const WS = TEST_WORKSPACE_ID;
const table = () => screen.getByRole('table', { name: 'Lịch sử đăng' });
const rows = () => within(table()).getAllByRole('row').slice(1);
const outreachCalls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.includes('/outreach?'));
const lastOutreachCall = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(outreachCalls(fetcher).at(-1)?.split('?')[1]);
const lastUrl = (onUrlUpdate: ReturnType<typeof vi.fn<(event: UrlUpdateEvent) => void>>) => new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
const columnFilter = (name: string | RegExp) => screen.getAllByRole('button', { name }).find((button) => !button.closest('thead'))!;

async function loaded() {
  await waitFor(() => expect(table().getAttribute('aria-busy')).toBeNull());
}

describe('OutreachHistory', () => {
  it('lists every posting attempt with its state, account, who approved it and its error', async () => {
    renderWithApp(<OutreachHistory ws={WS} />);
    await loaded();
    expect(rows()).toHaveLength(OUTREACH_POSTS.length);
    // One page: no paging in the foot.
    expect(screen.queryByRole('button', { name: 'Đến trang sau' })).toBeNull();

    const failed = OUTREACH_POSTS.find((post) => post.state === 'failed');
    if (!failed?.error) throw new Error('a failed attempt with an error');
    const failedRow = within(rows().find((row) => within(row).queryByTitle(new RegExp(failed.error!.code))) as HTMLElement);
    expect(failedRow.getByText('Thất bại')).toBeTruthy();
    expect(failedRow.queryByTitle(new RegExp(failed.error.message))).toBeNull();
    expect(failedRow.getByRole('link', { name: 'Khách tiềm năng' }).getAttribute('href')).toBe(`/w/${WS}/leads?lead=${failed.leadId}`);

    await waitFor(() => expect(screen.getByText(TEAMMATE_NAME)).toBeTruthy());
    expect(screen.getAllByText('bạn').length).toBeGreaterThan(0);
  });

  it('reads the attempts of the state and account in the URL', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<OutreachHistory ws={WS} />, { fetcher, searchParams: `?state=posted&accountId=${ACCOUNT_ID.threadsMain}` });
    await loaded();
    expect(rows()).toHaveLength(1);
    expect(lastOutreachCall(fetcher).get('state')).toBe('posted');
    expect(lastOutreachCall(fetcher).get('accountId')).toBe(ACCOUNT_ID.threadsMain);
  });

  it('filters by several states, from page 1, and says when nothing matches', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<OutreachHistory ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=2&perPage=10' });
    await loaded();
    await user.click(columnFilter('Trạng thái'));
    await user.click(await screen.findByRole('option', { name: 'Đã huỷ' }));
    await waitFor(() => expect(lastUrl(onUrlUpdate).get('state')).toBe('cancelled'));
    expect(lastUrl(onUrlUpdate).has('page')).toBe(false);
    expect(await screen.findByText('Không có lần đăng nào khớp bộ lọc.')).toBeTruthy();

    await user.click(await screen.findByRole('option', { name: 'Thất bại' }));
    await waitFor(() => expect(lastOutreachCall(fetcher).get('state')).toBe('cancelled,failed'));
  });

  it('sorts by when the attempt finished on the hub', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<OutreachHistory ws={WS} />, { fetcher });
    await loaded();
    expect(lastOutreachCall(fetcher).get('sort')).toBe('createdAt.desc');
    await user.click(within(table()).getByRole('button', { name: 'Xong' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Tăng dần' }));
    await waitFor(() => expect(lastOutreachCall(fetcher).get('sort')).toBe('finishedAt.asc'));
  });

  it('pages the history without moving the budgets table of the same page', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<OutreachHistory ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?perPage=1&budgets.page=3&budgets.perPage=10' });
    await loaded();
    expect(OUTREACH_POSTS.length).toBeGreaterThan(1);
    expect(rows()).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Đến trang sau' }));
    await waitFor(() => expect(lastOutreachCall(fetcher).get('page')).toBe('2'));
    const url = lastUrl(onUrlUpdate);
    expect(url.get('page')).toBe('2');
    expect(url.get('budgets.page')).toBe('3');
    expect(url.get('budgets.perPage')).toBe('10');
  });

  it('names an account the URL points at that no longer exists', async () => {
    renderWithApp(<OutreachHistory ws={WS} />, { searchParams: `?accountId=${ACCOUNT_ID.xOps.replace(/.$/, 'f')}` });
    await screen.findByText('Không có lần đăng nào khớp bộ lọc.');
    await waitFor(() => expect(columnFilter(/^Tài khoản/).textContent).toContain('Tài khoản đã xoá'));
  });

  it('says nothing was posted yet in an empty workspace', async () => {
    renderWithApp(<OutreachHistory ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa đăng bình luận nào.')).toBeTruthy();
  });
});
