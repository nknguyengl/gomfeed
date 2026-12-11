import { defineI18n } from 'fumadocs-core/i18n';

/** The languages the guides are written in; a translation sits next to its page as `name.en.mdx`. */
export const DOCS_LOCALES = ['vi', 'en'] as const;
export type DocsLocale = (typeof DOCS_LOCALES)[number];
export const DOCS_DEFAULT_LOCALE: DocsLocale = 'vi';

/**
 * The guides' i18n for one host. The web reads the language from its cookie, so its links carry no
 * locale (`'always'`); the static site puts English under `/en` (`'default-locale'`). A page with no
 * English file falls back to the Vietnamese one.
 */
export function defineDocsI18n(hideLocale: 'always' | 'default-locale') {
  return defineI18n({ languages: [...DOCS_LOCALES], defaultLanguage: DOCS_DEFAULT_LOCALE, hideLocale, parser: 'dot' });
}

export type DocsI18n = ReturnType<typeof defineDocsI18n>;
