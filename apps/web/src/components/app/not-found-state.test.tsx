import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { NotFoundState } from './not-found-state';

const hrefOf = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('the missing-page state', () => {
  it('sends a signed-in user back to the dashboard', () => {
    renderWithApp(<NotFoundState signedIn />);
    expect(screen.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeTruthy();
    expect(hrefOf('Về Tổng quan')).toBe('/app');
    expect(screen.queryByRole('link', { name: 'Đăng nhập' })).toBeNull();
  });

  it('offers the front page and sign-in to a visitor without a session', () => {
    renderWithApp(<NotFoundState signedIn={false} />);
    expect(hrefOf('Về trang chủ')).toBe('/');
    expect(hrefOf('Đăng nhập')).toBe('/login');
    expect(screen.queryByRole('link', { name: 'Về Tổng quan' })).toBeNull();
  });

  it('reads the same way in English', () => {
    renderWithApp(<NotFoundState signedIn={false} />, { locale: 'en' });
    expect(hrefOf('Back to the home page')).toBe('/');
    expect(hrefOf('Sign in')).toBe('/login');
  });
});
