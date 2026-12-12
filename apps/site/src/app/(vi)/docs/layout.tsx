import type { ReactNode } from 'react';

import { DocsRoot, docsRootMetadata } from '../../../features/docs/docs-root';

export const generateMetadata = () => docsRootMetadata('vi');

export default function GuidesLayout({ children }: { children: ReactNode }) {
  return <DocsRoot locale="vi">{children}</DocsRoot>;
}
