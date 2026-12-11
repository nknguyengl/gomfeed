'use client';

import type { ReactNode } from 'react';
import type { DesktopOs } from '@gomfeed/web-kit/desktop-download';

import { useDesktopOs } from './use-desktop-os';

/** A system's download card, marked once the browser turns out to run that system. */
export function OsCard({ os, children }: { os: DesktopOs; children: ReactNode }) {
  const match = useDesktopOs() === os;
  return (
    <article className="lp-dl-card lp-span-6" data-match={match ? '' : undefined} aria-labelledby={`dl-${os}`}>
      {children}
    </article>
  );
}
