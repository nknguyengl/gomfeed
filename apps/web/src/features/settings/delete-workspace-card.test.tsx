import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { isDeletingHere, unmarkDeletingHere } from '@/lib/deleted-here';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { WORKSPACE_SETTINGS } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { DeleteWorkspaceCard } from './delete-workspace-card';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  unmarkDeletingHere(WS);
});

const WS = TEST_WORKSPACE_ID;
const OWNER = withPermissions(['workspace:read', 'organization:update', 'organization:delete']);
const recording = () => vi.fn<HubFetcher>(createFakeFetcher());
const deletes = (fetcher: ReturnType<typeof recording>) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith('/delete') && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Xóa không gian làm việc…' }));
  return {
    name: screen.getByRole('textbox', { name: `Gõ lại tên “${WORKSPACE_SETTINGS.name}” để xác nhận` }),
    confirm: screen.getByRole('button', { name: 'Xóa vĩnh viễn' }),
  };
}

describe('DeleteWorkspaceCard', () => {
  it('is not shown to a member who may not delete the workspace', async () => {
    renderWithApp(<DeleteWorkspaceCard ws={WS} />, withPermissions(['workspace:read', 'organization:update']));
    await waitFor(() => expect(screen.queryByText('Mọi thành viên', { exact: false })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Xóa không gian làm việc…' })).toBeNull();
  });

  it('keeps the delete button off until the name matches', async () => {
    const user = userEvent.setup();
    renderWithApp(<DeleteWorkspaceCard ws={WS} />, OWNER);
    const { name, confirm } = await openDialog(user);
    expect(confirm).toHaveProperty('disabled', true);
    await user.type(name, 'Gomfeed');
    expect(confirm).toHaveProperty('disabled', true);
    await user.type(name, ' Studio');
    expect(confirm).toHaveProperty('disabled', false);
  });

  it('sends the name, then goes into the app', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<DeleteWorkspaceCard ws={WS} />, { ...OWNER, fetcher });
    const { name, confirm } = await openDialog(user);
    await user.type(name, WORKSPACE_SETTINGS.name);
    await user.click(confirm);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/app'));
    expect(deletes(fetcher)).toEqual([{ name: WORKSPACE_SETTINGS.name }]);
    expect(toast).toHaveBeenCalledWith(`Đã xóa “${WORKSPACE_SETTINGS.name}”`);
    expect(isDeletingHere(WS)).toBe(true);
  });
});
