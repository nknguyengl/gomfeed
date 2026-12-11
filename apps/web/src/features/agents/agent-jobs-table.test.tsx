import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { AGENT_JOBS } from '@/test/fixtures/agent-jobs';
import { fixtureId, ID_PREFIX } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { AgentJobsTable } from './agent-jobs-table';

const WS = TEST_WORKSPACE_ID;
const table = () => screen.getByRole('table', { name: 'Danh sách việc' });
const rows = () => within(table()).getAllByRole('row').slice(1);
const jobCalls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.includes('/agent-jobs?'));
const lastJobCall = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(jobCalls(fetcher).at(-1)?.split('?')[1]);
const lastUrl = (onUrlUpdate: ReturnType<typeof vi.fn<(event: UrlUpdateEvent) => void>>) => new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
const columnFilter = (name: string | RegExp) => screen.getAllByRole('button', { name }).find((button) => !button.closest('thead'))!;

async function loaded() {
  await waitFor(() => expect(table().getAttribute('aria-busy')).toBeNull());
}

describe('AgentJobsTable', () => {
  it('lists the jobs with their agent, state and error, newest first', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher });
    await loaded();
    expect(rows()).toHaveLength(AGENT_JOBS.items.length);
    expect(lastJobCall(fetcher).get('sort')).toBe('createdAt.desc');
    const failed = rows().find((row) => row.textContent?.includes('Thất bại'));
    expect(failed?.textContent).toContain('Cần đăng nhập lại mạng xã hội');
    await waitFor(() => expect(rows().find((row) => row.textContent?.includes('Thất bại'))?.textContent).toContain('mac-mini-02'));
  });

  it('names a removed computer and Chrome\'s first profile in words, and shows no job id', async () => {
    const base = createFakeFetcher();
    const job = { ...AGENT_JOBS.items[0]!, agentId: fixtureId(ID_PREFIX.agent, 0xffe), profile: 'Default' };
    const fetcher: HubFetcher = (path, init) =>
      path.includes('/agent-jobs?')
        ? Promise.resolve(new Response(JSON.stringify({ items: [job], total: 1, page: 1, perPage: 20 }), { status: 200, headers: { 'content-type': 'application/json' } }))
        : base(path, init);
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher });
    await loaded();
    const [row] = rows();
    expect(row?.textContent).toContain('Máy đã gỡ');
    expect(row?.textContent).toContain('Mặc định');
    expect(row?.textContent).not.toContain(job.id.slice(0, 8));
    expect(row?.textContent).not.toContain(job.agentId.slice(0, 8));
  });

  it('reads its filters under the jobs prefix and leaves the plain keys to the agents table', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher, searchParams: '?state=queued&jobs.state=failed' });
    await loaded();
    expect(rows()).toHaveLength(1);
    expect(lastJobCall(fetcher).get('state')).toBe('failed');
  });

  it('filters by kind from page 1 and writes under the jobs prefix', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const kind = AGENT_JOBS.items[0]!.kind;
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=4&jobs.page=2&jobs.perPage=10' });
    await loaded();
    await user.click(columnFilter('Việc'));
    expect(kind).toBe('read.feed');
    // The seller picks the kind by its name, and the URL and the hub keep the wire value.
    await user.click(await screen.findByRole('option', { name: 'Đọc bảng tin' }));
    await waitFor(() => expect(lastUrl(onUrlUpdate).get('jobs.kind')).toBe(kind));
    expect(lastUrl(onUrlUpdate).has('jobs.page')).toBe(false);
    expect(lastUrl(onUrlUpdate).get('page')).toBe('4');
    await waitFor(() => expect(lastJobCall(fetcher).get('kind')).toBe(kind));
    expect(rows()).toHaveLength(AGENT_JOBS.items.filter((job) => job.kind === kind).length);
  });

  it('sorts by when the job finished on the hub', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher, onUrlUpdate });
    await loaded();
    await user.click(within(table()).getByRole('button', { name: 'Xong lúc' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Giảm dần' }));
    await waitFor(() => expect(lastJobCall(fetcher).get('sort')).toBe('finishedAt.desc'));
    expect(lastUrl(onUrlUpdate).get('jobs.sort')).toBe('finishedAt.desc');
  });

  it('says when no job matches the filters, and when there is none', async () => {
    const { unmount } = renderWithApp(<AgentJobsTable ws={WS} />, { searchParams: '?jobs.state=leased' });
    expect(await screen.findByText('Không có việc nào khớp bộ lọc.')).toBeTruthy();
    unmount();
    renderWithApp(<AgentJobsTable ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa có việc nào.')).toBeTruthy();
  });
});
