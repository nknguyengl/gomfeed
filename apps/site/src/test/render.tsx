import { render, type RenderOptions } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';
import { type SiteLocale, TIME_ZONE } from '../site-config';

const MESSAGES = { vi, en } as const;

/** Renders inside the intl provider a page of the site has, Vietnamese by default. */
export function renderWithSite(ui: ReactElement, { locale = 'vi', ...options }: Omit<RenderOptions, 'wrapper'> & { locale?: SiteLocale } = {}) {
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone={TIME_ZONE}>
      {ui}
    </NextIntlClientProvider>,
    options,
  );
}
