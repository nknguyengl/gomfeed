import { cookies } from 'next/headers';
import { IntlErrorCode } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';

import { FORMATS, isLocale, LOCALE_COOKIE, resolveLocale, TIME_ZONE } from './config';

// No locale segment in the URL: the locale comes from a cookie, so every route renders per request.
// A locale asked for by name, as in `getTranslations({ locale })`, wins over the cookie.
export default getRequestConfig(async ({ locale: asked }) => {
  const locale = isLocale(asked) ? asked : resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    timeZone: TIME_ZONE,
    formats: FORMATS,
    onError(error) {
      // A missing key renders its path (below); in development it is also logged so it gets fixed.
      if (process.env.NODE_ENV !== 'production' || error.code !== IntlErrorCode.MISSING_MESSAGE) console.error(error);
    },
    getMessageFallback: ({ namespace, key }) => (namespace ? `${namespace}.${key}` : key),
  };
});
