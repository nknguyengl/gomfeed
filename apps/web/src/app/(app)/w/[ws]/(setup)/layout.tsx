import type { ReactNode } from 'react';

/** The setup frame's page: no sidebar or app bar, the setup shell of each step fills it. */
export default function WorkspaceSetupLayout({ children }: { children: ReactNode }) {
  return <div className="bg-background flex min-h-svh flex-col">{children}</div>;
}
