import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { WORKSPACE_SETTINGS } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { WorkspaceSettingsForm } from './workspace-settings-form';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const recording = (base: HubFetcher = createFakeFetcher()) => vi.fn<HubFetcher>(base);
const patches = (fetcher: ReturnType<typeof recording>) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith('/settings/workspace') && init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init?.body)));

describe('WorkspaceSettingsForm', () => {
  it('puts the saved name and time zone in the markup, before the form takes over the fields', async () => {
    renderWithApp(<WorkspaceSettingsForm ws={WS} />);
    expect((await screen.findByRole('textbox', { name: 'Tên' })).getAttribute('value')).toBe(WORKSPACE_SETTINGS.name);
    expect(screen.getByRole('combobox', { name: 'Múi giờ' }).getAttribute('value')).toBe(WORKSPACE_SETTINGS.timezone);
  });

  it('sends only the field that changed and tells the member it saved', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<WorkspaceSettingsForm ws={WS} />, { fetcher });
    const name = await screen.findByRole('textbox', { name: 'Tên' });
    expect(name).toHaveProperty('value', WORKSPACE_SETTINGS.name);
    const save = screen.getByRole('button', { name: 'Lưu thay đổi' });
    expect(save).toHaveProperty('disabled', true);

    await user.clear(name);
    await user.type(name, 'Gomfeed Lab');
    await user.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu cài đặt'));
    expect(patches(fetcher)).toEqual([{ name: 'Gomfeed Lab' }]);
    expect(name).toHaveProperty('value', 'Gomfeed Lab');
    expect(fetcher.mock.calls.some(([path]) => path.endsWith('/me'))).toBe(true);
  });

  it('refuses an empty name and a time zone that does not exist, in its own words', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<WorkspaceSettingsForm ws={WS} />, { fetcher });
    await user.clear(await screen.findByRole('textbox', { name: 'Tên' }));
    const zone = screen.getByRole('combobox', { name: 'Múi giờ' });
    await user.clear(zone);
    await user.type(zone, 'Mars/Olympus');
    await user.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await screen.findByText('Bắt buộc')).toBeTruthy();
    expect(screen.getByText('Chọn múi giờ trong danh sách, ví dụ Asia/Ho_Chi_Minh (giờ Việt Nam)')).toBeTruthy();
    expect(patches(fetcher)).toEqual([]);
  });

  it('shows the refusal of the hub above the fields', async () => {
    const user = userEvent.setup();
    const refuse: HubFetcher = (path, init) =>
      init?.method === 'PATCH'
        ? Promise.resolve(Response.json({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }, { status: 403 }))
        : createFakeFetcher()(path, init);
    renderWithApp(<WorkspaceSettingsForm ws={WS} />, { fetcher: refuse });
    const name = await screen.findByRole('textbox', { name: 'Tên' });
    await user.type(name, '!');
    await user.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });

  it('is read only for a member who may not change the workspace', async () => {
    renderWithApp(<WorkspaceSettingsForm ws={WS} />, withPermissions(['workspace:read']));
    expect(await screen.findByRole('textbox', { name: 'Tên' })).toHaveProperty('readOnly', true);
    expect(screen.queryByRole('button', { name: 'Lưu thay đổi' })).toBeNull();
    expect(screen.getByText('Chỉ chủ sở hữu và quản trị viên được đổi các cài đặt này.')).toBeTruthy();
    // The last update is shown in words; the internal slug is not a seller's concern.
    expect(screen.getByText(/^Cập nhật lần cuối /)).toBeTruthy();
    expect(screen.queryByText(WORKSPACE_SETTINGS.slug, { exact: false })).toBeNull();
  });

  it('offers a retry when the settings cannot be read', async () => {
    renderWithApp(<WorkspaceSettingsForm ws={WS} />, { fetcher: createFakeFetcher('error') });
    expect(await screen.findByRole('button', { name: /Thử lại/ })).toBeTruthy();
  });
});
