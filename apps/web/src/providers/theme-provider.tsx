'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ReactNode } from 'react';

/** The storage key the theme choice is kept under; the toggle test reads it too. */
export const THEME_STORAGE_KEY = 'sc-theme';

/** Puts `dark` on <html> before paint, from the stored choice or the OS setting. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      storageKey={THEME_STORAGE_KEY}
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
