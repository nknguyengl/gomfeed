import type { MetadataRoute } from 'next';

import { docsSource, guidePath } from '../lib/docs-source';
import { guideModified } from '../lib/guide-dates';
import { languageAlternates } from '../page-metadata';
import { LOCALES, localePath, pageUrl } from '../site-config';

export const dynamic = 'force-static';

const PAGES = ['/', '/download/'];

/** The same page in every language, as the sitemap names them. */
const languages = (path: string) =>
  Object.fromEntries(Object.entries(languageAlternates(path)).map(([lang, href]) => [lang, pageUrl(href)]));

/**
 * Every page in every language, each with its other languages and when it last changed: a guide
 * when its file was last committed (left out where git cannot tell), the front and download pages
 * at the build, since they are made from code and messages across the site.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const built = new Date().toISOString();
  return LOCALES.flatMap((locale) => [
    ...PAGES.map((path) => ({
      url: pageUrl(localePath(locale, path)),
      lastModified: built,
      alternates: { languages: languages(path) },
    })),
    ...docsSource.getPages(locale).map((page) => {
      const modified = guideModified(page.path);
      return {
        url: pageUrl(page.url),
        ...(modified ? { lastModified: modified } : {}),
        alternates: { languages: languages(guidePath(page.slugs)) },
      };
    }),
  ]);
}
