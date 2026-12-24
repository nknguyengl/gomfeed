import type { Messages } from 'next-intl';

import { type AppLocale, DEFAULT_LOCALE, isLocale } from '@/i18n/config';

import en from '../messages/en.json';
import vi from '../messages/vi.json';

/** The demo's own words. The screens keep the web app's catalog, read as it is. */
export type DemoText = typeof vi;
export const DEMO_TEXT: Record<AppLocale, DemoText> = { vi, en };

/** The web app's messages in one language; only the language on screen is downloaded. */
export async function loadMessages(locale: AppLocale): Promise<Messages> {
  const messages = locale === 'en' ? await import('../../web/messages/en.json') : await import('../../web/messages/vi.json');
  return messages.default as Messages;
}

const LOCALE_KEY = 'gf-demo-locale';

/** The language to open in: the link's `?lang=`, else the one chosen in this tab, else Vietnamese. */
export function openingLocale(search: string): AppLocale {
  const asked = new URLSearchParams(search).get('lang');
  if (isLocale(asked)) return asked;
  try {
    const kept = sessionStorage.getItem(LOCALE_KEY);
    return isLocale(kept) ? kept : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** Keeps the language for a reload of this tab only. */
export function keepLocale(locale: AppLocale): void {
  try {
    sessionStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // Storage disabled: a reload opens in the link's language again.
  }
}

/** A page of gomfeed.com outside the demo in `locale`: Vietnamese at the root, English under /en. */
export const sitePath = (locale: AppLocale, path: string) => (locale === 'en' ? `/en${path}` : path);
