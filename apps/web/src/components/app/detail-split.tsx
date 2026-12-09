'use client';

import { type ReactNode, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

/**
 * Below the `xl` breakpoint (90rem) the list needs the whole width: the detail column beside it
 * squeezes the Items table into scrolling sideways. There the picked row opens in a dialog.
 */
const NARROW = '(width < 90rem)';

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(NARROW);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/** The server renders the side-by-side layout; CSS hides it below `xl` until the client knows. */
function useNarrow() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
}

/** A list and the detail of its picked row, side by side from `xl` up. */
export function DetailSplit({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_var(--detail-w)]">{children}</div>;
}

export interface DetailAsideProps {
  label: string;
  /** The picked row's id, null when nothing is picked. */
  selectedId: string | null;
  /** Clears the pick; the dialog calls it on Esc or a click outside. */
  onClose: () => void;
  children: ReactNode;
}

/**
 * The detail of the picked row: a sticky column beside the list from `xl` up, a dialog below it.
 * The dialog keeps showing the last picked row while it fades out, and on close hands focus back
 * to the control that opened it (the dialog has no trigger of its own to return to).
 */
export function DetailAside({ label, selectedId, onClose, children }: DetailAsideProps) {
  const narrow = useNarrow();
  const [shown, setShown] = useState(children);
  if (selectedId && shown !== children) setShown(children);
  const opener = useRef<HTMLElement | null>(null);
  const open = selectedId !== null;

  // Before the dialog takes focus, so the active element is still the row that was picked.
  useLayoutEffect(() => {
    if (open && narrow && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      opener.current = document.activeElement;
    }
  }, [open, narrow]);

  if (narrow) {
    return (
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
        <DialogContent
          showCloseButton={false}
          finalFocus={opener}
          className="shadow-elevated gap-0 overflow-y-auto p-0 sm:max-w-xl [&>[data-slot=card]]:rounded-none [&>[data-slot=card]]:shadow-none"
        >
          <DialogTitle className="sr-only">{label}</DialogTitle>
          {shown}
        </DialogContent>
      </Dialog>
    );
  }

  // The card's edge is a ring drawn outside its box, which the scrolling column would clip; a pixel
  // of padding keeps it inside, and the matching negative margin keeps the card on the list's line.
  return (
    <aside
      aria-label={label}
      className="max-xl:hidden xl:sticky xl:top-6 xl:-m-px xl:max-h-[calc(100svh-var(--topbar-h)-4rem)] xl:overflow-y-auto xl:p-px"
    >
      {children}
    </aside>
  );
}

/** What the detail column says instead of a row: nothing picked yet, or the picked row is gone. */
export function DetailPlaceholder({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
