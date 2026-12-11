import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { INDUSTRY, INDUSTRY_PROPOSAL, LEAD_SETTINGS } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { LeadSettingsForm } from './lead-settings-form';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const NO_INDUSTRY = { ...LEAD_SETTINGS, industryId: null, industry: null, keywords: [], serviceProfile: { ...LEAD_SETTINGS.serviceProfile, services: [] } };

/** The fake hub, with the GET answers named by path replaced. */
function hub(overrides: Record<string, () => Response> = {}) {
  const base = createFakeFetcher();
  return vi.fn<HubFetcher>(async (path, init) => {
    const key = `${init?.method ?? 'GET'} ${path.replace(`/w/${WS}`, '')}`;
    const answer = overrides[key];
    return answer ? answer() : base(path, init);
  });
}

const bodiesOf = (fetcher: ReturnType<typeof hub>, method: string, suffix: string) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith(suffix) && init?.method === method).map(([, init]) => JSON.parse(String(init?.body)));

const tagsOf = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((item) => item.textContent);

const describeBox = () => screen.findByRole('textbox', { name: 'Bạn bán gì, tìm khách hàng nào?' });

describe('IndustryPicker', () => {
  it('uses a matching catalog industry and fills the empty keywords and services before the save', async () => {
    const user = userEvent.setup();
    const fetcher = hub({ 'GET /topics': () => Response.json(NO_INDUSTRY) });
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    expect(await screen.findByText(/Chưa có ngành/)).toBeTruthy();
    await user.type(await describeBox(), 'Nhận làm app và website theo yêu cầu');
    await user.click(screen.getByRole('button', { name: 'Gợi ý ngành' }));
    const card = await screen.findByRole('region', { name: 'Ngành có sẵn phù hợp' });
    expect(within(card).getByText(INDUSTRY.nameVi)).toBeTruthy();
    // The definition is English, written for scoring: a Vietnamese seller does not see it.
    expect(within(card).queryByText(INDUSTRY.leadDefinition, { exact: false })).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Dùng ngành này' }));
    expect(toast).toHaveBeenCalledWith('Đã chọn ngành, lưu cài đặt để áp dụng');
    expect(tagsOf('Từ khóa')).toEqual(INDUSTRY.defaultKeywords);
    await user.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt khách tiềm năng'));
    const [put] = bodiesOf(fetcher, 'PUT', '/topics');
    expect(put).toMatchObject({ industryId: INDUSTRY.id, keywords: INDUSTRY.defaultKeywords });
    expect(put.serviceProfile.services).toEqual(INDUSTRY.defaultServiceProfile.services);
    expect(bodiesOf(fetcher, 'POST', '/industries/suggest/stream')).toEqual([{ description: 'Nhận làm app và website theo yêu cầu' }]);
  });

  it('shows who is a lead in English to an English reader', async () => {
    const user = userEvent.setup();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher: hub({ 'GET /topics': () => Response.json(NO_INDUSTRY) }), locale: 'en' });
    await user.type(await screen.findByRole('textbox', { name: 'What do you sell, which customers do you look for?' }), 'We build apps and websites to order');
    await user.click(screen.getByRole('button', { name: 'Suggest an industry' }));
    const card = await screen.findByRole('region', { name: 'A matching industry' });
    expect(within(card).getByText(`Who is a lead: ${INDUSTRY.leadDefinition}`)).toBeTruthy();
  });

  it('fills empty exclude keywords from the industry, and keeps the ones the draft has', async () => {
    const user = userEvent.setup();
    const pick = async (excludeKeywords: string[]) => {
      const fetcher = hub({ 'GET /topics': () => Response.json({ ...NO_INDUSTRY, excludeKeywords }) });
      const view = renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
      await user.type(await describeBox(), 'Nhận làm app và website theo yêu cầu');
      await user.click(screen.getByRole('button', { name: 'Gợi ý ngành' }));
      const card = await screen.findByRole('region', { name: 'Ngành có sẵn phù hợp' });
      await user.click(within(card).getByRole('button', { name: 'Dùng ngành này' }));
      return view;
    };
    const empty = await pick([]);
    expect(tagsOf('Từ khóa loại trừ')).toEqual(INDUSTRY.defaultExcludeKeywords);
    empty.unmount();
    await pick(['bên em nhận']);
    expect(tagsOf('Từ khóa loại trừ')).toEqual(['bên em nhận']);
  });

  it('creates a new industry usable at once and keeps the saved keywords', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const box = await describeBox();
    await user.clear(box);
    await user.type(box, 'Studio chụp ảnh cưới ở Đà Lạt');
    await user.click(screen.getByRole('button', { name: 'Gợi ý ngành' }));
    const card = await screen.findByRole('region', { name: 'Đề xuất ngành mới' });
    await user.click(within(card).getByRole('button', { name: 'Tạo ngành này' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã tạo ngành'));
    expect(bodiesOf(fetcher, 'POST', '/industries')).toEqual([{ profile: INDUSTRY_PROPOSAL }]);
    expect(screen.getByText(INDUSTRY_PROPOSAL.nameVi)).toBeTruthy();
    expect(screen.queryByText('Chờ duyệt')).toBeNull();
    expect(tagsOf('Từ khóa')).toEqual(LEAD_SETTINGS.keywords);
  });

  it('starts the description from the saved services and refuses one too short', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher });
    const box = await describeBox();
    expect(box).toHaveProperty('value', LEAD_SETTINGS.serviceProfile.services.join(', '));
    await user.clear(box);
    await user.type(box, 'app');
    await user.click(screen.getByRole('button', { name: 'Gợi ý ngành' }));
    expect(await screen.findByText('Mô tả cần ít nhất 10 ký tự')).toBeTruthy();
    expect(bodiesOf(fetcher, 'POST', '/industries/suggest/stream')).toEqual([]);
  });

  it('says why the hub refused a suggestion', async () => {
    const user = userEvent.setup();
    const limited = () => Response.json({ error: { code: 'RATE_LIMITED', message: 'Ten suggestions a day.' } }, { status: 429 });
    renderWithApp(<LeadSettingsForm ws={WS} />, { fetcher: hub({ 'POST /industries/suggest/stream': limited }) });
    await describeBox();
    await user.click(screen.getByRole('button', { name: 'Gợi ý ngành' }));
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText('Có quá nhiều lượt trong thời gian ngắn. Đợi một lát rồi thử lại.')).toBeTruthy();
    expect(screen.queryByText(/RATE_LIMITED|Ten suggestions/)).toBeNull();
    await user.click(alert.getByRole('button', { name: 'Chi tiết' }));
    expect(alert.getByText('Mã lỗi: RATE_LIMITED')).toBeTruthy();
  });

  it('shows the industry but offers no suggestion without lead:configure', async () => {
    renderWithApp(<LeadSettingsForm ws={WS} />, withPermissions(['workspace:read', 'lead:read']));
    expect(await screen.findByText(INDUSTRY.nameVi)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gợi ý ngành' })).toBeNull();
  });
});
