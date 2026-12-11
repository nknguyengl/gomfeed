import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SYSTEM_INDUSTRIES, SYSTEM_INDUSTRY_SOURCES } from '@/test/fixtures/system';
import { renderWithApp } from '@/test/render';
import { hubJson, systemWriteFetcher } from '@/test/system-writes';

import { IndustryActions } from './industry-actions';
import { IndustryProfileForm } from './industry-profile-form';
import { AddIndustrySourceButton, parseParamLines, SyncIndustrySourcesButton } from './industry-source-actions';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const APPROVED = SYSTEM_INDUSTRIES[0]!;
const PENDING = SYSTEM_INDUSTRIES[1]!;
/** An industry as a write answers it: the row, without its profile. */
function rowOf({ scoreCriteria: _c, defaultKeywords: _k, defaultExcludeKeywords: _e, defaultServiceProfile: _s, leadDefinition: _l, ...row }: typeof PENDING) {
  return row;
}
const PENDING_ROW = rowOf(PENDING);

describe('IndustryActions', () => {
  it('approves a pending industry with the reason', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { ...PENDING_ROW, status: 'approved', reviewedAt: PENDING.createdAt, reviewedBy: 'web:admin' }));
    renderWithApp(<IndustryActions industry={PENDING} onEdit={() => {}} />, { fetcher });
    await user.click(screen.getByRole('button', { name: 'Duyệt' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.type(dialog.getByLabelText('Lý do'), 'ngành có thật');
    await user.click(dialog.getByRole('button', { name: 'Duyệt' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã duyệt Chụp ảnh cưới'));
    expect(writes).toEqual([{ method: 'POST', path: `/system/industries/${PENDING.id}/review`, body: { decision: 'approved', reason: 'ngành có thật' } }]);
  });

  it('offers review only while pending', () => {
    renderWithApp(<IndustryActions industry={APPROVED} onEdit={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ngừng dùng' })).toBeTruthy();
  });

  it('turns the priority of an approved industry off with the reason', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { industry: { ...rowOf(APPROVED), priority: false }, changed: ['priority'] }));
    renderWithApp(<IndustryActions industry={APPROVED} onEdit={() => {}} />, { fetcher });
    await user.click(screen.getByRole('button', { name: 'Bỏ ưu tiên' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.type(dialog.getByLabelText('Lý do'), 'đã đủ khách');
    await user.click(dialog.getByRole('button', { name: 'Bỏ ưu tiên' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã bỏ ưu tiên cho ${APPROVED.nameVi}`));
    expect(writes).toEqual([{ method: 'PATCH', path: `/system/industries/${APPROVED.id}/priority`, body: { priority: false, reason: 'đã đủ khách' } }]);
  });

  it('offers priority and a group search on an approved industry only', () => {
    renderWithApp(<IndustryActions industry={{ ...APPROVED, priority: false, workspaces: 0 }} onEdit={() => {}} />);
    expect(screen.getByRole('button', { name: 'Đặt ưu tiên' })).toBeTruthy();
    // Neither priority nor in use: the finder would refuse it.
    expect(screen.queryByRole('button', { name: 'Yêu cầu tìm' })).toBeNull();
  });

  it('offers neither priority nor a group search while pending', () => {
    renderWithApp(<IndustryActions industry={PENDING} onEdit={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Đặt ưu tiên' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yêu cầu tìm' })).toBeNull();
  });

  it('asks for a group search of the industry shown', async () => {
    const user = userEvent.setup();
    renderWithApp(<IndustryActions industry={APPROVED} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Yêu cầu tìm' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await waitFor(() => expect(dialog.getByRole('combobox', { name: 'Ngành' }).textContent).toContain(APPROVED.nameVi));
  });
});

describe('IndustryProfileForm', () => {
  it('shows what is wrong before asking for a reason, then sends the whole profile', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { industry: rowOf(APPROVED), changed: ['leadDefinition'] }));
    renderWithApp(<IndustryProfileForm industry={APPROVED} onClose={onClose} />, { fetcher });
    const form = within(screen.getByRole('form', { name: 'Sửa hồ sơ ngành' }));
    const lead = form.getByLabelText('Định nghĩa lead');

    await user.clear(lead);
    await user.type(lead, 'quá ngắn');
    await user.click(form.getByRole('button', { name: 'Lưu hồ sơ' }));
    expect(lead.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alertdialog')).toBeNull();

    const next = 'Một người đang tìm nơi làm dịch vụ và hỏi giá cụ thể.';
    await user.clear(lead);
    await user.type(lead, next);
    await user.click(form.getByRole('button', { name: 'Lưu hồ sơ' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/Thay đổi: định nghĩa lead\./)).toBeTruthy();
    await user.type(dialog.getByLabelText('Lý do'), 'rõ hơn');
    await user.click(dialog.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method: 'PATCH', path: `/system/industries/${APPROVED.id}`, body: { reason: 'rõ hơn' } });
    const { profile } = writes[0]!.body as { profile: Record<string, unknown> };
    expect(profile).toMatchObject({ nameVi: APPROVED.nameVi, leadDefinition: next, defaultKeywords: APPROVED.defaultKeywords });
  });

  it('edits the default exclude keywords and saves them with the profile', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { industry: rowOf(APPROVED), changed: ['defaultExcludeKeywords'] }));
    renderWithApp(<IndustryProfileForm industry={APPROVED} onClose={() => {}} />, { fetcher });
    const form = within(screen.getByRole('form', { name: 'Sửa hồ sơ ngành' }));
    const list = form.getByRole('list', { name: 'Từ khóa loại trừ mặc định' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(APPROVED.defaultExcludeKeywords);

    await user.click(form.getByRole('button', { name: 'Bỏ nhận làm app' }));
    await user.type(form.getByRole('textbox', { name: 'Từ khóa loại trừ mặc định' }), 'bên em nhận{Enter}');
    await user.click(form.getByRole('button', { name: 'Lưu hồ sơ' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/Thay đổi: từ khóa loại trừ mặc định\./)).toBeTruthy();
    await user.type(dialog.getByLabelText('Lý do'), 'loại bài tuyển dụng');
    await user.click(dialog.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(writes).toHaveLength(1));
    const { profile } = writes[0]!.body as { profile: Record<string, unknown> };
    expect(profile).toMatchObject({ defaultKeywords: APPROVED.defaultKeywords, defaultExcludeKeywords: ['tuyển dev', 'bên em nhận'] });
  });
});

describe('parseParamLines', () => {
  it('reads one key=value a line and refuses anything else', () => {
    expect(parseParamLines('')).toEqual({});
    expect(parseParamLines('url = https://facebook.com/groups/spa\n\nname=spa')).toEqual({ url: 'https://facebook.com/groups/spa', name: 'spa' });
    expect(parseParamLines('no equals sign')).toBeNull();
    expect(parseParamLines('=value')).toBeNull();
  });
});

describe('industry source actions', () => {
  it('counts the workspaces the catalog serves, writing nothing into them', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { industryId: APPROVED.id, workspaces: 1 }));
    renderWithApp(<SyncIndustrySourcesButton industryId={APPROVED.id} />, { fetcher });
    await user.click(screen.getByRole('button', { name: 'Kiểm tra phạm vi' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(await dialog.findByText(/không gian của ngành nhận bài từ các nguồn đang bật qua việc phát bài\. Không ghi gì vào không gian\./)).toBeTruthy();
    await user.type(dialog.getByLabelText('Lý do'), 'thêm nhóm mới');
    await user.click(dialog.getByRole('button', { name: 'Kiểm tra' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('1 không gian đang nhận bài từ danh mục này'));
    expect(writes).toEqual([{ method: 'POST', path: `/system/industries/${APPROVED.id}/sources/sync`, body: { reason: 'thêm nhóm mới' } }]);
  });

  it('adds a source with its parameters and refuses a malformed line', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(201, SYSTEM_INDUSTRY_SOURCES[0]));
    renderWithApp(<AddIndustrySourceButton industryId={APPROVED.id} />, { fetcher });
    await user.click(screen.getByRole('button', { name: 'Thêm nguồn' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Thêm nguồn' });
    await user.type(dialog.getByLabelText('Hành động'), 'group');
    await user.type(dialog.getByLabelText('Tham số'), 'nhóm spa');
    expect(dialog.getByText('Tham số chưa đúng dạng key=value.')).toBeTruthy();
    await user.clear(dialog.getByLabelText('Tham số'));
    await user.type(dialog.getByLabelText('Tham số'), 'url=https://facebook.com/groups/spa');
    await user.type(dialog.getByLabelText('Lý do'), 'nhóm tốt');
    await user.click(confirm);

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thêm nguồn'));
    expect(writes).toEqual([
      {
        method: 'POST',
        path: `/system/industries/${APPROVED.id}/sources`,
        body: { channel: 'facebook', action: 'group', params: { url: 'https://facebook.com/groups/spa' }, reason: 'nhóm tốt' },
      },
    ]);
  });
});
