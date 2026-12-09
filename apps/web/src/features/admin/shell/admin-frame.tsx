'use client';

import { usePathname } from 'next/navigation';
import type { CSSProperties, ReactNode } from 'react';

import { SidebarProvider } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

import { SIGNAL_ROOM_PATH } from './admin-nav';

// The workspace shell's width token, so both frames line up.
const SIDEBAR_STYLE = { '--sidebar-width': 'var(--sidebar-w)' } as CSSProperties;

/**
 * The back office's outer frame. The signal room takes the whole screen: there the sidebar is left
 * out (the top bar lists the sections instead) and the frame turns dark with the room
 * (`signal-shell`, styled in signal-room.css). Every other section keeps the sidebar and the
 * app's theme.
 */
export function AdminFrame({ defaultOpen, sidebar, children }: { defaultOpen: boolean; sidebar: ReactNode; children: ReactNode }) {
  const inSignalRoom = usePathname() === SIGNAL_ROOM_PATH;
  return (
    <SidebarProvider defaultOpen={defaultOpen} style={SIDEBAR_STYLE} className={cn('md:h-svh md:overflow-hidden', inSignalRoom && 'dark signal-shell')}>
      {inSignalRoom ? null : sidebar}
      {children}
    </SidebarProvider>
  );
}
