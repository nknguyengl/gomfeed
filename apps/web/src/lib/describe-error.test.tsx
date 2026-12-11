import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { AuthError } from './auth-errors';
import { errorDetailsOf, useDescribeError } from './describe-error';
import { UserFacingError } from './user-facing-error';

function Describe({ error }: { error: unknown }) {
  return <p data-testid="said">{useDescribeError()(error)}</p>;
}

const said = () => screen.getByTestId('said').textContent;

const GENERAL_VI = 'Có lỗi xảy ra. Thử lại sau giây lát.';

describe('useDescribeError', () => {
  it('tells a hub refusal in the reader language, without its code', () => {
    renderWithApp(<Describe error={new HubError(403, 'FORBIDDEN', 'role viewer lacks lead:write')} />);
    expect(said()).toBe('Vai trò của bạn chưa được làm việc này. Nhờ chủ sở hữu hoặc quản trị viên cấp quyền.');
    expect(said()).not.toContain('(Mã:');
    expect(said()).not.toContain('FORBIDDEN');
  });

  it('never shows the hub message nor its code', () => {
    renderWithApp(<Describe error={new HubError(400, 'BAD_INPUT', 'name is required')} />, { locale: 'en' });
    expect(said()).toBe('Some information is not valid. Check the fields you just filled in and try again.');
    expect(said()).not.toMatch(/name is required|\(Code:|BAD_INPUT/);
  });

  it('tells a refused call of the web as an ended session, not as a social network signing out', () => {
    renderWithApp(<Describe error={new HubError(401, 'NEED_LOGIN', 'Sign in first')} />);
    expect(said()).toBe('Phiên đăng nhập đã hết. Đăng nhập lại để tiếp tục.');
  });

  it('keeps the message of an error the web wrote for the reader', () => {
    renderWithApp(<Describe error={new UserFacingError('Token không hợp lệ')} />);
    expect(said()).toBe('Token không hợp lệ');
  });

  it('tells a better-auth refusal it knows in its own words', () => {
    renderWithApp(<Describe error={new AuthError({ status: 422, code: 'USER_ALREADY_EXISTS', message: 'User already exists' }, 'Sign-up failed')} />);
    expect(said()).toBe('Email này đã có tài khoản. Hãy đăng nhập hoặc dùng email khác.');
  });

  it('tells a better-auth refusal it does not know by its status, like a hub error', () => {
    renderWithApp(<Describe error={new AuthError({ status: 403, code: 'SOMETHING_NEW', message: 'raw' }, 'failed')} />);
    expect(said()).toBe('Vai trò của bạn chưa được làm việc này. Nhờ chủ sở hữu hoặc quản trị viên cấp quyền.');
  });

  it.each([
    ['a failed fetch', new TypeError('Failed to fetch')],
    ['a zod dump', (() => z.object({ id: z.string() }).safeParse({}).error)()],
    ['an internal error', new Error('no workspace')],
    ['no error at all', null],
    ['a thrown string', 'boom'],
  ])('gives the general sentence for %s, never its message', (_name, error) => {
    renderWithApp(<Describe error={error} />);
    expect(said()).toBe(GENERAL_VI);
  });
});

describe('errorDetailsOf', () => {
  it('keeps the code, status and raw message of a hub error', () => {
    expect(errorDetailsOf(new HubError(403, 'FORBIDDEN', 'role viewer lacks lead:write'))).toEqual({ code: 'FORBIDDEN', status: 403, detail: 'role viewer lacks lead:write' });
  });

  it('leaves out the status of a call that got no answer', () => {
    expect(errorDetailsOf(new HubError(0, 'BUSY', 'The hub is unreachable', false))).toEqual({ code: 'BUSY', detail: 'The hub is unreachable' });
  });

  it('names any other error with its raw message, clipped', () => {
    expect(errorDetailsOf(new TypeError('Failed to fetch'))).toEqual({ detail: 'TypeError: Failed to fetch' });
    const long = errorDetailsOf(new Error('x'.repeat(1000)))?.detail ?? '';
    expect(long.length).toBeLessThanOrEqual(301);
    expect(long.endsWith('…')).toBe(true);
  });

  it('has nothing to add for no error or an error the web wrote for the reader', () => {
    expect(errorDetailsOf(null)).toBeUndefined();
    expect(errorDetailsOf(undefined)).toBeUndefined();
    expect(errorDetailsOf(new UserFacingError('Token không hợp lệ'))).toBeUndefined();
  });
});
