import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { LEAD_SETTINGS } from '@/test/fixtures/settings';
import { SOURCE_ID } from '@/test/fixtures/sources';
import { ME, TEAMMATE } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { chooseOption } from '@/test/select';
import { TEST_ME, TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { LeadSettingsForm } from './lead-settings-form';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const recording = () => vi.fn<HubFetcher>(createFakeFetcher());
const puts = (fetcher: ReturnType<typeof recording>) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith('/topics') && init?.method === 'PUT').map(([, init]) => JSON.parse(String(init?.body)));
const countReads = (fetcher: ReturnType<typeof recording>) => fetcher.mock.calls.filter(([path]) => path.endsWith('/topics/exclusions')).length;
const tagsOf = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((item) => item.textContent);

describe('LeadSettingsForm', () => {
  it('shows the saved keywords, threshold and the rule of a source', async () => {
    renderWithApp(<LeadSettingsForm ws={WS} />);
    const keywords = await screen.findByRole('list', { name: 'Từ khóa' });
    expect(within(keywords).getAllByRole('listitem').map((item) => item.textContent)).toEqual(LEAD_SETTINGS.keywords);
    expect(screen.getByRole('spinbutton', { name: 'Điểm tối thiểu để soạn trả lời (%)' })).toHaveProperty('value', '60');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Người nhận khách từ Nhóm tuyển dụng chính' }).textContent).toContain('Lê Quốc Huy'));
    expect(screen.getByRole('combobox', { name: 'Người nhận khách từ Reddit · bảng tin' }).textContent).toContain('Kho chung');
  });

  it('saves the whole settings with a new threshold and an assignment rule', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const score = await screen.findByRole('spinbutton', { name: 'Điểm tối thiểu để soạn trả lời (%)' });
    expect(screen.getByRole('button', { name: 'Lưu cài đặt' }).matches(':disabled')).toBe(true);
    await user.clear(score);
    await user.type(score, '80');
    await chooseOption(user, screen.getByRole('combobox', { name: 'Người nhận khách từ Reddit · bảng tin' }), TEST_ME.user.name);
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
    const [body] = puts(fetcher);
    expect(body).toMatchObject({ industryId: LEAD_SETTINGS.industryId, keywords: LEAD_SETTINGS.keywords, minScore: 0.8, staleAfterHours: 72 });
    expect(body.assignmentRules).toEqual(
      expect.arrayContaining([
        { sourceId: SOURCE_ID.facebookFreelance, memberId: TEAMMATE },
        { sourceId: SOURCE_ID.redditFeed, memberId: ME },
      ]),
    );
  });

  it('saves the language the lead reasons are written in', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const language = await screen.findByRole('combobox', { name: 'Ngôn ngữ phân tích' });
    expect(language.textContent).toContain('Tiếng Việt');
    await chooseOption(user, language, 'Tiếng Anh');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
    expect(puts(fetcher)[0]).toMatchObject({ language: 'en' });
  });

  it('does not send a threshold out of range', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const score = await screen.findByRole('spinbutton', { name: 'Điểm tối thiểu để soạn trả lời (%)' });
    await user.clear(score);
    await user.type(score, '200');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    expect(await screen.findByText('Nhập một số từ 0 đến 100')).toBeTruthy();
    expect(puts(fetcher)).toEqual([]);
  });

  it('ignores a keyword shorter than the hub takes, and saves one typed but not yet added', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const keywords = await screen.findByRole('textbox', { name: 'Từ khóa' });
    await user.type(keywords, 'x{Enter}');
    expect(screen.queryByRole('button', { name: 'Bỏ x' })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Khu vực phục vụ' }), 'Hà Nội');
    await user.type(keywords, 'phần mềm kho');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(puts(fetcher)).toHaveLength(1));
    expect(puts(fetcher)[0].keywords).toEqual(['làm app', 'thuê dev', 'phần mềm kho']);
  });

  it('adds tags by Enter and pasting without submitting, removes one, and saves the served area', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const keywords = await screen.findByRole('textbox', { name: 'Từ khóa' });
    await user.type(keywords, 'app bán hàng{Enter}');
    expect(puts(fetcher)).toEqual([]);
    expect(keywords).toHaveProperty('value', '');
    await user.click(keywords);
    await user.paste('web, App bán hàng\nchatbot');
    await user.click(screen.getByRole('button', { name: 'Bỏ thuê dev' }));
    const services = screen.getByRole('textbox', { name: 'Dịch vụ' });
    await user.type(services, 'Bảo trì');
    await user.click(screen.getAllByRole('button', { name: 'Thêm' })[1]!);
    await user.type(screen.getByRole('textbox', { name: 'Khu vực phục vụ' }), 'TP.HCM');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
    const [body] = puts(fetcher);
    expect(body.keywords).toEqual(['làm app', 'app bán hàng', 'web', 'chatbot']);
    expect(body.serviceProfile).toMatchObject({ services: [...LEAD_SETTINGS.serviceProfile.services, 'Bảo trì'], area: 'TP.HCM' });
  });

  it('shows the saved exclude keywords and how many recent posts each kept out', async () => {
    renderWithApp(<LeadSettingsForm ws={WS} />);
    await screen.findByRole('list', { name: 'Từ khóa loại trừ' });
    expect(tagsOf('Từ khóa loại trừ')).toEqual(LEAD_SETTINGS.excludeKeywords);
    const counts = await screen.findByRole('list', { name: 'Số bài bị loại trong 72 giờ qua' });
    // A word that kept nothing out is left out of the list.
    expect(within(counts).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['«tuyển dev»: 12 bài trong 72 giờ qua']);
    expect(screen.queryByText('Số bài sẽ cập nhật sau khi lưu.')).toBeNull();
  });

  it('lists the words that kept most posts out first, and says when none kept any out', async () => {
    const base = createFakeFetcher();
    const answer = (items: { keyword: string; posts: number }[]) =>
      vi.fn<HubFetcher>((path, init) => (path.endsWith('/topics/exclusions') ? Promise.resolve(Response.json({ windowHours: 48, items })) : base(path, init)));
    const { unmount } = renderWithApp(<LeadSettingsForm ws={WS} />, {
      fetcher: answer([
        { keyword: 'tuyển dev', posts: 1 },
        { keyword: 'nhận làm app', posts: 5 },
      ]),
    });
    const counts = await screen.findByRole('list', { name: 'Số bài bị loại trong 48 giờ qua' });
    expect(within(counts).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['«nhận làm app»: 5 bài trong 48 giờ qua', '«tuyển dev»: 1 bài trong 48 giờ qua']);
    unmount();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher: answer([{ keyword: 'tuyển dev', posts: 0 }]) });
    expect(await screen.findByText('Chưa từ nào loại bài nào trong 48 giờ qua.')).toBeTruthy();
  });

  it('adds and removes exclude keywords, saves the list and reads the counts again', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const excludes = await screen.findByRole('textbox', { name: 'Từ khóa loại trừ' });
    await screen.findByRole('list', { name: 'Số bài bị loại trong 72 giờ qua' });
    await user.type(excludes, 'bên em nhận{Enter}');
    await user.click(screen.getByRole('button', { name: 'Bỏ nhận làm app' }));
    expect(tagsOf('Từ khóa loại trừ')).toEqual(['tuyển dev', 'bên em nhận']);
    // The counts are still those of the saved list.
    expect(screen.getByText('Số bài sẽ cập nhật sau khi lưu.')).toBeTruthy();
    expect(countReads(fetcher)).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
    expect(puts(fetcher)[0]).toMatchObject({ keywords: LEAD_SETTINGS.keywords, excludeKeywords: ['tuyển dev', 'bên em nhận'] });
    await waitFor(() => expect(countReads(fetcher)).toBe(2));
    expect(screen.queryByText('Số bài sẽ cập nhật sau khi lưu.')).toBeNull();
  });

  it('keeps the form usable when the counts do not load', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const fetcher = vi.fn<HubFetcher>((path, init) =>
      path.endsWith('/topics/exclusions') ? Promise.resolve(Response.json({ error: { code: 'INTERNAL', message: 'down' } }, { status: 500 })) : base(path, init),
    );
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    expect(await screen.findByText('Không tải được số bài bị loại.')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Từ khóa loại trừ' }), 'bên em nhận{Enter}');
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
  });

  it('is read only without lead:configure', async () => {
    renderWithApp(<LeadSettingsForm ws={WS} />, withPermissions(['workspace:read', 'lead:read']));
    // Tags show without remove buttons or a field to add one; the fieldset disables the rest.
    expect(await screen.findByRole('list', { name: 'Từ khóa' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Từ khóa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bỏ thuê dev' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Khu vực phục vụ' }).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Lưu cài đặt' })).toBeNull();
    expect(screen.getByText('Chỉ chủ sở hữu và quản trị viên được đổi cài đặt khách tiềm năng.')).toBeTruthy();
  });

  it('shows the exclude keywords but not the counts without lead:configure', async () => {
    const fetcher = recording();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher, ...withPermissions(['workspace:read', 'lead:read']) });
    expect(await screen.findByRole('list', { name: 'Từ khóa loại trừ' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Từ khóa loại trừ' })).toBeNull();
    expect(screen.queryByRole('list', { name: /Số bài bị loại/ })).toBeNull();
    expect(countReads(fetcher)).toBe(0);
  });
});
