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

/** The site's other language: where a page's language link leads. */
export const otherLocale = (locale: SiteLocale): SiteLocale => (locale === 'vi' ? 'en' : 'vi');

/** A page's full address, as the static host serves it: with its trailing slash (`/docs/faq` → `https://gomfeed.com/docs/faq/`). */
export const pageUrl = (path: string) => `${SITE_URL}${path.endsWith('/') ? path : `${path}/`}`;

/** The share picture of a language's pages, made at build from its messages (src/app/og). */
export const shareImagePath = (locale: SiteLocale) => `/og/${locale}.png`;
