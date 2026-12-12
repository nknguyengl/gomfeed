import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DEFAULT_LOCALE, LOCALES, localePath, shareImagePath, type SiteLocale } from './site-config';

const OG_LOCALE: Record<SiteLocale, string> = { vi: 'vi_VN', en: 'en_US' };

/** The share card every page of a language carries (src/app/og), described in that language. */
export async function shareImage(locale: SiteLocale) {
  const t = await getTranslations({ locale, namespace: 'landing.meta' });
  return { url: shareImagePath(locale), type: 'image/png', width: 1200, height: 630, alt: t('ogAlt') };
}

/** The share card's frame around a page's own title, description and address. */
export async function shareMetadata(
  locale: SiteLocale,
  page: { title: string; description?: string; url: string; type?: 'website' | 'article' },
): Promise<Pick<Metadata, 'openGraph' | 'twitter'>> {
  const image = await shareImage(locale);
  const { title, description, url, type = 'website' } = page;
  return {
    openGraph: { type, siteName: 'Gomfeed', locale: OG_LOCALE[locale], url, title, description, images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  };
}

/**
 * The same page in every language, and the Vietnamese one for readers of any other language
 * (`x-default`). `path` is the page's address without a language, as `localePath` takes it.
 */
export function languageAlternates(path: string): Record<SiteLocale | 'x-default', string> {
  const languages = Object.fromEntries(LOCALES.map((l) => [l, localePath(l, path)])) as Record<SiteLocale, string>;
  return { ...languages, 'x-default': localePath(DEFAULT_LOCALE, path) };
}

/**
 * A page of the site in one language: its title, description and share card, its canonical
 * address and the same page in the other languages. `path` starts and ends with a slash.
 */
export async function pageMetadata(
  locale: SiteLocale,
  path: string,
  text: { title: string; description: string },
  { absoluteTitle = false } = {},
): Promise<Metadata> {
  const url = localePath(locale, path);
  return {
    title: absoluteTitle ? { absolute: text.title } : text.title,
    description: text.description,
    alternates: { canonical: url, languages: languageAlternates(path) },
    ...(await shareMetadata(locale, { ...text, url })),
  };
}
