import type { ReactNode } from 'react';

/** A setup page outside any workspace: no sidebar or app bar, the setup shell fills it. */
export default function SetupLayout({ children }: { children: ReactNode }) {
  return <div className="bg-background flex min-h-svh flex-col">{children}</div>;
}
