'use client';

import { createContext, use } from 'react';

import type { AppLocale } from '@/i18n/config';

import type { DemoText } from '../i18n';

/** What the dialog says: the screen or action comes with the app, or the link is a made-up post's. */
export type Notice = 'appOnly' | 'sampleLink';

export interface DemoValue {
  locale: AppLocale;
  text: DemoText;
  chooseLocale: (locale: AppLocale) => Promise<void>;
  showNotice: (notice: Notice) => void;
}

export const DemoContext = createContext<DemoValue | null>(null);

export function useDemo(): DemoValue {
  const value = use(DemoContext);
  if (!value) throw new Error('useDemo needs the DemoRoot of the root layout');
  return value;
}
