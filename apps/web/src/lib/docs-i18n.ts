import { defineI18n } from 'fumadocs-core/i18n';

import { DEFAULT_LOCALE, LOCALES } from '@/i18n/config';

/**
 * The guides' languages are the web's: the locale comes from the `gf_locale` cookie, never the URL, so
 * page links carry no locale prefix (`hideLocale: 'always'`). A translation sits next to its page as
 * `name.en.mdx`; a page with no English file falls back to the Vietnamese one.
 */
export const docsI18n = defineI18n({ languages: [...LOCALES], defaultLanguage: DEFAULT_LOCALE, hideLocale: 'always', parser: 'dot' });
