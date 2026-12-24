import type { AppLocale } from '@/i18n/config';

import { sitePath } from '../i18n';
import { BASE_PATH, isDemoScreen } from '../routes';
import type { Notice } from './demo-context';

/** What a click on a link does: go on, say a notice instead, or open another address in a new tab. */
export type LinkVerdict = { go: true } | { notice: Notice } | { open: string };

/**
 * The verdict on a link of the page: the demo's screens and the rest of gomfeed.com go on; a page only
 * the app has and a made-up post's link are explained instead. The guides open in the visitor's language.
 */
export function linkVerdict(href: string, origin: string, locale: AppLocale): LinkVerdict {
  const url = new URL(href, origin);
  if (url.origin !== origin) return { notice: 'sampleLink' };
  if (url.pathname === BASE_PATH || url.pathname.startsWith(`${BASE_PATH}/`)) {
    return isDemoScreen(url.pathname.slice(BASE_PATH.length)) ? { go: true } : { notice: 'appOnly' };
  }
  // The app's own links to its guides are Vietnamese; a click there opens the other language's page.
  if (locale !== 'vi' && /^\/docs(?:\/|$)/.test(url.pathname)) return { open: sitePath(locale, url.pathname) + url.hash };
  return { go: true };
}

/**
 * Answers the page's link clicks before React and Next do: they leave a click alone once its default
 * is prevented, and a menu it sits in still closes. Returns the way to stop.
 */
export function guardLinks(locale: AppLocale, say: (notice: Notice) => void): () => void {
  const onClick = (event: MouseEvent) => {
    // The right button opens the browser's menu and follows nothing.
    if (event.button === 2) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement)) return;
    const verdict = linkVerdict(link.href, window.location.origin, locale);
    if ('go' in verdict) return;
    // Asked for in a new tab, an app page answers with its own page there.
    const newTab = event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey;
    if ('notice' in verdict && verdict.notice === 'appOnly' && newTab) return;
    event.preventDefault();
    if ('open' in verdict) window.open(verdict.open, '_blank', 'noopener');
    else say(verdict.notice);
  };
  window.addEventListener('click', onClick, true);
  window.addEventListener('auxclick', onClick, true);
  return () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('auxclick', onClick, true);
  };
}
