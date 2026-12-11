import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher, STARTED_RUN_ID } from '@/test/fake-fetcher';
import { NO_SYSTEM_SUMMARY, SOURCE_ID, SOURCE_LIST, SYSTEM_SUMMARY } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { CLASSIFY_WAIT_MS, RUN_TIMEOUT_MS, RunScreen } from './run-screen';

const WS = TEST_WORKSPACE_ID;
const A = SOURCE_ID.threadsWebsite;
const B = SOURCE_ID.redditForhire;
/** Of the same kind as B: a Reddit subreddit. */
const C = SOURCE_ID.redditSlavelabour;

interface HubOptions {
  /**
   * Whether the hub holds leads. False empties the whole workspace; a getter keeps the posts and
   * lets classification find a lead while the screen waits.
   */
  leads?: boolean | (() => boolean);
  /** Sources the hub refuses to start: NOT_FOUND, which the person has to fix. */
  missing?: string[];
  /** Sources whose read ends with UPSTREAM_BROKEN, which passes by itself. */
  broken?: string[];
  /** New posts each read brings. */
  found?: number;
  /** What the system reads for the workspace: none, or its kinds with or without a first delivery. */
  system?: 'none' | 'waiting' | 'delivered';
}

/** The fake hub, where a started source answers its finished run in the next list read. */
function runHub({ leads = true, missing = [], broken = [], found = 3, system = 'none' }: HubOptions = {}): HubFetcher {
  const base = createFakeFetcher(leads === false ? 'empty' : null);
  const none = createFakeFetcher('empty');
  const hasLeads = typeof leads === 'function' ? leads : () => leads;
  const started = new Set<string>();
  return async (path, init) => {
    const method = init?.method ?? 'GET';
    const runMatch = /\/sources\/([^/]+)\/run$/.exec(path);
    if (method === 'POST' && runMatch) {
      const id = decodeURIComponent(runMatch[1]!);
      if (missing.includes(id)) return Response.json({ error: { code: 'NOT_FOUND', message: 'No such source' } }, { status: 404 });
      started.add(id);
      return Response.json({ runId: STARTED_RUN_ID }, { status: 202 });
    }
    if (method === 'GET' && path.endsWith('/sources')) {
      const items = SOURCE_LIST.items.map((source) => {
        if (!started.has(source.id)) return source;
        const failed = broken.includes(source.id);
        const now = new Date().toISOString();
        const run = { ...source.lastRun!, id: STARTED_RUN_ID, startedAt: now, finishedAt: now, new: failed ? 0 : found };
        return { ...source, lastRun: { ...run, errorCode: failed ? 'UPSTREAM_BROKEN' : null, errorMessage: failed ? 'Layout changed' : null } };
      });
      return Response.json({ ...SOURCE_LIST, items });
    }
    if (path.endsWith('/sources/system-summary')) {
      if (system === 'none') return Response.json(NO_SYSTEM_SUMMARY);
      return Response.json({ ...SYSTEM_SUMMARY, lastDeliveredAt: system === 'delivered' ? SYSTEM_SUMMARY.lastDeliveredAt : null });
    }
    if (method === 'GET' && isLeadList(path) && !hasLeads()) return none(path, init);
    return base(path, init);
  };
}

