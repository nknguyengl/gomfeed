import { defineDocsI18n } from '@gomfeed/web-kit/docs/i18n';

/**
 * The guides' languages are the web's: the locale comes from the `gf_locale` cookie, never the URL, so
 * page links carry no locale prefix (`hideLocale: 'always'`).
 */
export const docsI18n = defineDocsI18n('always');
