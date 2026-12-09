import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { LandingPage } from './landing-page';

/** Reduced motion: the panels stand still, so no loop needs an observer jsdom lacks. */
function preferStill() {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

describe('the landing page', () => {
  beforeEach(preferStill);

  it('names what Gom Feed does in Vietnamese and in English', () => {
    const { unmount } = renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Tìm khách đang hỏi mua thứ bạn bán' })).toBeTruthy();
    unmount();
    renderWithApp(<LandingPage access="visitor" supportUrl={null} />, { locale: 'en' });
    expect(screen.getByRole('heading', { level: 1, name: 'Find customers asking to buy what you sell' })).toBeTruthy();
  });

  it('carries every section the bar and the footer link to', () => {
    const { container } = renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    for (const id of ['top', 'san-pham', 'cach-lam', 'tinh-nang', 'loi-hua', 'faq', 'contact']) {
      expect(container.querySelector(`#${id}`), id).not.toBeNull();
    }
    const targets = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!);
    for (const href of new Set(targets)) expect(container.querySelector(href), href).not.toBeNull();
  });

  /** The links named `name`, each with where it goes. */
  const hrefs = (name: string) => screen.queryAllByRole('link', { name }).map((a) => a.getAttribute('href'));

  it('sends a visitor to sign up, with signing in beside it', () => {
    renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(hrefs('Tạo tài khoản').length).toBeGreaterThan(2);
    expect(new Set(hrefs('Tạo tài khoản'))).toEqual(new Set(['/sign-up']));
    expect(hrefs('Đăng nhập')).toEqual(['/login']);
    expect(hrefs('Mở ứng dụng')).toEqual([]);
  });

  it('sends a signed-in user to the app and nowhere else to sign in', () => {
    renderWithApp(<LandingPage access="app" supportUrl={null} />);
    expect(hrefs('Mở ứng dụng').length).toBeGreaterThan(2);
    expect(new Set(hrefs('Mở ứng dụng'))).toEqual(new Set(['/app']));
    expect(hrefs('Đăng nhập')).toEqual([]);
    expect(screen.queryAllByRole('link', { name: /tạo tài khoản/i })).toHaveLength(0);
  });

  it('links to the guides, the source code and its license, and never to a plan, a blog or a legal page', () => {
    const { container } = renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(new Set(hrefs('Hướng dẫn'))).toEqual(new Set(['/docs']));
    expect(new Set(hrefs('Mã nguồn'))).toEqual(new Set(['https://github.com/nknguyengl/gomfeed']));
    expect(hrefs('Giấy phép Apache-2.0')).toEqual(['https://github.com/nknguyengl/gomfeed/blob/main/LICENSE']);
    const all = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href')!);
    for (const href of all) expect(href, href).not.toMatch(/blog|pricing|plans|terms|privacy|tu-khoa/);
    expect(container.textContent).not.toMatch(/miễn phí|dùng thử/i);
  });

  it('never points at the old hosted site', () => {
    const { container } = renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(container.innerHTML).not.toContain('https://gomfeed.com');
  });

  it('shows the way to ask the operator only when the hub names one', () => {
    const { unmount } = renderWithApp(<LandingPage access="visitor" supportUrl="https://example.com/help" />);
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByRole('link', { name: 'Trợ giúp và góp ý' }).getAttribute('href')).toBe('https://example.com/help');
    expect(hrefs('Hỏi người vận hành máy chủ')).toEqual(['https://example.com/help']);
    unmount();

    renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(hrefs('Trợ giúp và góp ý')).toEqual([]);
    expect(hrefs('Hỏi người vận hành máy chủ')).toEqual([]);
  });

  it('keeps the pictures of the app out of the reading order, with one label each', () => {
    renderWithApp(<LandingPage access="visitor" supportUrl={null} />);
    expect(screen.getByRole('group', { name: /radar khách tiềm năng 24 giờ qua/ })).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull();
  });
});
