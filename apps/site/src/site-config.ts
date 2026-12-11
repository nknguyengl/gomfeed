/** The languages of the site: Vietnamese at the root, every other one under its code (`/en/`). */
export const LOCALES = ['vi', 'en'] as const;
export type SiteLocale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: SiteLocale = 'vi';

export const TIME_ZONE = 'Asia/Ho_Chi_Minh';

/** Where the site is served; metadata turns its relative URLs (canonical, share picture) into absolute ones. */
export const SITE_URL = 'https://gomfeed.com';

export const isSiteLocale = (value: unknown): value is SiteLocale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/**
 * The address of a page in a language. `path` starts and ends with a slash, as the exported folders
 * are served: `localePath('en', '/download/')` is `/en/download/`.
 */
export function localePath(locale: SiteLocale, path: string): string {
  return locale === DEFAULT_LOCALE ? path : `/${locale}${path}`;
}
