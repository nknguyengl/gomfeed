import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';

import { LOCALES, localePath, type SiteLocale } from '../../site-config';

const OG_IMAGE = { url: '/landing/og.jpg', width: 1200, height: 630 };
const OG_LOCALE: Record<SiteLocale, string> = { vi: 'vi_VN', en: 'en_US' };

/** The front page's title, description and share card in one language, with its other languages beside it. */
export async function landingMetadata(locale: SiteLocale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'landing.meta' });
  const image = { ...OG_IMAGE, alt: t('ogAlt') };
  const url = localePath(locale, '/');
  return {
    title: { absolute: t('title') },
    description: t('description'),
    alternates: { canonical: url, languages: Object.fromEntries(LOCALES.map((l) => [l, localePath(l, '/')])) },
    openGraph: {
      type: 'website',
      siteName: 'Gom Feed',
      locale: OG_LOCALE[locale],
      url,
      title: t('title'),
      description: t('description'),
      images: [image],
    },
    twitter: { card: 'summary_large_image', title: t('title'), description: t('description'), images: [image] },
  };
}

export const LANDING_VIEWPORT: Viewport = { themeColor: 'rgb(253 252 250)' };
