'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type Messages, NextIntlClientProvider, useTranslations } from 'next-intl';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { AppSidebar } from '@/components/app/app-sidebar';
import { AppTopbar } from '@/components/app/app-topbar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { HubFetcherProvider } from '@/data/data-source-context';
import { queryClientDefaults } from '@/data/query-client';
import { FORMATS, TIME_ZONE } from '@/i18n/config';
import { AppAdapterProvider } from '@/providers/app-adapter';
import { HubEventsContext, type HubEventsValue } from '@/providers/hub-events-provider';
import { WorkspaceProvider } from '@/providers/workspace-provider';

import { createDemoFetcher } from '../data/demo-fetcher';
import { DEMO_USER_ID } from '../data/ids';
import { createSampleHub, SAMPLE_WORKSPACE } from '../data/sample-hub';
import { useDemo } from './demo-context';

const SIDEBAR_STYLE = { '--sidebar-width': 'var(--sidebar-w)' } as CSSProperties;

/** There is no event stream: the demo's own writes refresh the screens. */
const LIVE: HubEventsValue = { status: 'live', alerts: [], dismiss: () => {} };

/** Long enough that the app's own confirmation shows first; one toast at a time is on screen. */
const NOTHING_POSTED_AFTER_MS = 700;
const NOTHING_POSTED_FOR_MS = 8000;

const TICK_MS = 30_000;

/** The app keeps unsaved reply text in the browser; the demo leaves none behind and starts without it. */
function forgetTypedReplies() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(`lead-draft:${DEMO_USER_ID}:`)) localStorage.removeItem(key);
  } catch {
    // Storage disabled: nothing was kept.
  }
}

function Frame({ children }: { children: ReactNode }) {
  const t = useTranslations('shell');
  const [open, setOpen] = useState(true);
  // The generated sidebar keeps its state in a cookie for the app's server; gomfeed.com sets no cookie.
  useEffect(() => {
    document.cookie = 'sidebar_state=; path=/; max-age=0';
  }, [open]);
  return (
    <SidebarProvider open={open} onOpenChange={setOpen} style={SIDEBAR_STYLE} className="min-h-0 flex-1 md:overflow-hidden">
      <a
        href="#main-content"
        className="bg-background focus:shadow-elevated sr-only z-(--z-toast) rounded-md px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <AppSidebar workspace={SAMPLE_WORKSPACE} />
      <SidebarInset className="min-w-0 md:overflow-hidden">
        <AppTopbar workspace={SAMPLE_WORKSPACE} />
        <div id="main-content" tabIndex={-1} className="flex w-full flex-1 flex-col gap-5 p-4 outline-none *:shrink-0 sm:p-6 md:overflow-y-auto">
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}

/**
 * The app's shell and screens over the sample workspace. Its data is made when it mounts, dated
 * back from that moment, and lives as long as the page: a reload starts over.
 */
export function DemoApp({ messages, children }: { messages: Messages; children: ReactNode }) {
  const { locale, text, chooseLocale, showNotice } = useDemo();
  const words = useRef(text);
  useEffect(() => {
    words.current = text;
  }, [text]);

  // The clock of the relative times. It moves with every write too: here a reply reads as posted
  // seconds after it was approved, and the app's own 30-second clock would date it in the future.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const [{ client, fetcher }] = useState(() => {
    forgetTypedReplies();
    const client = new QueryClient(queryClientDefaults);
    const fetcher = createDemoFetcher(createSampleHub(now), {
      onWritten: () => setNow(Date.now()),
      onApproved: () => setTimeout(() => toast(words.current.approved, { duration: NOTHING_POSTED_FOR_MS }), NOTHING_POSTED_AFTER_MS),
      onChanged: () => {
        setNow(Date.now());
        void client.invalidateQueries();
      },
      onUnsupported: () => showNotice('appOnly'),
    });
    return { now, client, fetcher };
  });
  useEffect(() => {
    window.addEventListener('pagehide', forgetTypedReplies);
    return () => window.removeEventListener('pagehide', forgetTypedReplies);
  }, []);
  // Neither has anywhere to go: there is no session to end, and the app's other pages are not here.
  const [adapter] = useState(() => ({ endSession: () => Promise.resolve(), leave: () => showNotice('appOnly') }));

  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone={TIME_ZONE} formats={FORMATS}>
      <NuqsAdapter>
        <QueryClientProvider client={client}>
          <HubFetcherProvider fetcher={fetcher} now={now} tick={false}>
            <AppAdapterProvider setLocale={chooseLocale} {...adapter}>
              <WorkspaceProvider workspace={SAMPLE_WORKSPACE}>
                <HubEventsContext value={LIVE}>
                  <TooltipProvider>
                    <Frame>{children}</Frame>
                    <Toaster />
                  </TooltipProvider>
                </HubEventsContext>
              </WorkspaceProvider>
            </AppAdapterProvider>
          </HubFetcherProvider>
        </QueryClientProvider>
      </NuqsAdapter>
    </NextIntlClientProvider>
  );
}
