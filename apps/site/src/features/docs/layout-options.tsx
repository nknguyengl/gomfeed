import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { getTranslations } from 'next-intl/server';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { localePath, type SiteLocale } from '../../site-config';
import { downloadHref, SOURCE_URL } from '../../site-links';

/** The guides' header on gomfeed.com: the mark back to the front page, the download page and the code. */
export async function docsLayoutOptions(locale: SiteLocale): Promise<BaseLayoutProps> {
  const t = await getTranslations({ locale, namespace: 'docs' });
  return {
    nav: {
      url: localePath(locale, '/'),
      title: (
        <span className="inline-flex items-center gap-2 font-semibold" aria-label={t('home')}>
          <BrandMark className="size-6" />
          Gom Feed
        </span>
      ),
    },
    // Light, dark or the system's, as the app's account menu offers.
    themeSwitch: { mode: 'light-dark-system' },
    githubUrl: SOURCE_URL,
    links: [{ text: t('download'), url: downloadHref(locale), secondary: true }],
  };
}
