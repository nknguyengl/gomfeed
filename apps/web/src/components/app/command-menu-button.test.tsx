import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider, THEME_STORAGE_KEY } from '@/providers/theme-provider';
import { renderWithApp, type RenderWithAppOptions } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';

import { CommandMenuButton } from './command-menu-button';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

function renderButton(options?: RenderWithAppOptions) {
  return renderWithApp(
    <ThemeProvider>
      <CommandMenuButton ws={TEST_WORKSPACE_ID} />
    </ThemeProvider>,
    options,
  );
}

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('CommandMenuButton', () => {
  it('opens on Ctrl+K and goes to the picked screen', async () => {
    const user = userEvent.setup();
    renderButton();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Menu lệnh' });
    await user.click(within(dialog).getByRole('option', { name: 'Nhật ký hoạt động' }));
    expect(push).toHaveBeenCalledWith(`/w/${TEST_WORKSPACE_ID}/audit`);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lists only the screens the member may open, and no language switch', async () => {
    const permissions = ['workspace:read', 'lead:read'] as typeof TEST_WORKSPACE.permissions;
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, permissions } : w)) };
    const user = userEvent.setup();
    renderButton({ me, workspace: { ...TEST_WORKSPACE, permissions } });
    await user.click(screen.getByRole('button', { name: /Tìm kiếm/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('option', { name: 'Thành viên' })).toBeTruthy();
    for (const name of ['LLM', 'Tích hợp', 'Giới hạn', 'Nhật ký hoạt động', 'English', 'Tiếng Việt']) {
      expect(within(dialog).queryByRole('option', { name })).toBeNull();
    }
  });

  it('filters by what is typed and changes the theme', async () => {
    const user = userEvent.setup();
    renderButton();
    await user.click(screen.getByRole('button', { name: /Tìm kiếm/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox'), 'tối');
    expect(within(dialog).queryByRole('option', { name: 'Nguồn' })).toBeNull();
    await user.click(within(dialog).getByRole('option', { name: 'Tối' }));
    await vi.waitFor(() => expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark'));
  });
});
