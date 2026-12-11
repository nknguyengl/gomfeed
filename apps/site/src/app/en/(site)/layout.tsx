import type { ReactNode } from 'react';

import { SITE_METADATA, SiteRoot } from '../../../site-root';

export const metadata = SITE_METADATA;

export default function RootLayout({ children }: { children: ReactNode }) {
  return <SiteRoot locale="en">{children}</SiteRoot>;
}