function isLeadList(path: string): boolean {
  return /\/leads(\?|$)/.test(path);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RunScreen', () => {
  it('reads each source, then opens the first lead', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B]} />, { fetcher: runHub() });
    expect(await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' })).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Nguồn theo loại' });
    expect(within(list).getAllByText('3 bài mới')).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: 'Các nguồn đang đọc' })).getByRole('status').textContent).toBe('Đã xong lượt đầu');
    expect(screen.getByRole('progressbar', { name: 'Tiến độ đọc nguồn' }).getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByText('6', { selector: 'strong' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Xem bản nháp trả lời' })[0]!.getAttribute('href')).toMatch(new RegExp(`^/w/${WS}/leads\\?lead=`));
    // The first lead is the one primary action; the Overview steps back.
    const first = screen.getByRole('link', { name: 'Xem khách tiềm năng đầu tiên' });
    expect(first.getAttribute('href')).toMatch(new RegExp(`^/w/${WS}/leads\\?lead=`));
    const dashboard = screen.getByRole('link', { name: 'Vào Tổng quan' });
    expect(dashboard.getAttribute('href')).toBe(`/w/${WS}`);
    expect(dashboard.className).not.toMatch(/\bbg-primary\b/);
  });

  it('counts the system sources of the industry as one step, done once their first posts came', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[]} />, { fetcher: runHub({ system: 'delivered' }) });
    expect(await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' })).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Nguồn hệ thống theo loại' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Facebook · nhóm6 nguồn hệ thốngĐã có bài',
      'Reddit · subreddit3 nguồn hệ thốngĐã có bài',
      'Threads · tìm kiếm2 nguồn hệ thốngĐã có bài',
    ]);
    expect(screen.queryByRole('list', { name: 'Nguồn theo loại' })).toBeNull();
    expect(screen.queryByText('Chưa có nguồn nào được tạo.')).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'Tiến độ đọc nguồn' }).getAttribute('aria-valuenow')).toBe('100');
  });

  it('lets the person go once the system sources are late, without calling the read empty', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithApp(<RunScreen ws={WS} sourceIds={[]} />, { fetcher: runHub({ leads: false, system: 'waiting' }) });
    const list = await screen.findByRole('list', { name: 'Nguồn hệ thống theo loại' });
    expect(within(list).getAllByText('Đang chờ bài')).toHaveLength(3);
    expect(screen.getByRole('progressbar', { name: 'Tiến độ đọc nguồn' }).getAttribute('aria-valuenow')).toBe('0');

    await act(() => vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS));
    expect(await screen.findByRole('heading', { name: 'Bài đầu tiên sẽ về trong ít phút' })).toBeTruthy();
    expect(screen.getByText('Bài từ nguồn hệ thống sẽ hiện trên Tổng quan ngay khi về.')).toBeTruthy();
    expect(within(list).getAllByText('Bài sẽ về sau')).toHaveLength(3);
    expect(screen.queryByText('Chưa thấy khách trong lần đọc đầu')).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'Tiến độ đọc nguồn' }).getAttribute('aria-valuenow')).toBe('100');
  });

  it('groups the sources by kind, never one row per search', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B, C]} />, { fetcher: runHub() });
    await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' });
    const list = screen.getByRole('list', { name: 'Nguồn theo loại' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getByText('2 nguồn')).toBeTruthy();
    expect(within(rows[1]!).getByText('6 bài mới')).toBeTruthy();
    expect(screen.queryByText(/forhire|slavelabour/i)).toBeNull();
  });

  it('calls a read with nothing new up to date when leads were already there', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A]} />, { fetcher: runHub({ found: 0 }) });
    expect(await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' })).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Nguồn theo loại' });
    expect(within(list).getByText('Đã cập nhật')).toBeTruthy();
    expect(within(list).queryByText('Chưa có bài mới')).toBeNull();
  });

  it('waits for classification with the posts just read, then shows a client as soon as one is found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let classified = false;
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B]} />, { fetcher: runHub({ leads: () => classified }) });
    expect(await screen.findByRole('heading', { name: 'Đã đọc 6 bài, đang lọc khách' })).toBeTruthy();
    expect(screen.getByText('Đang lọc các bài vừa đọc. Bài có thể là khách sẽ hiện ở đây.')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Bài vừa đọc' })).toBeTruthy();
    expect(screen.queryByText('Chưa thấy khách trong lần đọc đầu')).toBeNull();
    classified = true;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' })).toBeTruthy();
    expect(await screen.findByText(/Mình cần làm website/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Bài vừa đọc' })).toBeNull();
  });

  it('says no client was found once the wait is over, with the ways to search wider', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B]} />, { fetcher: runHub({ leads: () => false }) });
    await screen.findByRole('heading', { name: 'Đã đọc 6 bài, đang lọc khách' });
    await act(() => vi.advanceTimersByTimeAsync(CLASSIFY_WAIT_MS));
    expect(await screen.findByRole('heading', { name: 'Chưa thấy khách trong lần đọc đầu' })).toBeTruthy();
    expect(screen.getByText(/Đã đọc 6 bài mới nhưng chưa bài nào khớp/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Thêm từ khóa' }).getAttribute('href')).toBe(`/w/${WS}/settings/topics`);
    expect(screen.getByRole('link', { name: 'Xem nguồn' }).getAttribute('href')).toBe(`/w/${WS}/sources`);
    expect(screen.getByRole('heading', { name: 'Bài vừa đọc' })).toBeTruthy();
  });

  it('tells a passing failure in a neutral voice, once per kind, never as an alert', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B, C]} />, { fetcher: runHub({ leads: false, broken: [B, C], found: 0 }) });
    expect(await screen.findByRole('heading', { name: 'Chưa thấy khách trong lần đọc đầu' })).toBeTruthy();
    expect(screen.getByText(/Vài nguồn chưa đọc được lần này/)).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Nguồn theo loại' });
    const retry = within(list).getAllByText('Chưa đọc được, hệ thống sẽ tự đọc lại');
    expect(retry).toHaveLength(1);
    expect(retry[0]!.className).not.toMatch(/destructive/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Trang nguồn đang đổi cách hiển thị/)).toBeNull();
  });

  it('says what to do about a failure the person can fix', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B]} />, { fetcher: runHub({ leads: false, missing: [B], found: 0 }) });
    await screen.findByRole('heading', { name: 'Chưa thấy khách trong lần đọc đầu' });
    const list = screen.getByRole('list', { name: 'Nguồn theo loại' });
    expect(within(list).getByText('Không tìm thấy mục này, có thể nó đã bị xóa hoặc đổi địa chỉ. Kiểm tra lại tên hoặc đường dẫn.')).toBeTruthy();
    expect(within(list).getByText('Chưa có bài mới')).toBeTruthy();
    expect(within(list).getByText('Chưa đọc được')).toBeTruthy();
    expect(within(list).queryByText(/sẽ đọc lại/)).toBeNull();
    // The one primary action stays the Overview.
    expect(screen.getByRole('link', { name: 'Vào Tổng quan' }).className).toMatch(/\bbg-primary\b/);
  });

  it('says no source could be read when all failed, with why and the way to the sources', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hub = runHub({ leads: false, missing: [A, B], found: 0 });
    let leadReads = 0;
    const counting: HubFetcher = (path, init) => {
      if (isLeadList(path)) leadReads++;
      return hub(path, init);
    };
    renderWithApp(<RunScreen ws={WS} sourceIds={[A, B]} />, { fetcher: counting });
    expect(await screen.findByRole('heading', { name: 'Chưa đọc được nguồn nào' })).toBeTruthy();
    // Nothing was read, so there is nothing to wait for: the leads are not read again.
    const before = leadReads;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(leadReads).toBe(before);
    // The outcome is announced, not only shown.
    expect(screen.getAllByRole('status').some((el) => el.textContent === 'Chưa đọc được nguồn nào')).toBe(true);
    expect(screen.getByText('Lý do chính: Không tìm thấy mục này, có thể nó đã bị xóa hoặc đổi địa chỉ. Kiểm tra lại tên hoặc đường dẫn.')).toBeTruthy();
    expect(screen.queryByText('Chưa thấy khách trong lần đọc đầu')).toBeNull();
    const rows = within(screen.getByRole('list', { name: 'Nguồn theo loại' })).getAllByText('Chưa đọc được');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.className).toMatch(/destructive/);
    expect(screen.getByRole('link', { name: 'Xem nguồn' }).getAttribute('href')).toBe(`/w/${WS}/sources`);
    expect(screen.getByRole('link', { name: 'Vào Tổng quan' }).className).not.toMatch(/\bbg-primary\b/);
  });

  it('ends at once when the wizard made no source', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[]} />, { fetcher: runHub({ leads: false }) });
    expect(await screen.findByRole('heading', { name: 'Chưa thấy khách trong lần đọc đầu' })).toBeTruthy();
    expect(screen.getByText('Chưa có nguồn nào được tạo.')).toBeTruthy();
  });

  it('ends the progress bar at once under reduced motion', async () => {
    renderWithApp(<RunScreen ws={WS} sourceIds={[A]} />, { fetcher: runHub() });
    await screen.findByRole('heading', { name: 'Đã có khách tiềm năng đầu tiên' });
    expect((screen.getByRole('progressbar').firstElementChild as HTMLElement).className).toMatch(/motion-reduce:transition-none/);
  });
});
