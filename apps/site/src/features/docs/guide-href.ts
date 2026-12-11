import { localePath, type SiteLocale } from '../../site-config';

/**
 * The guides link each other by their Vietnamese path (`/docs/leads`), which is right on every
 * self-hosted install, where a cookie picks the language. On gomfeed.com the language is in the
 * path, so an English page's links lead to the English pages instead.
 */
export function localizeGuideHref(locale: SiteLocale, href: string | undefined) {
  return href && /^\/docs(\/|#|$)/.test(href) ? localePath(locale, href) : href;
}
