import type { ReactNode } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { Sidebar, type NavBadge, type Tab } from './sidebar';

/** A tab's title, what it is for, and its actions at the right. */
export function PageHead(props: { title: string; body: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 px-8 pt-6 pb-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-h1 font-medium tracking-[-0.01em]">{props.title}</h1>
        <p className="max-w-[64ch] text-sm text-muted-foreground">{props.body}</p>
      </div>
      {props.actions && <div className="flex shrink-0 items-center gap-2">{props.actions}</div>}
    </header>
  );
}

/**
 * The server role's window: the sidebar of tabs at the left; at the right the tab's head, its body
 * scrolling under it, and the save bar of unsaved changes at the foot.
 */
export function ControlShell(props: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  status: ReactNode;
  badges: Partial<Record<Tab, NavBadge>>;
  version: string;
  data: string | null;
  head: ReactNode;
  savebar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      {/* One row the window's height: the toasts stay out of the grid, or they would take a second. */}
      <div className="grid h-svh grid-cols-[232px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-background">
      <Sidebar tab={props.tab} onTab={props.onTab} status={props.status} badges={props.badges} version={props.version} data={props.data} />
      <main className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)_auto]">
        {props.head}
        <div className="min-h-0 overflow-y-auto px-8 pt-1 pb-8">
          <div key={props.tab} className="flex flex-col gap-4">
            {props.children}
          </div>
        </div>
        {props.savebar}
      </main>
      </div>
      <Toaster />
    </>
  );
}
