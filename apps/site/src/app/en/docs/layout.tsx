import type { ReactNode } from 'react';

import { DocsRoot } from '../../../features/docs/docs-root';
import { SITE_METADATA } from '../../../site-root';

export const metadata = SITE_METADATA;

export default function GuidesLayout({ children }: { children: ReactNode }) {
  return <DocsRoot locale="en">{children}</DocsRoot>;
}
