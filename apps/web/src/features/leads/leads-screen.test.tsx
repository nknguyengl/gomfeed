import type { Lead } from '@gomfeed/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeFetcher } from '@/test/fake-fetcher';
import { LEAD_DETAILS, LEADS } from '@/test/fixtures/leads';
import { TEAMMATE_NAME } from '@/test/fixtures/members';
import { TEAMMATE } from '@/test/fixtures/workspace';
import { stubViewportWidth } from '@/test/match-media';
import { renderWithApp } from '@/test/render';
import { channelName } from '@/lib/source-display';
import { chooseFilter, filterTrigger } from '@/test/select';
import { OWNER_PERMISSIONS, TEST_WORKSPACE, TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import VI from '../../../messages/vi.json';
import { LeadsScreen } from './leads-screen';

vi.mock('sonner', () => ({ toast: vi.fn() }));

const WS = TEST_WORKSPACE_ID;
const ME = TEST_WORKSPACE.memberId;

const list = () => screen.getByRole('list', { name: 'Danh sách khách tiềm năng' });
const cards = () => within(list()).getAllByRole('button');
const detail = () => screen.getByRole('complementary', { name: 'Chi tiết khách tiềm năng' });
// A card is named by what it shows, so the author it shows tells the cards apart.
const names = (leads: readonly Lead[]) => leads.map((lead) => expect.stringContaining(lead.item.author ?? 'Ẩn danh'));
const cardNames = () => cards().map((card) => card.textContent);

function leadWhere(test: (lead: Lead) => boolean) {
  const lead = LEADS.find(test);
  if (!lead) throw new Error('no matching lead fixture');
  return lead;
}

const MEMBER = OWNER_PERMISSIONS.filter((p) => p !== 'lead:configure');

beforeEach(() => {
  vi.mocked(toast).mockClear();
  localStorage.clear();
});

describe('LeadsScreen', () => {
  it('lists every lead in the hub order and marks the ones held by the signed-in member', async () => {
    renderWithApp(<LeadsScreen ws={WS} />);
    await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });
    expect(cardNames()).toEqual(names(LEADS));
    expect(within(list()).getAllByText('Bạn đang xử lý')).toHaveLength(LEADS.filter((lead) => lead.assignee === ME).length);
    expect(screen.getByRole('status').textContent).toBe(`${LEADS.length} khách tiềm năng · Xếp theo điểm`);
  });

  it('asks the hub for the status, holder and lowest score in the URL', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: '?status=drafted&assignee=me&minScore=0.5' });
    await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });
    const expected = LEADS.filter((lead) => lead.status === 'drafted' && lead.assignee === ME && (lead.score ?? 0) >= 0.5);
    expect(expected.length).toBeGreaterThan(0);
    expect(cardNames()).toEqual(names(expected));
    const read = fetcher.mock.calls.map(([path]) => path).find((path) => path.includes('/leads?'));
    expect(read).toContain('status=drafted');
    expect(read).toContain('assignee=me');
    expect(read).toContain('minScore=0.5');
    expect(filterTrigger('Trạng thái').textContent).toContain(VI.states.leadStatus.drafted);
    expect(filterTrigger('Người xử lý').textContent).toContain('Tôi đang xử lý');
    expect(filterTrigger('Điểm tối thiểu').textContent).toContain('Từ 50 điểm');
  });

  it('asks the hub for the channel and the time range in the URL', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const channel = LEADS[0]!.item.channel;
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?channel=${channel}&since=24h` });
    // The cut-off is measured from the real clock, so the fixture leads may all be older: read the request, not the rows.
    const read = await waitFor(() => {
      const path = fetcher.mock.calls.map(([called]) => called).find((called) => called.includes('/leads?'));
      expect(path).toBeDefined();
      return path!;
    });
    expect(read).toContain(`channel=${channel}`);
    expect(read).toMatch(/since=\d{4}-/);
    expect(filterTrigger('Kênh').textContent).toContain(channelName(channel, 'Diễn đàn'));
    expect(filterTrigger('Khoảng thời gian').textContent).toContain('24 giờ qua');
  });

  it('writes the filters to the URL, a teammate by member id', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { onUrlUpdate });
    await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });

    await chooseFilter(user, 'Trạng thái', VI.states.leadStatus.pending_approval);
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?status=pending_approval');
    await waitFor(() => expect(cardNames()).toEqual(names(LEADS.filter((lead) => lead.status === 'pending_approval'))));

    await chooseFilter(user, 'Người xử lý', TEAMMATE_NAME);
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe(`?status=pending_approval&assignee=${TEAMMATE}`);
    await waitFor(() => expect(cardNames()).toEqual(names(LEADS.filter((l) => l.status === 'pending_approval' && l.assignee === TEAMMATE))));

    await chooseFilter(user, 'Điểm tối thiểu', 'Từ 90 điểm');
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe(`?status=pending_approval&assignee=${TEAMMATE}&minScore=0.9`);
  });

  describe('on a phone', () => {
    const matchMedia = window.matchMedia;
    afterEach(() => {
      window.matchMedia = matchMedia;
    });

    it('filters from one sheet and shows the values in force as chips that remove them', async () => {
      stubViewportWidth(390);
      const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
      const user = userEvent.setup();
      renderWithApp(<LeadsScreen ws={WS} />, { onUrlUpdate });
      await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });

      await user.click(screen.getByRole('button', { name: 'Bộ lọc' }));
      const sheet = await screen.findByRole('dialog', { name: 'Bộ lọc' });
      const statuses = within(sheet).getByRole('group', { name: 'Trạng thái' });
      await user.click(within(statuses).getByRole('button', { name: VI.states.leadStatus.pending_approval }));
      expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?status=pending_approval');
      await user.click(within(within(sheet).getByRole('group', { name: 'Điểm tối thiểu' })).getByRole('button', { name: 'Từ 90 điểm' }));
      expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?status=pending_approval&minScore=0.9');

      await user.click(within(sheet).getByRole('button', { name: 'Xem kết quả' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByRole('button', { name: /^Bộ lọc\s*2 đang bật$/ })).toBeTruthy();

      const inForce = screen.getByRole('list', { name: 'Bộ lọc đang bật' });
      await user.click(within(inForce).getByRole('button', { name: `Bỏ lọc Trạng thái: ${VI.states.leadStatus.pending_approval}` }));
      expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?minScore=0.9');
      expect(screen.getByRole('button', { name: /^Bộ lọc\s*1 đang bật$/ })).toBeTruthy();
    });

    it('resets every filter from the sheet', async () => {
      stubViewportWidth(390);
      const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
      const user = userEvent.setup();
      renderWithApp(<LeadsScreen ws={WS} />, { onUrlUpdate, searchParams: '?status=drafted&assignee=me&minScore=0.5' });
      await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });

      await user.click(screen.getByRole('button', { name: /^Bộ lọc\s*3 đang bật$/ }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Bộ lọc' })).getByRole('button', { name: 'Đặt lại' }));
      expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
    });
  });

  it('clears every filter at once with the reset', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { onUrlUpdate, searchParams: '?status=drafted&assignee=me&minScore=0.5' });
    await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });

    await user.click(screen.getByRole('button', { name: 'Đặt lại bộ lọc' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
    expect(screen.queryByRole('button', { name: 'Đặt lại bộ lọc' })).toBeNull();
  });

  it('keeps a former member and an unlisted score from the URL as their own options', async () => {
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: '?assignee=e0000000-0000-4000-8000-0000000000ee&minScore=0.65' });
    await waitFor(() => expect(filterTrigger('Người xử lý').textContent).toContain('Thành viên cũ'));
    expect(filterTrigger('Điểm tối thiểu').textContent).toContain('Từ 65 điểm');
  });

  it('opens a lead with its post, score, draft and history, and closes it again', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    const [first] = LEADS;
    if (!first?.draft || !first.scoreBreakdown) throw new Error('the best lead should be scored and drafted');
    renderWithApp(<LeadsScreen ws={WS} />, { onUrlUpdate });
    await screen.findByRole('list', { name: 'Danh sách khách tiềm năng' });

    await user.click(cards()[0]!);
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe(`?lead=${first.id}`);
    expect(cards()[0]?.getAttribute('aria-current')).toBe('true');

    const panel = within(detail());
    await panel.findByRole('heading', { name: first.item.author ?? 'Ẩn danh' });
    expect(panel.getByRole('heading', { name: 'Bài viết' })).toBeTruthy();
    const open = panel.getByRole('link', { name: `Mở bài của ${first.item.author} trên ${channelName(first.item.channel, 'Diễn đàn')}` });
    expect(open.getAttribute('href')).toBe(first.item.url);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');

    expect(panel.getByText('Khách thật')).toBeTruthy();
    expect(panel.getByText(String(Math.round(first.scoreBreakdown.realClient * 100)), { selector: 'span.font-mono' })).toBeTruthy();
    expect((panel.getByRole('textbox', { name: 'Câu trả lời' }) as HTMLTextAreaElement).value).toBe(first.draft.text);

    const events = LEAD_DETAILS.get(first.id)?.events ?? [];
    const history = panel.getAllByRole('listitem').filter((item) => item.dataset.slot === 'timeline-item');
    expect(history).toHaveLength(events.length);
    // Latest first: the first entry is the last thing that happened, the last one the detection.
    const latest = events.at(-1);
    if (!latest) throw new Error('a lead always has a history');
    expect(within(history[0]!).getByRole('heading').textContent).toBe(VI.leads.detail.events[latest.kind]);
    expect(within(history.at(-1)!).getByRole('heading').textContent).toBe('Phát hiện');

    await user.click(panel.getByRole('button', { name: 'Đóng' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
  });

  it('claims a lead nobody holds against its version, then releases it', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(createFakeFetcher());
    const free = leadWhere((lead) => lead.assignee === null && lead.status === 'pending_approval');
    const author = free.item.author ?? 'Ẩn danh';
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${free.id}` });

    const panel = within(detail());
    await panel.findByText('Chưa ai xử lý khách này');
    await user.click(panel.getByRole('button', { name: 'Nhận xử lý' }));
    expect(toast).toHaveBeenCalledWith(`Bạn đã nhận xử lý khách ${author}`);
    const claim = fetcher.mock.calls.find(([path, init]) => path.endsWith('/claim') && init?.method === 'POST');
    expect(JSON.parse(String(claim?.[1]?.body))).toEqual({ version: free.version });
    await panel.findByText('Bạn đang xử lý khách này');
    const card = within(list()).getByRole('button', { name: new RegExp(` ${author} `) });
    await waitFor(() => expect(within(card).getByText('Bạn đang xử lý')).toBeTruthy());

    await user.click(panel.getByRole('button', { name: 'Trả lại' }));
    expect(toast).toHaveBeenCalledWith(`Đã trả lại khách ${author}`);
    await panel.findByText('Chưa ai xử lý khách này');
    expect(panel.getByRole('button', { name: 'Nhận xử lý' })).toBeTruthy();
  });

  it('reads the lead again when a claim lost the race', async () => {
    const user = userEvent.setup();
    const fake = createFakeFetcher();
    const free = leadWhere((lead) => lead.assignee === null && lead.status === 'pending_approval');
    const fetcher = vi.fn<typeof fake>((path, init) =>
      path.endsWith('/claim') ? Promise.resolve(Response.json({ error: { code: 'CONFLICT', message: 'Taken.' } }, { status: 409 })) : fake(path, init),
    );
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${free.id}` });
    const panel = within(detail());
    await panel.findByText('Chưa ai xử lý khách này');
    const reads = () => fetcher.mock.calls.filter(([path]) => path.endsWith(`/leads/${free.id}`)).length;
    const before = reads();
    await user.click(panel.getByRole('button', { name: 'Nhận xử lý' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Có người vừa cập nhật khách này, trang đã tải lại. (Thử lại nếu vẫn cần.)'));
    expect(reads()).toBeGreaterThan(before);
    expect(panel.queryByRole('alert')).toBeNull();
  });

  it('names the teammate who holds a lead; only an admin may release it', async () => {
    const held = leadWhere((lead) => lead.assignee === TEAMMATE && lead.status === 'pending_approval');
    const admin = renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${held.id}` });
    await within(detail()).findByText(`${TEAMMATE_NAME} đang xử lý khách này`);
    expect(within(detail()).getByRole('button', { name: 'Trả lại' })).toBeTruthy();
    admin.unmount();

    renderWithApp(<LeadsScreen ws={WS} />, { ...withPermissions(MEMBER), searchParams: `?lead=${held.id}` });
    const panel = within(detail());
    await panel.findByText(`${TEAMMATE_NAME} đang xử lý khách này`);
    expect(panel.queryByRole('button', { name: 'Trả lại' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Nhận xử lý' })).toBeNull();
  });

  it('offers no claim or release without lead:claim', async () => {
    const free = leadWhere((lead) => lead.assignee === null && lead.status === 'pending_approval');
    renderWithApp(<LeadsScreen ws={WS} />, { ...withPermissions(['workspace:read', 'lead:read']), searchParams: `?lead=${free.id}` });
    await within(detail()).findByText('Chưa ai xử lý khách này');
    expect(within(detail()).queryByRole('button', { name: 'Nhận xử lý' })).toBeNull();
  });

  it('says so for an unscored lead, and warns about a recently contacted author', async () => {
    const unscored = leadWhere((lead) => lead.score === null);
    const { unmount } = renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${unscored.id}` });
    await within(detail()).findByText('Khách này chưa được chấm điểm.');
    expect(within(detail()).getByPlaceholderText('Chưa có bản nháp: viết câu trả lời sẽ đăng.')).toBeTruthy();
    unmount();

    const contacted = leadWhere((lead) => lead.authorRecentlyContacted);
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${contacted.id}` });
    expect(await within(detail()).findByText('Đã liên hệ tác giả trong 7 ngày')).toBeTruthy();
  });

  it('shows where the approved comment stands: its error, or a way to resolve an unknown outcome', async () => {
    const failed = leadWhere((lead) => lead.post?.state === 'failed');
    const { unmount } = renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${failed.id}` });
    const status = await within(detail()).findByTestId('post-status');
    expect(within(status).getByText('Đăng lỗi')).toBeTruthy();
    expect(within(status).getByText('Mạng xã hội đã đăng xuất tài khoản này trên máy chạy Gomfeed. Mở ứng dụng Gomfeed trên máy đó, đăng nhập lại rồi chạy lại.')).toBeTruthy();
    // The code sits under "Details", out of the sentence.
    expect(within(status).queryByText(`Mã lỗi: ${failed.post?.error?.code}`)).toBeNull();
    await userEvent.setup().click(within(status).getByRole('button', { name: 'Chi tiết' }));
    expect(within(status).getByText(`Mã lỗi: ${failed.post?.error?.code}`)).toBeTruthy();
    unmount();

    const unknown = leadWhere((lead) => lead.post?.state === 'unknown');
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${unknown.id}` });
    const pending = await within(detail()).findByTestId('post-status');
    expect(within(pending).getByText('Lần 2')).toBeTruthy();
    expect(within(pending).getByRole('link', { name: 'Xử lý' }).getAttribute('href')).toBe(`/w/${WS}/outreach/unknown`);
  });

  it('shows no posting state for a lead nothing was approved for', async () => {
    const drafted = leadWhere((lead) => lead.status === 'drafted' && !lead.post);
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${drafted.id}` });
    await within(detail()).findByRole('textbox', { name: 'Câu trả lời' });
    expect(within(detail()).queryByTestId('post-status')).toBeNull();
  });

  it('says so when the picked lead does not exist', async () => {
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: '?lead=1e000000-0000-4000-8000-0000000000ff' });
    expect(await within(detail()).findByText('Không tìm thấy khách tiềm năng này')).toBeTruthy();
  });

  it('offers to clear filters that match nothing', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: '?status=stale&assignee=me', onUrlUpdate });
    await screen.findByText('Không có khách tiềm năng nào khớp bộ lọc');
    await user.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
    await waitFor(() => expect(cards()).toHaveLength(LEADS.length));
  });

  it('shows the loading, error and empty states', async () => {
    const loading = renderWithApp(<LeadsScreen ws={WS} />, { fetcher: createFakeFetcher('loading') });
    expect((await screen.findByRole('status')).textContent).toBe('Đang tải…');
    loading.unmount();

    const error = renderWithApp(<LeadsScreen ws={WS} />, { fetcher: createFakeFetcher('error') });
    // The code sits under "Details", out of the sentence.
    expect(screen.queryByText(/BUSY/)).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: BUSY')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    error.unmount();

    renderWithApp(<LeadsScreen ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa có khách tiềm năng nào')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xem bài viết' }).getAttribute('href')).toBe(`/w/${WS}/items`);
    // A first-use list previews its rows, as decoration only.
    expect(screen.getByText('Ví dụ').closest('[aria-hidden="true"]')).toBeTruthy();
    expect(screen.getByText('Lan Phạm').closest('[inert]')).toBeTruthy();
  });
});
