import type { ReactNode } from 'react';

import { DocsRoot, docsRootMetadata } from '../../../features/docs/docs-root';

export const generateMetadata = () => docsRootMetadata('en');

export default function GuidesLayout({ children }: { children: ReactNode }) {
  return <DocsRoot locale="en">{children}</DocsRoot>;
}
