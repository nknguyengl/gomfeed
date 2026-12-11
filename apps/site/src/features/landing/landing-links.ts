import { localePath, type SiteLocale } from '../../site-config';

/** Where the code of this software lives; the front page links it from the bar and the footer. */
export const SOURCE_URL = 'https://github.com/nknguyengl/gomfeed';
export const LICENSE_URL = `${SOURCE_URL}/blob/main/LICENSE`;

/** Where every call to action leads: the download page in the page's language. */
export const downloadHref = (locale: SiteLocale) => localePath(locale, '/download/');

/** The guides in the page's language. */
export const docsHref = (locale: SiteLocale) => localePath(locale, '/docs/');
