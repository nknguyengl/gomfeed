'use client';

import { SearchIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';

const CommandMenu = dynamic(() => import('./command-menu'), { ssr: false });

const noSubscribe = () => () => {};
const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The search button of the top bar and the Cmd/Ctrl+K shortcut that opens the command menu. The
 * menu module loads on the first request, then stays mounted so it can animate closed.
 */
export function CommandMenuButton({ ws }: { ws: string }) {
  const t = useTranslations('shell.command');
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  // The platform is unknown on the server, which renders the Ctrl hint until hydrated.
  const mac = useSyncExternalStore(noSubscribe, onMac, () => false);
  const show = (next: boolean) => {
    if (next) setRequested(true);
    setOpen(next);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setRequested(true);
      setOpen((value) => !value);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <Button variant="outline" aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} onClick={() => show(true)} className="text-muted-foreground shrink-0">
        <SearchIcon aria-hidden />
        <span className="sr-only sm:not-sr-only">{t('open')}</span>
        <kbd aria-hidden className="bg-muted hidden rounded-sm px-1.5 font-mono text-xs sm:inline">
          {mac ? '⌘K' : 'Ctrl K'}
        </kbd>
      </Button>
      {requested ? <CommandMenu ws={ws} open={open} onOpenChange={show} /> : null}
    </>
  );
}
