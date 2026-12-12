import { TriangleAlertIcon } from 'lucide-react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Toaster } from '@/components/ui/sonner';
import { Spinner } from '@/components/ui/spinner';
import type { LangPref } from '../lib/bridge';
import { isMac } from '../lib/platform';
import { type NavBadge, type NavGroup, type SidebarFact, Sidebar } from './sidebar';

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
 * The status tab's first card, and every tab's while the server is busy: what runs here in a headline,
 * with a spinner while it changes, a line under it, what goes with it (addresses), its buttons at the
 * right, and at its foot the progress and what went wrong.
 */
export function StateCard(props: {
  /** The headline's id, which names the card. */
  id: string;
  headline: ReactNode;
  busy: boolean;
  subline?: string;
  /** Under the line: addresses, a workspace. */
  children?: ReactNode;
  actions?: ReactNode;
  /** At the card's foot: progress, check results, an error. */
  foot?: ReactNode;
}) {
  return (
    <section aria-labelledby={props.id} className="flex flex-col gap-3 rounded-xl bg-card px-4 py-3.5 shadow-card">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <h2 id={props.id} className="flex items-center gap-2 text-h2 font-semibold tracking-tight tabular-nums" aria-live="polite">
            {props.busy && <Spinner aria-hidden />}
            {props.headline}
          </h2>
          {props.subline && <p className="mt-0.5 text-sm text-muted-foreground">{props.subline}</p>}
          {props.children}
        </div>
        {props.actions}
      </div>
      {props.foot}
    </section>
  );
}

/** Something to do before all works, under the state card: what it is in bold, why, and the one button that fixes it. */
export function NoticeBar(props: { title: string; body: string; action: string; onAction: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl bg-warn-bg px-4 py-3 text-sm">
      <TriangleAlertIcon className="size-4 shrink-0 text-warn" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{props.title}</span> {props.body}
      </p>
      <Button variant="outline" onClick={props.onAction}>
        {props.action}
      </Button>
    </div>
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
  /** A line at the sidebar's foot under the version: the server's data kept, the agent's version. */
  fact: SidebarFact | null;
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
        fact={props.fact}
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
