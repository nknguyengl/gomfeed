import { LEAD_MARKS_PER_DAY } from '@gomfeed/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { cacheText } from '@/test/cache-text';
import { createFakeFetcher, FAKE_API_KEY } from '@/test/fake-fetcher';
import { API_KEYS } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

import { ApiKeysSettings } from './api-keys-settings';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const recording = (mode?: 'empty') => vi.fn<HubFetcher>(createFakeFetcher(mode));
const bodiesOf = (fetcher: ReturnType<typeof recording>, method: string) =>
  fetcher.mock.calls.filter(([, init]) => init?.method === method).map(([path, init]) => [path, init?.body ? JSON.parse(String(init.body)) : null]);

const withPermissions = (keep: (permission: string) => boolean) => ({
  ...TEST_ME,
  workspaces: TEST_ME.workspaces.map((w) => ({ ...w, permissions: w.permissions.filter(keep) })),
});

const openCreate = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Tạo khóa' }));
  return within(await screen.findByRole('dialog', { name: 'Tạo khóa cho trợ lý AI' }));
};

describe('ApiKeysSettings', () => {
  it('lists every key with its rights, maker, last use and expiry for an owner', async () => {
    renderWithApp(<ApiKeysSettings ws={WS} />);
    const table = await screen.findByRole('table', { name: 'Danh sách khóa' });
    const rows = within(table).getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(rows).toHaveLength(API_KEYS.length);
    expect(rows[0]).toContain('Đọc, Sửa nháp');
    expect(rows[1]).toContain('Đã hết hạn');
    expect(rows[1]).toContain('Chưa dùng');
    expect(rows[2]).toMatch(/Đánh dấu bỏ qua \/ đã đăng.*Lê Quốc Huy.*Không hết hạn/);
    expect(screen.getByText(/sẽ đọc được nội dung bài và tên người đăng/)).toBeTruthy();
  });

  it('says there is no key yet', async () => {
    renderWithApp(<ApiKeysSettings ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa có khóa nào.')).toBeTruthy();
  });

  it('creates a read-only key by default and shows it once, with the Claude Code command', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    const { queryClient } = renderWithApp(<ApiKeysSettings ws={WS} />, { fetcher });
    const form = await openCreate(user);
    await user.type(form.getByRole('textbox', { name: 'Tên khóa' }), ' Laptop ');
    await user.click(form.getByRole('button', { name: 'Tạo khóa' }));

    const shown = await screen.findByRole('dialog', { name: 'Khóa Laptop' });
    expect(bodiesOf(fetcher, 'POST')).toEqual([[`/w/${WS}/api-keys`, { name: 'Laptop', scopes: ['read'], expiresInDays: 90 }]]);
    expect(within(shown).getByTestId('api-key-secret').textContent).toBe(FAKE_API_KEY);
    expect(within(shown).getByTestId('api-key-command').textContent).toBe(
      `claude mcp add --transport http gomfeed ${window.location.origin}/api/mcp --header "Authorization: Bearer ${FAKE_API_KEY}"`,
    );
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Khóa Laptop' })).toBeTruthy();
    await user.click(within(shown).getByRole('button', { name: 'Xong' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.innerHTML).not.toContain(FAKE_API_KEY);
    await waitFor(() => expect(cacheText(queryClient)).not.toContain(FAKE_API_KEY));
  });

  it('asks for each writing right by itself and warns that a mark cannot be undone', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<ApiKeysSettings ws={WS} />, { fetcher });
    const form = await openCreate(user);
    expect(form.getByText(`Không hoàn lại được. Mỗi khóa đánh dấu tối đa ${LEAD_MARKS_PER_DAY} khách mỗi ngày.`)).toBeTruthy();
    await user.type(form.getByRole('textbox', { name: 'Tên khóa' }), 'Đủ quyền');
    await user.click(form.getByRole('checkbox', { name: 'Sửa nháp' }));
    await user.click(form.getByRole('checkbox', { name: 'Đánh dấu bỏ qua / đã đăng' }));
    await user.click(form.getByRole('button', { name: 'Tạo khóa' }));
    await screen.findByRole('dialog', { name: 'Khóa Đủ quyền' });
    expect(bodiesOf(fetcher, 'POST')[0]?.[1]).toMatchObject({ scopes: ['read', 'draft', 'mark'] });
  });

  it('offers a viewer no writing right, and no column of who made each key', async () => {
    const user = userEvent.setup();
    const viewer = withPermissions((p) => !p.startsWith('draft:') && p !== 'apiKey:manage');
    renderWithApp(<ApiKeysSettings ws={WS} />, { me: viewer });
    expect(within(await screen.findByRole('table')).queryByRole('columnheader', { name: 'Người tạo' })).toBeNull();
    const form = await openCreate(user);
    expect(form.queryAllByRole('checkbox')).toEqual([]);
  });

  it('needs a name, and keeps the form open with the reason when the hub refuses', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const fetcher = vi.fn<HubFetcher>((path, init) =>
      init?.method === 'POST' ? Promise.resolve(Response.json({ error: { code: 'CONFLICT', message: 'You already have 10 working API keys' } }, { status: 409 })) : base(path, init),
    );
    renderWithApp(<ApiKeysSettings ws={WS} />, { fetcher });
    const form = await openCreate(user);
    await user.click(form.getByRole('button', { name: 'Tạo khóa' }));
    expect(form.getByText('Bắt buộc')).toBeTruthy();
    expect(bodiesOf(fetcher, 'POST')).toEqual([]);
    await user.type(form.getByRole('textbox', { name: 'Tên khóa' }), 'Laptop');
    await user.click(form.getByRole('button', { name: 'Tạo khóa' }));
    expect(await form.findByRole('alert')).toBeTruthy();
    expect(form.getByRole('textbox', { name: 'Tên khóa' })).toHaveProperty('value', 'Laptop');
  });

  it('revokes a key after a confirmation that names whose it is', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<ApiKeysSettings ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Thu hồi Trợ lý của Huy' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/Đây là khóa của Lê Quốc Huy/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thu hồi khóa Trợ lý của Huy'));
    expect(bodiesOf(fetcher, 'DELETE')).toEqual([[`/w/${WS}/api-keys/${API_KEYS[2]?.id}`, null]]);
  });
});
