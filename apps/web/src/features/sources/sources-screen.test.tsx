import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SystemSourceSummary } from '@gomfeed/contracts';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubViewportWidth } from '@/test/match-media';

import type { HubFetcher } from '@/data/hub/fetcher';
import { TEST_ME, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { SOURCE_ID, SOURCE_LIST, SYSTEM_SUMMARY } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { chooseFilter, chooseOption } from '@/test/select';

import { SourcesScreen } from './sources-screen';

vi.mock('sonner', () => ({ toast: vi.fn() }));

const WS = TEST_WORKSPACE_ID;
const TOTAL = SOURCE_LIST.items.length;
const TABLE = 'Danh sách nguồn';

const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const MAIN_GROUP = 'Nhóm tuyển dụng chính';

/** The fake hub of a workspace with no source of its own, the system reading as `summary` says. */
function noOwnSources(summary: SystemSourceSummary): HubFetcher {
  const empty = createFakeFetcher('empty');
  return async (path, init) => (path.endsWith('/sources/system-summary') ? Response.json(summary) : empty(path, init));
}

/** The fake hub behind a spy, so a test reads the writes it sent. */
function spiedFetcher(answer?: (path: string, init: RequestInit | undefined) => Response | undefined) {
  const fake = createFakeFetcher();
  return vi.fn<HubFetcher>(async (path, init) => answer?.(path, init) ?? fake(path, init));
}

/** The writes `fetcher` sent: method, path and parsed body. */
function writes(fetcher: ReturnType<typeof spiedFetcher>) {
  return fetcher.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => ({ method: init?.method, path, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined }));
}

/** A member of the test workspace who reads it but manages nothing. */
function viewer() {
  const permissions = ['workspace:read', 'lead:read'] as typeof TEST_WORKSPACE.permissions;
  const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === WS ? { ...w, role: 'viewer' as const, permissions } : w)) };
  return { me, workspace: { ...TEST_WORKSPACE, permissions } };
}

afterEach(() => vi.clearAllMocks());

