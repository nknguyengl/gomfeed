import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { CreateWorkspaceForm } from './create-workspace-form';

describe('CreateWorkspaceForm', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  it("shows the device's time zone once in the browser", async () => {
    renderWithApp(<CreateWorkspaceForm value={null} onSubmit={vi.fn()} />);
    expect(await screen.findByText(new RegExp(`${zone.replace('/', '\\/')}, lấy theo máy bạn`))).toBeTruthy();
  });

  it("hands on the name alone, with the device's time zone", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<CreateWorkspaceForm value={null} onSubmit={onSubmit} />);
    await screen.findByText(/lấy theo máy bạn/);
    await user.type(screen.getByLabelText('Tên không gian làm việc'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).toEqual({ name: 'Acme', timezone: zone });
  });

  it('hands on another time zone once changed', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<CreateWorkspaceForm value={null} onSubmit={onSubmit} />);
    await screen.findByText(/lấy theo máy bạn/);
    await user.type(screen.getByLabelText('Tên không gian làm việc'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Đổi' }));
    await user.clear(screen.getByLabelText('Múi giờ'));
    await user.type(screen.getByLabelText('Múi giờ'), 'Europe/Paris');
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    await vi.waitFor(() => expect(onSubmit.mock.calls[0]?.[0]).toEqual({ name: 'Acme', timezone: 'Europe/Paris' }));
  });

  it('opens with what was chosen before, when the member comes back to it', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<CreateWorkspaceForm value={{ name: 'Acme', timezone: 'Europe/Paris' }} onSubmit={onSubmit} />);
    expect((screen.getByLabelText('Tên không gian làm việc') as HTMLInputElement).value).toBe('Acme');
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    await vi.waitFor(() => expect(onSubmit.mock.calls[0]?.[0]).toEqual({ name: 'Acme', timezone: 'Europe/Paris' }));
  });

  it('refuses a time zone the hub would not take', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<CreateWorkspaceForm value={null} onSubmit={onSubmit} />);
    await screen.findByText(/lấy theo máy bạn/);
    await user.type(screen.getByLabelText('Tên không gian làm việc'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Đổi' }));
    await user.clear(screen.getByLabelText('Múi giờ'));
    await user.type(screen.getByLabelText('Múi giờ'), 'Mars/Base');
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(screen.getByLabelText('Múi giờ').getAttribute('aria-invalid')).toBe('true');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('asks for a name before going on', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<CreateWorkspaceForm value={null} onSubmit={onSubmit} />);
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(await screen.findByText('Bắt buộc')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
