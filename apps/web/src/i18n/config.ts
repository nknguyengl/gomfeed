import type { Formats } from 'next-intl';

export const LOCALES = ['vi', 'en'] as const;
export type AppLocale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'vi';

/**
 * Cookies on localhost are shared across ports (the legacy app, the hub), so the name carries
 * the product prefix.
 */
export const LOCALE_COOKIE = 'gf_locale';
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export const TIME_ZONE = 'Asia/Ho_Chi_Minh';

export const isLocale = (value: unknown): value is AppLocale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/** The locale a cookie value asks for; anything missing or unknown falls back to Vietnamese. */
export const resolveLocale = (value: string | undefined): AppLocale => (isLocale(value) ? value : DEFAULT_LOCALE);

/** Named formats, so every screen writes a date or a count the same way. */
export const FORMATS = {
  dateTime: {
    date: { day: '2-digit', month: '2-digit', year: 'numeric' },
    dateTime: { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' },
  },
  number: {
    compact: { notation: 'compact', maximumFractionDigits: 1 },
  },
} as const satisfies Formats;
