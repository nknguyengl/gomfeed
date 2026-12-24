import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { browseAs, MAC_SAFARI } from '../../test/browser';
import { renderWithSite } from '../../test/render';
import { LandingPage } from './landing-page';

describe('the landing page', () => {
  it('names what Gomfeed does in Vietnamese and in English', () => {
    const { unmount } = renderWithSite(<LandingPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Tìm khách đang hỏi mua thứ bạn bán' })).toBeTruthy();
    unmount();
    renderWithSite(<LandingPage />, { locale: 'en' });
    expect(screen.getByRole('heading', { level: 1, name: 'Find customers asking to buy what you sell' })).toBeTruthy();
  });

  it('carries every section the bar and the footer link to', () => {
    const { container } = renderWithSite(<LandingPage />);
    for (const id of ['top', 'san-pham', 'cach-lam', 'tinh-nang', 'loi-hua', 'faq', 'contact']) {
      expect(container.querySelector(`#${id}`), id).not.toBeNull();
    }
    const targets = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!);
    for (const href of new Set(targets)) expect(container.querySelector(href), href).not.toBeNull();
  });

  /** The links named `name`, each with where it goes. */
  const hrefs = (name: string) => screen.queryAllByRole('link', { name }).map((a) => a.getAttribute('href'));

  it('sends every call to action to the download page in the page\'s language, and none to an account', () => {
    const { unmount } = renderWithSite(<LandingPage />);
    expect(hrefs('Tải ứng dụng').length).toBeGreaterThan(2);
    expect(new Set(hrefs('Tải ứng dụng'))).toEqual(new Set(['/download/']));
    unmount();

    const { container } = renderWithSite(<LandingPage />, { locale: 'en' });
    expect(new Set(hrefs('Download the app'))).toEqual(new Set(['/en/download/']));
    const all = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href')!);
    for (const href of all) expect(href, href).not.toMatch(/^\/(app|login|sign-up)\b/);
  });

  it('offers the demo beside the download, in the page\'s language', () => {
    const { unmount } = renderWithSite(<LandingPage />);
    expect(hrefs('Xem thử')).toEqual(['/demo/']);
    unmount();
    renderWithSite(<LandingPage />, { locale: 'en' });
    expect(hrefs('Try the demo')).toEqual(['/demo/?lang=en']);
  });

  it('links to the guides, the privacy guide, the source code and its license, and never to a plan, a blog or a legal page', () => {
    const { container } = renderWithSite(<LandingPage />);
    expect(new Set(hrefs('Hướng dẫn'))).toEqual(new Set(['/docs/']));
    expect(hrefs('Quyền riêng tư')).toEqual(['/docs/account-and-privacy/#site-statistics']);
    expect(new Set(hrefs('Mã nguồn'))).toEqual(new Set(['https://github.com/nknguyengl/gomfeed']));
    expect(hrefs('Giấy phép Apache-2.0')).toEqual(['https://github.com/nknguyengl/gomfeed/blob/main/LICENSE']);
    const all = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href')!);
    // The privacy guide is a docs page; a separate legal page would be a /privacy or /terms address.
    for (const href of all.filter((h) => !h.includes('/docs/'))) {
      expect(href, href).not.toMatch(/blog|pricing|plans|terms|privacy|tu-khoa/);
    }
    expect(container.textContent).not.toMatch(/miễn phí|dùng thử/i);
  });

  it('downloads the app for the visitor\'s system from the hero and the footer, and keeps the bar and the footer column on the download page', () => {
    browseAs({ userAgent: MAC_SAFARI });
    renderWithSite(<LandingPage />);
    expect(new Set(hrefs('Tải cho macOS'))).toEqual(new Set(['https://releases.gomfeed.com/latest/download/Gomfeed-universal.dmg']));
    expect(hrefs('Tải cho macOS')).toHaveLength(2);
    const places = screen.getAllByRole('link', { name: 'Tải cho macOS' }).map((a) => a.closest('[data-stats-place]')?.getAttribute('data-stats-place'));
    expect(places).toEqual(['hero', 'footer']);
    expect(hrefs('Tải ứng dụng')).toEqual(['/download/', '/download/']);
    expect(new Set(hrefs('Hệ khác / Xem tất cả'))).toEqual(new Set(['/download/']));
  });

  it('answers eight questions, and takes problems to the issue tracker', () => {
    const { container } = renderWithSite(<LandingPage />);
    expect(container.querySelectorAll('#faq .lp-faq__item')).toHaveLength(8);
    expect(hrefs('Báo lỗi, góp ý')).toEqual(['https://github.com/nknguyengl/gomfeed/issues']);
  });

  it('links the English guides from the English page', () => {
    renderWithSite(<LandingPage />, { locale: 'en' });
    expect(new Set(hrefs('Guides'))).toEqual(new Set(['/en/docs/']));
  });

  it('links its own pages by path, so the same files work on any host', () => {
    const { container } = renderWithSite(<LandingPage />);
    // Structured data is the one place schema.org asks for full addresses.
    for (const script of container.querySelectorAll('script[type="application/ld+json"]')) script.remove();
    expect(container.innerHTML).not.toContain('https://gomfeed.com');
  });

  it('describes the app to search engines in the page language', () => {
    const { container } = renderWithSite(<LandingPage />, { locale: 'en' });
    const data = JSON.parse(container.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}');
    expect(data['@graph']).toEqual([expect.objectContaining({ '@type': 'SoftwareApplication', inLanguage: 'en', image: 'https://gomfeed.com/og/en.png' })]);
  });

  it('keeps the pictures of the app out of the reading order, with one label each', () => {
    renderWithSite(<LandingPage />);
    expect(screen.getByRole('group', { name: /radar khách tiềm năng 24 giờ qua/ })).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull();
  });
});
