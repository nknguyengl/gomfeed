import { localePath, type SiteLocale } from './site-config';

export const SOURCE_URL = 'https://github.com/nknguyengl/gomfeed';
export const LICENSE_URL = `${SOURCE_URL}/blob/main/LICENSE`;
export const ISSUES_URL = `${SOURCE_URL}/issues`;
export const RELEASES_URL = `${SOURCE_URL}/releases`;

export const homeHref = (locale: SiteLocale) => localePath(locale, '/');
export const downloadHref = (locale: SiteLocale) => localePath(locale, '/download/');
/** The app's screens over sample data (apps/demo): one export for both languages, which reads `lang`. */
export const demoHref = (locale: SiteLocale) => (locale === 'vi' ? '/demo/' : `/demo/?lang=${locale}`);
export const docsHref = (locale: SiteLocale) => localePath(locale, '/docs/');
/** What gomfeed.com counts about its visitors, in the privacy guide. */
export const privacyHref = (locale: SiteLocale) => localePath(locale, '/docs/account-and-privacy/#site-statistics');

/** A section of the front page: an anchor on the front page itself, the front page's address elsewhere. */
export const sectionHref = (locale: SiteLocale, id: string, onHome: boolean) =>
  onHome ? `#${id}` : `${homeHref(locale)}#${id}`;
