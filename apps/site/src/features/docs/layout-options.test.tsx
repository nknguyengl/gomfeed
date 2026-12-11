import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import en from '../../../messages/en.json';
import vi_ from '../../../messages/vi.json';
import { SOURCE_URL } from '../../site-links';

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'vi' | 'en'; namespace: 'docs' }) =>
    createTranslator({ locale, messages: locale === 'vi' ? vi_ : en, namespace }),
}));

import { docsLayoutOptions } from './layout-options';

describe('docsLayoutOptions', () => {
  it('leads the Vietnamese guides back to the front page and on to the download page', async () => {
    const options = await docsLayoutOptions('vi');
    expect(options.nav?.url).toBe('/');
    expect(options.links).toEqual([{ text: 'Tải ứng dụng', url: '/download/', secondary: true }]);
    expect(options.githubUrl).toBe(SOURCE_URL);
  });

  it('keeps the English guides among the English pages', async () => {
    const options = await docsLayoutOptions('en');
    expect(options.nav?.url).toBe('/en/');
    expect(options.links).toEqual([{ text: 'Download the app', url: '/en/download/', secondary: true }]);
  });

  it('offers no way to sign in, since gomfeed.com runs no server', async () => {
    const urls = (await docsLayoutOptions('vi')).links?.map((link) => ('url' in link ? link.url : ''));
    expect(urls?.filter((url) => /login|sign-up|\/app/.test(url ?? ''))).toEqual([]);
  });
});
