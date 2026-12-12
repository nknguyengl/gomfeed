import { createContext, type ReactNode, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Toaster } from '@/components/ui/sonner';
import type { LangPref } from '../lib/bridge';
import { isMac } from '../lib/platform';
import { type NavBadge, type NavGroup, Sidebar } from './sidebar';

/** Where a tab's body puts what it shows outside its scrolling part: head actions, a save bar. */
interface Slots {
  actions: HTMLElement | null;
  foot: HTMLElement | null;
  setActions: (el: HTMLElement | null) => void;
  setFoot: (el: HTMLElement | null) => void;
}

const SlotsContext = createContext<Slots>({ actions: null, foot: null, setActions: () => {}, setFoot: () => {} });

/** Buttons a tab's body adds to the page head, next to the head's own. */
export function TabActions({ children }: { children: ReactNode }) {
  const el = useContext(SlotsContext).actions;
  return el ? createPortal(children, el) : null;
}

/** What a tab's body shows at the window's foot, under the scrolling part: its save bar. */
export function TabFoot({ children }: { children: ReactNode }) {
  const el = useContext(SlotsContext).foot;
  return el ? createPortal(children, el) : null;
}

/**
 * A tab's title, what it is for, and its actions at the right. It starts at the window's top: on macOS
 * it stands in for the title bar, so it moves the window, except by its buttons.
 */
export function PageHead(props: { title: string; body: string; actions?: ReactNode }) {
  const { setActions } = useContext(SlotsContext);
  return (
    <header data-tauri-drag-region={isMac() ? 'deep' : undefined} className="flex flex-wrap items-end justify-between gap-4 px-8 pt-9 pb-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-xl/snug font-medium tracking-[-0.01em]">{props.title}</h1>
        <p className="max-w-[64ch] text-sm text-muted-foreground">{props.body}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {props.actions}
        <div ref={setActions} className="contents" />
      </div>
    </header>
  );
}

/**
 * The window of a set-up computer, server or member: the sidebar of tabs at the left; at the right the
 * tab's head, its body scrolling under it, and the save bar of unsaved changes at the foot.
 */
export function ControlShell<T extends string>(props: {
  /** The tabs in their groups; without them, the server window's. */
  groups?: NavGroup<T>[];
  tab: T;
  onTab: (tab: T) => void;
  status: ReactNode;
  badges: Partial<Record<T, NavBadge>>;
  version: string;
  language: LangPref;
  onLanguage: (language: LangPref) => Promise<void>;
  data: string | null;
  head: ReactNode;
  children: ReactNode;
}) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  return (
    <SlotsContext.Provider value={{ actions, foot, setActions, setFoot }}>
      {/* One row the window's height: the toasts stay out of the grid, or they would take a second. */}
      <div className="grid h-svh grid-cols-[256px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-background">
      <Sidebar
        groups={props.groups}
        tab={props.tab}
        onTab={props.onTab}
        status={props.status}
        badges={props.badges}
        version={props.version}
        language={props.language}
        onLanguage={props.onLanguage}
        data={props.data}
      />
      <main className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)_auto]">
        {props.head}
        <div className="min-h-0 overflow-y-auto px-8 pt-1 pb-8">
          <div key={props.tab} className="flex flex-col gap-4">
            {props.children}
          </div>
        </div>
        <div ref={setFoot} />
      </main>
      </div>
      <Toaster />
    </SlotsContext.Provider>
  );
}
