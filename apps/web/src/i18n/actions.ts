'use server';

import { cookies } from 'next/headers';

import { isLocale, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from './config';

/** Stores the interface language. A server action takes any value from the client, so it is checked here. */
export async function setLocale(locale: unknown): Promise<void> {
  if (!isLocale(locale)) throw new TypeError('Unsupported locale');
  (await cookies()).set(LOCALE_COOKIE, locale, { path: '/', sameSite: 'lax', maxAge: LOCALE_COOKIE_MAX_AGE });
}
