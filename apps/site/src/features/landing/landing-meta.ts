import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';

import { pageMetadata } from '../../page-metadata';
import type { SiteLocale } from '../../site-config';

/** The front page's title, description and share card in one language, with its other languages beside it. */
export async function landingMetadata(locale: SiteLocale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'landing.meta' });
  return pageMetadata(locale, '/', { title: t('title'), description: t('description') }, { absoluteTitle: true });
}

/** The landing palette's ground, for the browser's own bars; the download page shares it. */
export const LANDING_VIEWPORT: Viewport = { themeColor: 'rgb(253 252 250)' };
