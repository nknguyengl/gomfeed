import type { MetadataRoute } from 'next';

import { SITE_URL } from '../site-config';

export const dynamic = 'force-static';

/** Every page of the site may be read; the sitemap lists them. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' }, sitemap: `${SITE_URL}/sitemap.xml` };
}
