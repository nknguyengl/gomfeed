import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SYSTEM_WORKSPACES, systemWorkspaceDetail } from '@/test/fixtures/system';
import { renderWithApp } from '@/test/render';
import { hubJson, systemWriteFetcher } from '@/test/system-writes';

import { WorkspaceActions } from './workspace-actions';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const DELETED = systemWorkspaceDetail(SYSTEM_WORKSPACES[2]!);

describe('WorkspaceActions', () => {
  it('restores a deleted workspace, with the reason', async () => {
    const user = userEvent.setup();
    const { fetcher, writes } = systemWriteFetcher(() => hubJson(200, { workspaceId: DELETED.id, deletedAt: DELETED.deletedAt }));
    renderWithApp(<WorkspaceActions workspace={DELETED} />, { fetcher });
    await user.click(screen.getByRole('button', { name: 'Khôi phục' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.type(dialog.getByLabelText('Lý do'), 'chủ không gian xoá nhầm');
    await user.click(dialog.getByRole('button', { name: 'Khôi phục' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã khôi phục ${DELETED.name}`));
    expect(writes).toEqual([{ method: 'POST', path: `/system/workspaces/${DELETED.id}/restore`, body: { reason: 'chủ không gian xoá nhầm' } }]);
  });

  it('offers nothing on a workspace that is not deleted', () => {
    renderWithApp(<WorkspaceActions workspace={systemWorkspaceDetail(SYSTEM_WORKSPACES[0]!)} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
