import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'gomfeed.test', 'x-forwarded-proto': 'https' }) }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/docs-source', () => ({
  docsSource: { getPages: (locale: string) => (locale === 'vi' ? [{ url: '/docs' }, { url: '/docs/getting-started' }] : []) },
}));

import robots from './robots';
import sitemap from './sitemap';

describe('robots and sitemap', () => {
  it('points crawlers at the sitemap on the address asked for and lets them read the guides only', async () => {
    const r = await robots();
    expect(r.sitemap).toBe('https://gomfeed.test/sitemap.xml');
    expect(r.rules).toEqual({ userAgent: '*', allow: '/docs', disallow: '/' });
  });

  it('lists the guides once each', async () => {
    expect((await sitemap()).map((e) => e.url)).toEqual(['https://gomfeed.test/docs', 'https://gomfeed.test/docs/getting-started']);
  });
});
