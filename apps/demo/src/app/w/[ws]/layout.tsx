import type { ReactNode } from 'react';

import { DEMO_WORKSPACE_ID } from '../../../data/ids';

export const dynamicParams = false;

/** Every address below names the one sample workspace. */
export const generateStaticParams = () => [{ ws: DEMO_WORKSPACE_ID }];

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return children;
}
