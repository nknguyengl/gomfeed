import type { MetadataRoute } from 'next';

import { requestOrigin } from '@/data/request-origin';
import { DEFAULT_LOCALE } from '@/i18n/config';
import { docsSource } from '@/lib/docs-source';

/** Only the guides: everything else needs a session and carries noindex. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await requestOrigin();
  if (!origin) return [];
  // One address per guide: the language is a cookie, so the English page shares the Vietnamese URL.
  return docsSource.getPages(DEFAULT_LOCALE).map((page) => ({ url: new URL(page.url, origin).href, changeFrequency: 'weekly' as const, priority: 0.5 }));
}
