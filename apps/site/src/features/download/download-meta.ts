import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { pageMetadata } from '../../page-metadata';
import type { SiteLocale } from '../../site-config';

/** The download page's title, description and share card in one language. */
export async function downloadMetadata(locale: SiteLocale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'download.meta' });
  return pageMetadata(locale, '/download/', { title: t('title'), description: t('description') });
}
