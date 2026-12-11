import { loader } from 'fumadocs-core/source';
import { describe, expect, it } from 'vitest';

import { DOCS_DEFAULT_LOCALE, DOCS_LOCALES } from '@gomfeed/web-kit/docs/i18n';

import { DEFAULT_LOCALE, LOCALES } from '@/i18n/config';

import { docsI18n } from './docs-i18n';

/** The guides' loader over a few in-memory pages, laid out as content/docs is. */
const guides = loader({
  baseUrl: '/docs',
  i18n: docsI18n,
  source: {
    files: [
      { type: 'meta', path: 'meta.json', data: { pages: ['index', 'getting-started'] } },
      { type: 'page', path: 'index.mdx', data: { title: 'Bắt đầu' } },
      { type: 'page', path: 'index.en.mdx', data: { title: 'Start' } },
      { type: 'page', path: 'getting-started.mdx', data: { title: 'Đăng ký' } },
    ],
  },
});

const urls = (node: unknown): string[] => {
  if (typeof node !== 'object' || node === null) return [];
  const { url, children, index } = node as { url?: string; children?: unknown[]; index?: unknown };
  return [...(url ? [url] : []), ...urls(index), ...(children ?? []).flatMap(urls)];
};

describe('the guides loader', () => {
  it('reads the page of the language asked for at one address', () => {
    expect(guides.getPage([], 'vi')?.data.title).toBe('Bắt đầu');
    expect(guides.getPage([], 'en')?.data.title).toBe('Start');
    expect(guides.getPage([], 'en')?.url).toBe('/docs');
  });

  it('shows the Vietnamese page when the English one is missing', () => {
    expect(guides.getPage(['getting-started'], 'en')?.data.title).toBe('Đăng ký');
  });

  it('links the sidebar without a locale prefix in either language', () => {
    for (const locale of ['vi', 'en']) {
      const links = urls(guides.getPageTree(locale));
      expect(links).toEqual(expect.arrayContaining(['/docs', '/docs/getting-started']));
      expect(links.filter((url) => /^\/(vi|en)(\/|$)/.test(url))).toEqual([]);
    }
  });
});

describe('the guides languages', () => {
  it('are the web app languages, default first', () => {
    expect([...DOCS_LOCALES]).toEqual([...LOCALES]);
    expect(DOCS_DEFAULT_LOCALE).toBe(DEFAULT_LOCALE);
  });
});