describe('SourcesScreen', () => {
  it('lists every source on one page', async () => {
    renderWithApp(<SourcesScreen ws={WS} />);
    await findLoadedTable(TABLE);
    expect(rows()).toHaveLength(TOTAL);
    expect(screen.queryByRole('button', { name: 'Đến trang sau' })).toBeNull();
    expect(screen.getAllByText('chưa chạy').length).toBeGreaterThan(0);
    expect(screen.getByText('Cần đăng nhập lại mạng xã hội').closest('[title]')?.getAttribute('title')).toBe('Mạng xã hội đã đăng xuất tài khoản này trên máy chạy Gomfeed. Mở ứng dụng Gomfeed trên máy đó, đăng nhập lại rồi chạy lại.');
  });

  it('filters by the state and text in the URL', async () => {
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: '?enabled=off&q=facebook' });
    await findLoadedTable(TABLE);
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Tìm nguồn' }).value).toBe('facebook');
  });

  it('writes the filters to the URL', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { onUrlUpdate });
    await findLoadedTable(TABLE);

    await chooseFilter(user, 'Bật/tắt', 'Đang tắt');
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?enabled=off');
    expect(rows().length).toBeGreaterThan(0);
  });

  it('sends the page, sort, channel and on/off filter, and the search, to the hub', async () => {
    const fetcher = spiedFetcher();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher, searchParams: '?perPage=10&sort=itemCount.desc&channel=reddit,facebook&enabled=on&q=nhom' });
    await findLoadedTable(TABLE);
    const read = fetcher.mock.calls.map(([path]) => path).findLast((path) => path.split('?')[0]!.endsWith('/sources') && path.includes('page='));
    expect(Object.fromEntries(new URLSearchParams(read?.split('?')[1]))).toEqual({
      page: '1',
      perPage: '10',
      sort: 'itemCount.desc',
      channel: 'facebook,reddit',
      enabled: 'true',
      q: 'nhom',
    });
  });

  it('finds a source typed without its diacritics', async () => {
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />);
    await findLoadedTable(TABLE);
    await user.type(screen.getByRole('searchbox', { name: 'Tìm nguồn' }), 'tuyen dung chinh');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(within(rows()[0]!).getByText(MAIN_GROUP)).toBeTruthy();
  });

  it('offers to clear filters that match nothing', async () => {
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: '?q=khong-co-nguon-nay' });
    expect(await screen.findByText('Không có nguồn nào khớp bộ lọc')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await findLoadedTable(TABLE);
    expect(rows()).toHaveLength(TOTAL);
  });

  it('names the account a source reads with and warns of failures or empty reads in a row', async () => {
    renderWithApp(<SourcesScreen ws={WS} />);
    await findLoadedTable(TABLE);
    expect((await screen.findAllByText('sales-01')).length).toBeGreaterThan(0);
    expect(screen.getByText('3 lần lỗi liên tiếp')).toBeTruthy();
    expect(screen.getByText('6 lượt liền không có bài mới')).toBeTruthy();
    const link = screen.getByRole('link', { name: `Xem bài viết từ ${MAIN_GROUP}` });
    expect(link.getAttribute('href')).toBe(`/w/${WS}/items?source=${SOURCE_ID.facebookFreelance}`);
  });

  it('sums up what the system reads for the industry above the table, naming no source and switching none', async () => {
    renderWithApp(<SourcesScreen ws={WS} />);
    const card = await screen.findByRole('region', { name: 'Gomfeed đang theo dõi 11 nguồn cho ngành Thiết kế web' });
    const kinds = within(within(card).getByRole('list', { name: 'Nguồn Gomfeed theo dõi, theo loại' })).getAllByRole('listitem');
    expect(kinds.map((kind) => kind.textContent)).toEqual(['Facebook · nhóm6 nguồn', 'Reddit · subreddit3 nguồn', 'Threads · tìm kiếm2 nguồn']);
    expect(within(card).queryByRole('switch')).toBeNull();
    expect(within(card).queryByRole('link')).toBeNull();
    expect(within(card).getByText(/^Bài gần nhất/)).toBeTruthy();
  });

  it('opens the edit sheet for any source of the list: every one is the workspace\'s own', async () => {
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: `?edit=${SOURCE_ID.threadsWebsite}` });
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('says how the table reads a source without naming what reads it', async () => {
    renderWithApp(<SourcesScreen ws={WS} />);
    const table = await findLoadedTable(TABLE);
    expect(within(table).getByRole('columnheader', { name: 'Cách đọc' })).toBeTruthy();
    expect(within(table).getAllByText('Nguồn công khai').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Đọc bằng tài khoản của bạn').length).toBeGreaterThan(0);
  });

  it('counts no own sources against a limit, whatever the plan', async () => {
    renderWithApp(<SourcesScreen ws={WS} />);
    await findLoadedTable(TABLE);
    expect(screen.queryByText(/Đã dùng/)).toBeNull();
    expect(screen.queryByText(/nguồn riêng/)).toBeNull();
  });

  it('turns a source off on the hub and reads the list again', async () => {
    const fetcher = spiedFetcher();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    await findLoadedTable(TABLE);
    const reads = fetcher.mock.calls.filter(([path]) => path.endsWith('/sources')).length;

    await user.click(screen.getByRole('switch', { name: `Bật nguồn ${MAIN_GROUP}` }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã tắt ${MAIN_GROUP}.`));
    expect(writes(fetcher)).toEqual([{ method: 'PATCH', path: `/w/${WS}/sources/${SOURCE_ID.facebookFreelance}`, body: { enabled: false } }]);
    await waitFor(() => expect(fetcher.mock.calls.filter(([path]) => path.endsWith('/sources')).length).toBeGreaterThan(reads));
  });

  it('runs a source now', async () => {
    const fetcher = spiedFetcher();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('button', { name: `Chạy ${MAIN_GROUP} ngay` }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đang đọc ${MAIN_GROUP}. Kết quả hiện ở cột Lượt chạy gần nhất.`));
    expect(writes(fetcher)).toEqual([{ method: 'POST', path: `/w/${WS}/sources/${SOURCE_ID.facebookFreelance}/run`, body: {} }]);
  });

  it('shows the run in flight on its own row and holds the other rows', async () => {
    const fake = createFakeFetcher();
    // The run request never answers, so it stays in flight.
    const fetcher = vi.fn<HubFetcher>((path, init) => (init?.method === 'POST' && path.endsWith('/run') ? new Promise<Response>(() => {}) : fake(path, init)));
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('button', { name: `Chạy ${MAIN_GROUP} ngay` }));
    // The cells render again once the run starts, so read the button afresh.
    await waitFor(() => expect(screen.getByRole('button', { name: `Chạy ${MAIN_GROUP} ngay` }).getAttribute('aria-busy')).toBe('true'));
    const pressed = screen.getByRole('button', { name: `Chạy ${MAIN_GROUP} ngay` });
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    const others = screen.getAllByRole('button', { name: /^Chạy .+ ngay$/ }).filter((button) => button !== pressed) as HTMLButtonElement[];
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) {
      expect(other.disabled).toBe(true);
      expect(other.getAttribute('aria-busy')).toBeNull();
    }
  });

  it('says on its row why the account guard refused a run', async () => {
    const fetcher = spiedFetcher((path, init) =>
      init?.method === 'POST' && path.endsWith('/run')
        ? Response.json({ error: { code: 'CHECKPOINT', message: 'sales-01 needs a checkpoint cleared' } }, { status: 409 })
        : undefined,
    );
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('button', { name: `Chạy ${MAIN_GROUP} ngay` }));
    const row = screen.getByRole('link', { name: `Xem bài viết từ ${MAIN_GROUP}` }).closest('tr')!;
    expect((await within(row).findByRole('alert')).textContent).toContain(
      'Mạng xã hội đang yêu cầu xác minh tài khoản. Xác minh trong trình duyệt trên máy chạy Gomfeed, rồi mở khóa ở trang Tài khoản.',
    );
    expect(toast).not.toHaveBeenCalled();
  });

  it('shows the runs of a source', async () => {
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />);
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('button', { name: `Thao tác với ${MAIN_GROUP}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Các lượt chạy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Các lượt chạy' });
    expect(within(dialog).getByText(MAIN_GROUP)).toBeTruthy();
    const runs = await within(dialog).findByRole('list', { name: 'Các lượt chạy gần nhất' });
    expect(within(runs).getAllByRole('listitem').length).toBeGreaterThan(1);
    expect(within(runs).getByText('đang chạy')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('deletes a source after asking', async () => {
    const fetcher = spiedFetcher();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    await findLoadedTable(TABLE);
    await user.click(screen.getByRole('button', { name: `Thao tác với ${MAIN_GROUP}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Xóa' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Xóa nguồn' });
    expect(within(dialog).getByText(`${MAIN_GROUP} sẽ không được đọc nữa. Các bài nó đã thu vẫn giữ lại.`)).toBeTruthy();
    expect(writes(fetcher)).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Xóa nguồn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã xóa ${MAIN_GROUP}.`));
    expect(writes(fetcher)).toEqual([{ method: 'DELETE', path: `/w/${WS}/sources/${SOURCE_ID.facebookFreelance}`, body: undefined }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('opens the add-source sheet from ?new=true and creates the source on the hub', async () => {
    const fetcher = spiedFetcher();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: '?new=true', onUrlUpdate, fetcher });
    const sheet = await screen.findByRole('dialog', { name: 'Thêm nguồn' });

    await user.click(within(sheet).getByRole('button', { name: 'Thêm nguồn' }));
    expect(within(sheet).getByRole('textbox', { name: 'Subreddit' }).getAttribute('aria-invalid')).toBe('true');
    expect(within(sheet).getByText('Bắt buộc.')).toBeTruthy();
    expect(writes(fetcher)).toEqual([]);

    await user.type(within(sheet).getByRole('textbox', { name: 'Subreddit' }), 'forhire');
    await user.click(within(sheet).getByRole('button', { name: 'Thêm nguồn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thêm Reddit · r/forhire. Gomfeed sẽ đọc nó ở lượt kế tiếp.'));
    expect(writes(fetcher)).toEqual([
      { method: 'POST', path: `/w/${WS}/sources`, body: expect.objectContaining({ channel: 'reddit', action: 'subreddit', params: { sub: 'forhire' }, backend: 'public' }) },
    ]);
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers only the ways to read and the fields a kind supports', async () => {
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: '?new=true' });
    const sheet = await screen.findByRole('dialog', { name: 'Thêm nguồn' });

    await chooseOption(user, 'Loại nguồn', 'X · bảng tin');
    expect(within(sheet).queryByRole('textbox', { name: 'Subreddit' })).toBeNull();
    expect(within(sheet).getByRole('combobox', { name: 'Bảng tin' })).toBeTruthy();
    expect(within(sheet).queryByRole('radio')).toBeNull();
    expect(within(sheet).getByRole('combobox', { name: 'Tài khoản' })).toBeTruthy();

    await chooseOption(user, 'Loại nguồn', 'Facebook · nhóm');
    expect(within(sheet).queryByRole('combobox', { name: 'Bảng tin' })).toBeNull();
    expect(within(sheet).getByRole<HTMLInputElement>('textbox', { name: 'Nhóm' }).placeholder).toBe('Dán link nhóm, vd: facebook.com/groups/hoichushop');
    expect(within(sheet).getAllByRole('radio')).toHaveLength(2);
  });

  it('edits the schedule of a source from ?edit=<id>, the read itself fixed', async () => {
    const fetcher = spiedFetcher();
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { searchParams: `?edit=${SOURCE_ID.facebookFreelance}`, fetcher });
    const sheet = await screen.findByRole('dialog', { name: 'Sửa nguồn' });
    expect(within(sheet).getByText('Loại nguồn, mục tiêu và cách đọc không đổi được; muốn đổi thì thêm nguồn mới.')).toBeTruthy();
    const every = within(sheet).getByRole('textbox', { name: 'Đọc lại sau mỗi (phút)' });
    await user.clear(every);
    await user.type(every, '45');
    await user.click(within(sheet).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã lưu ${MAIN_GROUP}.`));
    expect(writes(fetcher)).toEqual([{ method: 'PATCH', path: `/w/${WS}/sources/${SOURCE_ID.facebookFreelance}`, body: { everyMinutes: 45 } }]);
  });

  it('only shows the sources to a member who cannot manage them', async () => {
    const user = userEvent.setup();
    renderWithApp(<SourcesScreen ws={WS} />, { ...viewer(), searchParams: '?new=true' });
    await findLoadedTable(TABLE);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Chạy .* ngay$/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: `Thao tác với ${MAIN_GROUP}` }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Các lượt chạy']);
  });

  it('says when the workspace does not collect yet', async () => {
    const fake = createFakeFetcher();
    const fetcher: HubFetcher = async (path, init) => (path.split('?')[0]!.endsWith('/sources') && (init?.method ?? 'GET') === 'GET' ? Response.json({ ...SOURCE_LIST, collecting: false, total: TOTAL, page: 1, perPage: 50 }) : fake(path, init));
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher });
    expect((await screen.findByText(/Không gian làm việc này chưa bật thu bài/)).textContent).toContain('bạn vẫn thêm nguồn được');
  });

  it('shows the loading, error and empty states', async () => {
    const { unmount } = renderWithApp(<SourcesScreen ws={WS} />, { fetcher: createFakeFetcher('loading') });
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Đang tải bảng…');
    unmount();

    const error = renderWithApp(<SourcesScreen ws={WS} />, { fetcher: createFakeFetcher('error') });
    // The code sits under "Details", out of the sentence.
    expect(screen.queryByText(/BUSY/)).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: BUSY')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    error.unmount();

    renderWithApp(<SourcesScreen ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa có nguồn riêng')).toBeTruthy();
    expect(screen.getByText(/^Thêm nhóm Facebook, subreddit/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Hệ thống đang theo dõi/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Thêm nguồn công khai' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thêm nguồn cần đăng nhập' })).toBeTruthy();
  });

  it('opens the add sheet on a source read with an account, with the steps to set up a computer when there is none', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher: createFakeFetcher('empty'), onUrlUpdate });
    await user.click(await screen.findByRole('button', { name: 'Thêm nguồn cần đăng nhập' }));
    expect(onUrlUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ queryString: '?new=true&via=account' }));
    const sheet = await screen.findByRole('dialog', { name: 'Thêm nguồn' });
    expect(await within(sheet).findByText(/Không gian này chưa có máy nào/)).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: 'Cài trên một máy' }).getAttribute('href')).toBe(`/w/${WS}/agents/enroll`);
    expect(within(sheet).getByRole('link', { name: 'Xem hướng dẫn' }).getAttribute('href')).toBe('/docs/computer-agent');
  });

  it('says posts still come from the system when the workspace has no source of its own', async () => {
    renderWithApp(<SourcesScreen ws={WS} />, { fetcher: noOwnSources(SYSTEM_SUMMARY) });
    expect(await screen.findByText('Chưa có nguồn riêng')).toBeTruthy();
    expect(screen.getByText(/^Gomfeed đang tự theo dõi các nguồn hợp ngành của bạn/)).toBeTruthy();
    expect(await screen.findByRole('region', { name: /^Gomfeed đang theo dõi 11 nguồn/ })).toBeTruthy();
  });

  describe('on a phone', () => {
    const realMatchMedia = window.matchMedia;
    afterEach(() => {
      window.matchMedia = realMatchMedia;
    });

    it('shows each source as a card: its name to its posts, how it reads, the last run, the switch and the actions', async () => {
      stubViewportWidth(390);
      renderWithApp(<SourcesScreen ws={WS} />);
      const list = await screen.findByRole('list', { name: TABLE });
      expect(screen.queryByRole('table')).toBeNull();
      await waitFor(() => expect(within(list).getAllByRole('article')).toHaveLength(TOTAL));

      const card = within(within(list).getByRole('article', { name: MAIN_GROUP }));
      expect(card.getByRole('link', { name: MAIN_GROUP }).getAttribute('href')).toBe(`/w/${WS}/items?source=${SOURCE_ID.facebookFreelance}`);
      expect(card.getByText('Facebook · nhóm')).toBeTruthy();
      expect(card.getByText(/^2[.,]655 bài viết$/)).toBeTruthy();
      expect(card.getByRole('switch')).toBeTruthy();
      expect(card.getByRole('button', { name: /^Thao tác với/ })).toBeTruthy();
      // The channel reads as words, never as its key.
      expect(within(list).queryByText(/^(facebook|threads|reddit)$/)).toBeNull();
    });

    it('shows a reader the state as a word instead of the switch', async () => {
      stubViewportWidth(390);
      renderWithApp(<SourcesScreen ws={WS} />, viewer());
      const list = await screen.findByRole('list', { name: TABLE });
      await waitFor(() => expect(within(list).getAllByRole('article')).toHaveLength(TOTAL));
      expect(within(list).queryByRole('switch')).toBeNull();
      expect(within(within(list).getByRole('article', { name: MAIN_GROUP })).getByText('bật')).toBeTruthy();
    });
  });
});
