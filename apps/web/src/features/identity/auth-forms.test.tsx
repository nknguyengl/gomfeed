import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { authHref, SignInForm, SignUpForm } from './auth-forms';

const auth = vi.hoisted(() => ({ signIn: { email: vi.fn(), social: vi.fn() }, signUp: { email: vi.fn() } }));
vi.mock('@/lib/auth-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth-client')>()), authClient: auth }));
const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/hard-navigate', () => ({ hardNavigate }));

const NEXT = '/w/ws-1/leads?lead=x';

afterEach(() => vi.clearAllMocks());

describe('SignInForm', () => {
  it('says what each field needs, in Vietnamese, before calling the hub', async () => {
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} />);
    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByText('Nhập email hợp lệ')).toBeTruthy();
    expect(screen.getByText('Bắt buộc')).toBeTruthy();
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
    expect(auth.signIn.email).not.toHaveBeenCalled();
  });

  it('reads a 401 as a wrong email or password and stays on the form', async () => {
    auth.signIn.email.mockResolvedValueOnce({ data: null, error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' } });
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} />);
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Sai email hoặc mật khẩu');
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it('says the hub could not be reached when the sign-in never got there, never the browser message', async () => {
    auth.signIn.email.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} />);
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText('Chưa kết nối được tới Gomfeed, hoặc hệ thống đang bận. Kiểm tra mạng rồi thử lại sau giây lát.')).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Đăng nhập' }).hasAttribute('disabled')).toBe(false);
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it('lets the user try again after a refusal', async () => {
    auth.signIn.email.mockResolvedValueOnce({ data: null, error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' } });
    auth.signIn.email.mockResolvedValueOnce({ data: { user: {} }, error: null });
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} />);
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await screen.findByRole('alert');
    const submit = screen.getByRole('button', { name: 'Đăng nhập' });
    expect(submit.hasAttribute('disabled')).toBe(false);
    expect(submit.hasAttribute('aria-busy')).toBe(false);
    await user.click(submit);
    await vi.waitFor(() => expect(hardNavigate).toHaveBeenCalledWith(NEXT));
  });

  it('goes on to next with a full load once signed in', async () => {
    auth.signIn.email.mockResolvedValueOnce({ data: { user: {} }, error: null });
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} />);
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await vi.waitFor(() => expect(hardNavigate).toHaveBeenCalledWith(NEXT));
    expect(auth.signIn.email).toHaveBeenCalledWith({ email: 'a@example.com', password: 'password123' });
  });

  it('keeps next, query and all, on the link to sign up', () => {
    renderWithApp(<SignInForm next={NEXT} />);
    expect(screen.getByRole('link', { name: 'Tạo tài khoản' }).getAttribute('href')).toBe(`/sign-up?next=${encodeURIComponent(NEXT)}`);
  });

  it('offers the forgotten-password page only when the hub sends mail', () => {
    const { unmount } = renderWithApp(<SignInForm next={NEXT} />);
    expect(screen.queryByRole('link', { name: 'Quên mật khẩu?' })).toBeNull();
    unmount();
    renderWithApp(<SignInForm next={NEXT} mail />);
    expect(screen.getByRole('link', { name: 'Quên mật khẩu?' }).getAttribute('href')).toBe('/forgot-password');
  });

});

