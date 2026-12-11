import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { ForgotPasswordForm, ResetPasswordForm } from './mail-forms';

const auth = vi.hoisted(() => ({ requestPasswordReset: vi.fn(), resetPassword: vi.fn() }));
vi.mock('@/lib/auth-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth-client')>()), authClient: auth }));

afterEach(() => vi.clearAllMocks());

const SENT_VI = 'Nếu email này có tài khoản, đường dẫn đặt lại mật khẩu đang được gửi tới đó.';

describe('ForgotPasswordForm', () => {
  it('checks the address before calling the hub', async () => {
    const user = userEvent.setup();
    renderWithApp(<ForgotPasswordForm />);
    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Gửi đường dẫn' }));
    expect(await screen.findByText('Nhập email hợp lệ')).toBeTruthy();
    expect(auth.requestPasswordReset).not.toHaveBeenCalled();
  });

  it('says the same sentence whether or not the address has an account', async () => {
    // The hub answers both the same; the form must not add a difference of its own.
    auth.requestPasswordReset.mockResolvedValue({ data: { status: true, message: 'If this email exists in our system, check your email for the reset link' }, error: null });
    const user = userEvent.setup();
    const texts: string[] = [];
    for (const email of ['known@example.com', 'unknown@example.com']) {
      const { unmount } = renderWithApp(<ForgotPasswordForm />);
      await user.type(screen.getByLabelText('Email'), email);
      await user.click(screen.getByRole('button', { name: 'Gửi đường dẫn' }));
      texts.push((await screen.findByRole('status')).textContent ?? '');
      unmount();
    }
    expect(texts[0]).toContain(SENT_VI);
    expect(texts[1]).toBe(texts[0]);
    expect(auth.requestPasswordReset).toHaveBeenCalledWith({ email: 'known@example.com', redirectTo: '/reset-password' });
  });

  it('says to wait after too many requests', async () => {
    auth.requestPasswordReset.mockResolvedValueOnce({ data: null, error: { status: 429, message: 'Too many requests' } });
    const user = userEvent.setup();
    renderWithApp(<ForgotPasswordForm />, { locale: 'en' });
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.click(screen.getByRole('button', { name: 'Send link' }));
    expect(within(await screen.findByRole('alert')).getByText('Too many attempts. Wait a moment and try again.')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('ResetPasswordForm', () => {
  it('asks for a new link when the page has no token', () => {
    renderWithApp(<ResetPasswordForm token={null} />);
    expect(screen.getByRole('alert').textContent).toContain('không hợp lệ, đã hết hạn hoặc đã được dùng');
    expect(screen.getByRole('link', { name: 'Xin đường dẫn mới' }).getAttribute('href')).toBe('/forgot-password');
    expect(screen.queryByLabelText('Mật khẩu mới')).toBeNull();
  });

  it('on a hub without mail, sends a refused link back to the operator, not to the mail form', () => {
    renderWithApp(<ResetPasswordForm token={null} mail={false} />);
    expect(screen.getByRole('alert').textContent).toContain('không hợp lệ, đã hết hạn hoặc đã được dùng');
    expect(screen.getByText('Hãy nhờ người quản lý máy chủ Gomfeed này tạo đường dẫn mới.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Xin đường dẫn mới' })).toBeNull();
  });

  it('asks for a password of at least 8 characters', async () => {
    const user = userEvent.setup();
    renderWithApp(<ResetPasswordForm token="tok" />, { locale: 'en' });
    await user.type(screen.getByLabelText('New password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Set password' }));
    expect(await screen.findByText('At least 8 characters')).toBeTruthy();
    expect(auth.resetPassword).not.toHaveBeenCalled();
  });

  it('sets the password with the token, then points to sign in', async () => {
    auth.resetPassword.mockResolvedValueOnce({ data: { status: true }, error: null });
    const user = userEvent.setup();
    renderWithApp(<ResetPasswordForm token="tok-1" />);
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'new-password-1');
    await user.click(screen.getByRole('button', { name: 'Đặt mật khẩu' }));
    expect((await screen.findByRole('status')).textContent).toContain('Đã đặt mật khẩu mới');
    expect(screen.getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')).toBe('/login');
    expect(auth.resetPassword).toHaveBeenCalledWith({ newPassword: 'new-password-1', token: 'tok-1' });
  });

  it('reads a refused token as a used or expired link', async () => {
    auth.resetPassword.mockResolvedValueOnce({ data: null, error: { status: 400, code: 'INVALID_TOKEN', message: 'Invalid token' } });
    const user = userEvent.setup();
    renderWithApp(<ResetPasswordForm token="used" />);
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'new-password-1');
    await user.click(screen.getByRole('button', { name: 'Đặt mật khẩu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('đã hết hạn hoặc đã được dùng');
    expect(screen.getByRole('link', { name: 'Xin đường dẫn mới' })).toBeTruthy();
  });

  it('keeps the form on any other refusal', async () => {
    auth.resetPassword.mockResolvedValueOnce({ data: null, error: { status: 400, code: 'PASSWORD_TOO_LONG', message: 'Password too long' } });
    const user = userEvent.setup();
    renderWithApp(<ResetPasswordForm token="tok" />);
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'new-password-1');
    await user.click(screen.getByRole('button', { name: 'Đặt mật khẩu' }));
    expect(within(await screen.findByRole('alert')).getByText(/^Mật khẩu quá dài\./)).toBeTruthy();
    expect(screen.getByLabelText('Mật khẩu mới')).toBeTruthy();
  });
});
