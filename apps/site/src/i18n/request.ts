import { getRequestConfig } from 'next-intl/server';

import { DEFAULT_LOCALE, isSiteLocale, TIME_ZONE } from '../site-config';

// No cookie and no middleware: each layout and page names its language with `setRequestLocale`,
// which arrives here as `requestLocale`, so every page renders once at build time.
export default getRequestConfig(async ({ locale: asked, requestLocale }) => {
  const requested = asked ?? (await requestLocale);
  const locale = isSiteLocale(requested) ? requested : DEFAULT_LOCALE;
  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    timeZone: TIME_ZONE,
  };
});