describe('SignUpForm', () => {
  it('asks for a password of at least 8 characters', async () => {
    const user = userEvent.setup();
    renderWithApp(<SignUpForm next="/app" />, { locale: 'en' });
    await user.type(screen.getByLabelText('Name'), 'Ann');
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('At least 8 characters')).toBeTruthy();
    expect(auth.signUp.email).not.toHaveBeenCalled();
  });

  it('says in words that the email already has an account', async () => {
    auth.signUp.email.mockResolvedValueOnce({
      data: null,
      error: { status: 422, code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', message: 'User already exists. Use another email.' },
    });
    const user = userEvent.setup();
    renderWithApp(<SignUpForm next="/app" />);
    await user.type(screen.getByLabelText('Tên'), 'Ann');
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    expect(within(await screen.findByRole('alert')).getByText('Email này đã có tài khoản. Hãy đăng nhập hoặc dùng email khác.')).toBeTruthy();
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it('says to wait after too many attempts, and tells an unknown refusal by its status, its code under Details', async () => {
    auth.signUp.email
      .mockResolvedValueOnce({ data: null, error: { status: 429, message: 'Too many requests. Please try again later.' } })
      .mockResolvedValueOnce({ data: null, error: { status: 400, code: 'PASSWORD_COMPROMISED', message: 'Password is compromised' } });
    const user = userEvent.setup();
    renderWithApp(<SignUpForm next="/app" />);
    await user.type(screen.getByLabelText('Tên'), 'Ann');
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    expect(within(await screen.findByRole('alert')).getByText('Thử quá nhiều lần. Đợi một lát rồi thử lại.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    const alert = within(await screen.findByRole('alert'));
    expect(await alert.findByText('Có thông tin chưa hợp lệ. Kiểm tra lại các ô vừa nhập rồi thử lại.')).toBeTruthy();
    expect(screen.queryByText(/Password is compromised|\(Mã:/)).toBeNull();
    await user.click(alert.getByRole('button', { name: 'Chi tiết' }));
    expect(alert.getByText('Mã lỗi: BAD_INPUT')).toBeTruthy();
    expect(alert.getByText(/Password is compromised/)).toBeTruthy();
  });

  it('asks for no invite code, signs up and goes straight on to next, mail or not', async () => {
    auth.signUp.email.mockResolvedValueOnce({ data: { token: 't', user: {} }, error: null });
    const user = userEvent.setup();
    renderWithApp(<SignUpForm next="/invite/inv-1" mail />);
    expect(screen.queryByLabelText('Mã mời')).toBeNull();
    await user.type(screen.getByLabelText('Tên'), 'Ann');
    await user.type(screen.getByLabelText('Email'), 'a@example.com');
    await user.type(screen.getByLabelText('Mật khẩu'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    await vi.waitFor(() => expect(hardNavigate).toHaveBeenCalledWith('/invite/inv-1'));
    expect(auth.signUp.email).toHaveBeenCalledWith({ name: 'Ann', email: 'a@example.com', password: 'password123' });
  });

  it('links back to sign in without a next when it is the app', () => {
    renderWithApp(<SignUpForm next="/app" />);
    expect(screen.getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')).toBe('/login');
  });
});

describe('authHref', () => {
  it('adds next only when it leads somewhere', () => {
    expect(authHref('/login', '/app')).toBe('/login');
    expect(authHref('/login', '/invite/abc')).toBe('/login?next=%2Finvite%2Fabc');
  });
});

describe('social sign-in', () => {
  it('shows no button while the hub has no provider on', () => {
    renderWithApp(<SignInForm next={NEXT} />);
    expect(screen.queryByRole('button', { name: /Google|Facebook/ })).toBeNull();
    expect(screen.queryByText('hoặc')).toBeNull();
  });

  it('starts the provider sign-in with paths of this app only, and stays disabled while leaving', async () => {
    auth.signIn.social.mockResolvedValueOnce({ data: { url: 'https://accounts.google.com/o/oauth2', redirect: true }, error: null });
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} socialProviders={['google', 'facebook']} />);
    expect(screen.getByText('hoặc')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tiếp tục với Google' }));
    expect(auth.signIn.social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: NEXT,
      newUserCallbackURL: NEXT,
      errorCallbackURL: `/login?next=${encodeURIComponent(NEXT)}`,
    });
    expect(screen.getByRole('button', { name: 'Tiếp tục với Google' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Tiếp tục với Google' }).getAttribute('aria-disabled')).toBe('true');
    const facebook = screen.getByRole('button', { name: 'Tiếp tục với Facebook' });
    expect(facebook.hasAttribute('disabled')).toBe(true);
    expect(facebook.hasAttribute('aria-busy')).toBe(false);
  });

  it('says so and lets the reader try again when the hub refuses to start', async () => {
    auth.signIn.social.mockResolvedValueOnce({ data: null, error: { status: 403, code: 'INVALID_CALLBACK_URL' } });
    const user = userEvent.setup();
    renderWithApp(<SignInForm next={NEXT} socialProviders={['facebook']} />);
    await user.click(screen.getByRole('button', { name: 'Tiếp tục với Facebook' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Đăng nhập không thành công');
    expect(screen.getByRole('button', { name: 'Tiếp tục với Facebook' }).hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['account_not_linked', 'Hãy đăng nhập bằng email và mật khẩu'],
    ['email_not_found', 'Facebook không cho biết email của bạn'],
    ['access_denied', 'Bạn đã hủy đăng nhập'],
    ['<script>alert(1)</script>', 'Đăng nhập không thành công'],
  ])('reads ?error=%s on the sign-in page as words', (code, text) => {
    renderWithApp(<SignInForm next={NEXT} socialProviders={['google']} socialError={code} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(text);
    expect(alert.textContent).not.toContain(code);
  });

  it('comes back to the sign-up page on a refusal, and sends no additional data', async () => {
    auth.signIn.social.mockResolvedValueOnce({ data: { url: 'https://x.test', redirect: true }, error: null });
    const user = userEvent.setup();
    renderWithApp(<SignUpForm next="/app" socialProviders={['google']} />);
    await user.click(screen.getByRole('button', { name: 'Tiếp tục với Google' }));
    expect(auth.signIn.social).toHaveBeenCalledWith(expect.objectContaining({ errorCallbackURL: '/sign-up' }));
    expect(auth.signIn.social.mock.calls[0]?.[0]).not.toHaveProperty('additionalData');
  });
});
