import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';
import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ITEMS } from '@/test/fixtures/items';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST, SYSTEM_SUMMARY } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';

import { DashboardScreen } from './dashboard-screen';

vi.mock('@/providers/hub-events-provider', () => ({ useHubEventsState: () => ({ status: 'live', alerts: [], dismiss: vi.fn() }) }));

const WS = TEST_WORKSPACE_ID;
const INDUSTRY_MATCH_COUNT = ITEMS.filter((item) => item.industryMatch).length;
// The getting-started checklist links to adding a source too; these checks are about the empty block.
const emptyBlock = (title: HTMLElement) => title.closest<HTMLElement>('[data-slot="empty"]')!;

describe('DashboardScreen', () => {
  it('shows the day in one number and four counts, each opening its screen', async () => {
    renderWithApp(<DashboardScreen ws={WS} />);
    const hero = await screen.findByRole('region', { name: 'Tóm tắt 24 giờ' });
    const posted = LEADS.filter((l) => l.status === 'posted' || l.status === 'verified').length;
    const tile = (name: string) => within(hero).getByText(name).closest('a')!;
    expect(tile('Chờ trả lời').getAttribute('href')).toBe(`/w/${WS}/leads?status=pending_approval`);
    expect(tile('Chờ trả lời').textContent).toContain('3');
    expect(tile('Đã trả lời').getAttribute('href')).toBe(`/w/${WS}/leads?status=posted`);
    expect(tile('Đã trả lời').textContent).toContain(String(posted));
    expect(tile('Tổng bài đúng ngành').textContent).toContain(String(INDUSTRY_MATCH_COUNT));
    expect(tile('Tổng bài đã đọc').getAttribute('href')).toBe(`/w/${WS}/items`);
    expect(hero.querySelector('[data-slot="radar-day"]')?.textContent).toMatch(/^\d+\+?$/);
  });

  it('draws the radar with a pill per channel and one for hot leads', async () => {
    renderWithApp(<DashboardScreen ws={WS} />);
    expect(await screen.findByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' })).toBeTruthy();
    const pills = screen.getByRole('group', { name: 'Lọc radar' });
    expect(within(pills).getByRole('button', { name: /Mọi kênh/ }).getAttribute('aria-pressed')).toBe('true');
    expect(within(pills).getByRole('button', { name: 'Chỉ khách nóng' })).toBeTruthy();
  });

  it('says above the numbers how many sources fail and why, with the way to them', async () => {
    renderWithApp(<DashboardScreen ws={WS} />);
    const banner = await screen.findByRole('alert', { name: 'Tình trạng nguồn' });
    expect(within(banner).getByText('2 nguồn đang lỗi')).toBeTruthy();
    expect(within(banner).getByText(/^Lý do chính: /)).toBeTruthy();
    expect(within(banner).getByRole('link', { name: 'Xem nguồn' }).getAttribute('href')).toBe(`/w/${WS}/sources`);
  });

  it('shows no source banner when none fails', async () => {
    const healthy: HubFetcher = async (path, init) => {
      const answer = await createFakeFetcher()(path, init);
      if (!path.endsWith('/sources') || (init?.method ?? 'GET') !== 'GET') return answer;
      const items = SOURCE_LIST.items.map((source) => (source.lastRun ? { ...source, lastRun: { ...source.lastRun, errorCode: null, errorMessage: null } } : source));
      return Response.json({ ...SOURCE_LIST, items });
    };
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: healthy });
    await screen.findByRole('region', { name: 'Tóm tắt 24 giờ' });
    expect(screen.queryByRole('alert', { name: 'Tình trạng nguồn' })).toBeNull();
  });

  it('opens a lead from the dock in a sheet, and Escape gives focus back to the card', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderWithApp(<DashboardScreen ws={WS} />, { onUrlUpdate });
    const dock = within(await screen.findByRole('list', { name: 'Khách vừa bắt được' }));
    const card = dock.getAllByRole('listitem')[0]!;
    const reply = within(card).getByRole('button', { name: 'Trả lời' });
    await user.click(reply);
    expect(onUrlUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ queryString: `?lead=${card.dataset.lead}` }));
    const sheet = await screen.findByRole('dialog', { name: 'Chi tiết khách tiềm năng' });
    expect(await within(sheet).findByText('Bài viết')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(reply);
  });

  it('shows recent runs, items by channel and what needs attention', async () => {
    renderWithApp(<DashboardScreen ws={WS} />);
    const runs = await screen.findByRole('list', { name: 'Lượt chạy gần đây' });
    expect(within(runs).getAllByRole('listitem')).toHaveLength(6);
    expect(within(runs).getByText('Đang chạy')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Bài viết theo kênh' })).toBeTruthy();
    const attention = screen.getByRole('list', { name: 'Cần chú ý' });
    expect(within(attention).getByText('Lượt chạy gần nhất lỗi: Mạng xã hội đã đăng xuất tài khoản này trên máy chạy Gomfeed. Mở ứng dụng Gomfeed trên máy đó, đăng nhập lại rồi chạy lại.')).toBeTruthy();
    expect(within(attention).getByText(/^Còn \d+ mục khác$/)).toBeTruthy();
  });

  it('shows the loading state while the reads are pending', async () => {
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: createFakeFetcher('loading') });
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Đang tải…');
  });

  it('shows one error with the hub code and a retry when a read fails', async () => {
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: createFakeFetcher('error') });
    // The code sits under "Details", out of the sentence.
    expect(screen.queryByText(/BUSY/)).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: BUSY')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Thử lại' })).toHaveLength(1);
  });

  it('keeps the radar on screen when a later read of it fails', async () => {
    let down = false;
    const flaky: HubFetcher = async (path, init) => {
      if (down && path.includes('/leads?')) return Response.json({ code: 'UNAVAILABLE', message: 'restarting' }, { status: 503 });
      return createFakeFetcher()(path, init);
    };
    const { queryClient } = renderWithApp(<DashboardScreen ws={WS} />, { fetcher: flaky });
    await screen.findByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' });
    down = true;
    await queryClient.refetchQueries();
    await waitFor(() => expect(queryClient.getQueryCache().findAll().some((query) => query.state.status === 'error')).toBe(true));
    expect(screen.getByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
  });

  it('lists the sources it listens to and draws the day as a strip of hours', async () => {
    renderWithApp(<DashboardScreen ws={WS} />);
    const listening = SOURCE_LIST.items.filter((source) => source.enabled);
    const card = within(await screen.findByRole('list', { name: 'Nguồn đang nghe' }));
    // The workspace's own first, then one row per kind the system reads for its industry.
    expect(card.getAllByRole('listitem')).toHaveLength(Math.min(5, listening.length) + SYSTEM_SUMMARY.kinds.length);
    expect(card.getByText('6 nguồn Gomfeed theo dõi')).toBeTruthy();
    const strip = await screen.findByRole('slider', { name: 'Hoạt động 24 giờ qua' });
    expect(strip.querySelectorAll('.col')).toHaveLength(24);
    expect(strip.querySelectorAll('.col[data-lead]').length).toBeGreaterThan(0);
    // The strip reads the day until the arrow keys walk its hours; Escape returns to the day.
    expect(strip.getAttribute('aria-valuetext')).toMatch(/^24 giờ qua: đọc \d+ bài/);
    fireEvent.keyDown(strip, { key: 'ArrowLeft' });
    expect(strip.getAttribute('aria-valuetext')).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}: \d+ bài/);
    expect(strip.querySelectorAll('.col[data-on]')).toHaveLength(1);
    fireEvent.keyDown(strip, { key: 'Escape' });
    expect(strip.querySelectorAll('.col[data-on]')).toHaveLength(0);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cách đọc radar' }));
    expect(await screen.findByText('Cam là khách nóng, rất đúng thứ bạn bán')).toBeTruthy();
    expect(screen.queryByText('Vì sao chưa có khách?')).toBeNull();
  });

  it('draws the radar without the strip when the hub has no hourly counts', async () => {
    const old: HubFetcher = async (path, init) =>
      path.includes('/items/activity') ? Response.json({ code: 'NOT_FOUND', message: 'no route' }, { status: 404 }) : createFakeFetcher()(path, init);
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: old });
    expect(await screen.findByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' })).toBeTruthy();
    expect(screen.queryByRole('slider', { name: /Hoạt động 24 giờ qua/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
  });

  it('on a day without leads says why, offers what to do and shows the newest older leads', async () => {
    // The radar's read carries `since`; the dock's read of older leads does not.
    const quietDay: HubFetcher = async (path, init) =>
      path.includes('/leads?') && path.includes('since=') ? Response.json({ items: [], nextCursor: null }) : createFakeFetcher()(path, init);
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: quietDay });
    const why = (await screen.findByText('Vì sao chưa có khách?')).closest('section')!;
    expect(await within(why).findByText(/^24 giờ qua radar đọc \d+ bài/)).toBeTruthy();
    expect(within(why).getByRole('link', { name: /Thêm nguồn/ }).getAttribute('href')).toBe(`/w/${WS}/sources?new=true`);
    expect(within(why).getByRole('link', { name: /Nới mô tả sản phẩm/ }).getAttribute('href')).toBe(`/w/${WS}/settings/topics`);
    const dock = within(await screen.findByRole('list', { name: 'Khách gần nhất' }));
    expect(dock.getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(dock.getAllByRole('listitem')[0]!.dataset.lead).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cách đọc radar' })).toBeTruthy();
  });

  it('does not say nothing was caught when the leads of the day were all skipped', async () => {
    const skipped: HubFetcher = async (path, init) => {
      const answer = await createFakeFetcher()(path, init);
      if (!(path.includes('/leads?') && path.includes('since='))) return answer;
      const page = (await answer.json()) as { items: object[] };
      return Response.json({ ...page, items: page.items.map((lead) => ({ ...lead, status: 'skipped' })) });
    };
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: skipped });
    const why = (await screen.findByText('Vì sao chưa có khách?')).closest('section')!;
    expect(within(why).getByText(/đều đã bị bỏ qua, đã cũ hoặc đang chờ chấm điểm/)).toBeTruthy();
    expect(within(why).queryByText(/chưa bài nào là khách tiềm năng/)).toBeNull();
  });

  it('keeps the ways out of an empty day to members who may take them', async () => {
    const quietDay: HubFetcher = async (path, init) =>
      path.includes('/leads?') && path.includes('since=') ? Response.json({ items: [], nextCursor: null }) : createFakeFetcher()(path, init);
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: quietDay, ...withPermissions(['workspace:read', 'lead:read']) });
    const why = (await screen.findByText('Vì sao chưa có khách?')).closest('section')!;
    expect(within(why).queryAllByRole('link')).toEqual([]);
  });

  it('listens through the system sources of a workspace with none of its own', async () => {
    const empty = createFakeFetcher('empty');
    const fetcher: HubFetcher = async (path, init) => (path.endsWith('/sources/system-summary') ? Response.json(SYSTEM_SUMMARY) : empty(path, init));
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher });
    const card = within(await screen.findByRole('list', { name: 'Nguồn đang nghe' }));
    expect(card.getAllByRole('listitem')).toHaveLength(SYSTEM_SUMMARY.kinds.length);
    expect(screen.getByRole('region', { name: 'Gomfeed đang theo dõi 11 nguồn cho ngành Thiết kế web' })).toBeTruthy();
    expect(screen.queryByText('Chưa có nguồn nào')).toBeNull();
    expect(screen.queryByText('Chưa bật nguồn')).toBeNull();
  });

  it('points an empty workspace to adding its first source', async () => {
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: createFakeFetcher('empty') });
    const empty = emptyBlock(await screen.findByText('Chưa có nguồn nào'));
    expect(within(empty).getByRole('link', { name: 'Thêm nguồn' }).getAttribute('href')).toBe(`/w/${WS}/sources?new=true`);
  });

  it('leaves adding a source to a member who may', async () => {
    renderWithApp(<DashboardScreen ws={WS} />, { fetcher: createFakeFetcher('empty'), ...withPermissions(['workspace:read', 'lead:read']) });
    const empty = emptyBlock(await screen.findByText('Chưa có nguồn nào'));
    expect(within(empty).queryByRole('link', { name: 'Thêm nguồn' })).toBeNull();
  });
});
