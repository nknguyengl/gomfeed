import type { MetadataRoute } from 'next';

import { docsSource } from '../lib/docs-source';
import { LOCALES, localePath, SITE_URL } from '../site-config';

export const dynamic = 'force-static';

const PAGES = ['/', '/download/'];

/** Every page in every language, at the address the static host serves it (with its trailing slash). */
export default function sitemap(): MetadataRoute.Sitemap {
  const url = (path: string) => `${SITE_URL}${path.endsWith('/') ? path : `${path}/`}`;
  return LOCALES.flatMap((locale) => [
    ...PAGES.map((path) => ({ url: url(localePath(locale, path)) })),
    ...docsSource.getPages(locale).map((page) => ({ url: url(page.url) })),
  ]);
}
