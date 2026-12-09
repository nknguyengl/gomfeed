import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { ConfirmDialog, type ConfirmDialogProps } from './confirm-dialog';

function renderDialog(props: Partial<ConfirmDialogProps> = {}) {
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const onConfirm = vi.fn<() => void>();
  renderWithApp(
    <ConfirmDialog open onOpenChange={onOpenChange} onConfirm={onConfirm} title="Xoá nguồn" description="Nguồn này sẽ không được đọc nữa." confirmLabel="Xoá" {...props} />,
  );
  return { onOpenChange, onConfirm, dialog: screen.getByRole('alertdialog', { name: 'Xoá nguồn' }) };
}

describe('ConfirmDialog', () => {
  it('confirms or cancels', async () => {
    const user = userEvent.setup();
    const { dialog, onConfirm, onOpenChange } = renderDialog();
    expect(within(dialog).getByText('Nguồn này sẽ không được đọc nữa.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Xoá' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('confirms with Enter in a field of the action, and only the dialog hears it', async () => {
    const user = userEvent.setup();
    const outer = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const onConfirm = vi.fn<() => void>();
    renderWithApp(
      <form onSubmit={outer}>
        <ConfirmDialog open onOpenChange={() => undefined} onConfirm={onConfirm} title="Sửa hạn mức" description="Mặc định." confirmLabel="Lưu">
          <input aria-label="Mỗi giờ" />
          <input aria-label="Mỗi ngày" />
        </ConfirmDialog>
      </form>,
    );
    await user.type(screen.getByRole('textbox', { name: 'Mỗi ngày' }), '5{Enter}');
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
  });

  it('cannot be left or confirmed again while the action runs', async () => {
    const user = userEvent.setup();
    const { dialog, onConfirm, onOpenChange } = renderDialog({ pending: true });
    const confirm = within(dialog).getByRole('button', { name: 'Xoá' });
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    await user.click(confirm);
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Huỷ' }).disabled).toBe(true);
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps a failure inside, with the fields of the action', () => {
    const { dialog } = renderDialog({ error: 'Hub đang bận.', children: <label>Lý do</label> });
    expect(within(dialog).getByRole('alert').textContent).toBe('Hub đang bận.');
    expect(within(dialog).getByText('Lý do')).toBeTruthy();
  });
});
