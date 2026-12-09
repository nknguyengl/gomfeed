import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';

import { docsLayoutOptions } from '@/features/docs/layout-options';
import { docsSource } from '@/lib/docs-source';

export default async function GuidesLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <DocsLayout tree={docsSource.getPageTree(locale)} {...await docsLayoutOptions()}>
      {children}
    </DocsLayout>
  );
}
