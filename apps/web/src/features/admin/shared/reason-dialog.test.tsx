import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SYSTEM_WORKSPACES, systemWorkspaceDetail } from '@/test/fixtures/system';
import { renderWithApp } from '@/test/render';
import { hubFail, hubJson, type SystemWriteAnswer, systemWriteFetcher } from '@/test/system-writes';

import { WorkspaceActions } from '../workspaces/workspace-actions';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const DELETED = systemWorkspaceDetail(SYSTEM_WORKSPACES[2]!);
const RESTORED = { workspaceId: DELETED.id, deletedAt: DELETED.deletedAt };

/** Opens the restore dialog of a deleted workspace, a write that asks a reason. */
async function openRestore(answer: SystemWriteAnswer) {
  const user = userEvent.setup();
  const { fetcher, writes } = systemWriteFetcher(answer);
  renderWithApp(<WorkspaceActions workspace={DELETED} />, { fetcher });
  await user.click(screen.getByRole('button', { name: 'Khôi phục' }));
  const dialog = within(await screen.findByRole('alertdialog'));
  return { user, dialog, writes };
}

async function fill(user: UserEvent, dialog: ReturnType<typeof within>, reason: string) {
  await user.type(dialog.getByLabelText('Lý do'), reason);
}

const confirmButton = (dialog: ReturnType<typeof within>) => dialog.getByRole('button', { name: 'Khôi phục' });

describe('ReasonDialog', () => {
  it('sends the trimmed reason once, then closes', async () => {
    const { user, dialog, writes } = await openRestore(() => hubJson(200, RESTORED));
    expect(dialog.getByText('Không gian được mở lại cho các thành viên, cùng dữ liệu còn giữ.')).toBeTruthy();
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    await fill(user, dialog, '  xóa nhầm  ');
    await user.click(confirmButton(dialog));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã khôi phục ${DELETED.name}`));
    expect(writes).toEqual([{ method: 'POST', path: `/system/workspaces/${DELETED.id}/restore`, body: { reason: 'xóa nhầm' } }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('keeps confirm off until the reason has three characters', async () => {
    const { user, dialog } = await openRestore(() => hubJson(200, RESTORED));
    await fill(user, dialog, 'ab');
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    await user.type(dialog.getByLabelText('Lý do'), 'c');
    expect(confirmButton(dialog)).toHaveProperty('disabled', false);
  });

  it('shows a conflict inside the dialog and lets the admin try again', async () => {
    const { user, dialog } = await openRestore(() => hubFail(409, 'CONFLICT', 'The workspace is not deleted.'));
    await fill(user, dialog, 'xóa nhầm');
    await user.click(confirmButton(dialog));
    expect(await dialog.findByText('The workspace is not deleted.', { exact: false })).toBeTruthy();
    expect(confirmButton(dialog)).toHaveProperty('disabled', false);
  });

  it('never sends again when the answer was lost: it points at the audit log', async () => {
    const { user, dialog, writes } = await openRestore(() => {
      throw new TypeError('Failed to fetch');
    });
    await fill(user, dialog, 'xóa nhầm');
    await user.click(confirmButton(dialog));

    const link = await dialog.findByRole('link', { name: 'Mở nhật ký kiểm toán' });
    expect(link.getAttribute('href')).toBe('/admin/audit');
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    await user.click(confirmButton(dialog));
    expect(writes).toHaveLength(1);
  });

  it.each([
    ['a gateway timeout without a hub body', () => new Response('timeout', { status: 524 })],
    ['a proxy error without a hub body', () => new Response('Internal Server Error', { status: 500 })],
    ['a success whose body cannot be read', () => hubJson(200, { unexpected: true })],
  ])('treats %s as a write that may have landed', async (_case, answer) => {
    const { user, dialog, writes } = await openRestore(answer);
    await fill(user, dialog, 'xóa nhầm');
    await user.click(confirmButton(dialog));

    expect(await dialog.findByRole('link', { name: 'Mở nhật ký kiểm toán' })).toBeTruthy();
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    expect(writes).toHaveLength(1);
  });

  it('lets the admin try again after a server error the hub worded itself', async () => {
    const { user, dialog } = await openRestore(() => hubFail(500, 'INTERNAL', 'Database unavailable.'));
    await fill(user, dialog, 'xóa nhầm');
    await user.click(confirmButton(dialog));
    expect(await dialog.findByText('Database unavailable.', { exact: false })).toBeTruthy();
    expect(confirmButton(dialog)).toHaveProperty('disabled', false);
  });
});
