import { fontVariables } from '@gomfeed/web-kit/fonts';
import { SiteStats } from '@gomfeed/web-kit/stats';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { DEMO_TEXT } from '../i18n';
import { DemoRoot } from '../shell/demo-root';

import './demo.css';

/** Kept out of search results, where it would stand in for the front page. */
export const metadata: Metadata = {
  title: DEMO_TEXT.vi.meta.title,
  description: DEMO_TEXT.vi.meta.description,
  // The site's own icon, served beside the demo.
  icons: { icon: '/icon.svg' },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The theme script and the opening language change <html> before React takes over.
    <html lang="vi" className={fontVariables} suppressHydrationWarning>
      <body>
        <DemoRoot>{children}</DemoRoot>
        {/* The screens keep their filters and searches in the address; those are not counted. */}
        <SiteStats hideQuery />
      </body>
    </html>
  );
}
