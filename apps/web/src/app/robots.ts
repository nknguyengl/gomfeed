import type { MetadataRoute } from 'next';

import { requestOrigin } from '@/data/request-origin';

/** Crawlers read the guides only; the app, its sign-in pages, its API and agent files are not for search. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await requestOrigin();
  return {
    rules: { userAgent: '*', allow: '/docs', disallow: '/' },
    ...(origin && { sitemap: new URL('/sitemap.xml', origin).href, host: origin.host }),
  };
}
