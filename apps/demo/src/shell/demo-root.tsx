'use client';

import type { Messages } from 'next-intl';
import { usePathname } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { Spinner } from '@/components/ui/spinner';
import { type AppLocale, DEFAULT_LOCALE } from '@/i18n/config';
import { ThemeProvider } from '@/providers/theme-provider';

import { DEMO_TEXT, keepLocale, loadMessages, openingLocale } from '../i18n';
import { DemoApp } from './demo-app';
import { DemoBar } from './demo-bar';
import { DemoContext, type Notice } from './demo-context';
import { guardLinks } from './link-guard';
import { NoticeDialog } from './notice-dialog';

type Loaded = { locale: AppLocale; messages: Messages } | 'failed' | null;

/**
 * The root of every page. The exported HTML carries only the label bar and a wait: the language comes
 * from the address and the sample data is dated from the visit, which only the browser knows.
 */
export function DemoRoot({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState<Loaded>(null);
  const [notice, setNotice] = useState<{ kind: Notice; open: boolean }>({ kind: 'appOnly', open: false });
  const pathname = usePathname();
  const ready = loaded !== null && loaded !== 'failed';
  const locale = ready ? loaded.locale : DEFAULT_LOCALE;
  const text = DEMO_TEXT[locale];

  useEffect(() => {
    const opening = openingLocale(window.location.search);
    // Only a language that a reload would lose is kept: the redirects of the demo drop the link's query.
    if (opening !== DEFAULT_LOCALE) keepLocale(opening);
    loadMessages(opening).then(
      (messages) => setLoaded({ locale: opening, messages }),
      () => setLoaded('failed'),
    );
  }, []);

  const chooseLocale = useCallback(async (next: AppLocale) => {
    const messages = await loadMessages(next);
    keepLocale(next);
    setLoaded({ locale: next, messages });
  }, []);
  const showNotice = useCallback((kind: Notice) => setNotice({ kind, open: true }), []);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = text.meta.title;
  }, [locale, text, pathname]);
  useEffect(() => guardLinks(locale, showNotice), [locale, showNotice]);

  const value = useMemo(() => ({ locale, text, chooseLocale, showNotice }), [locale, text, chooseLocale, showNotice]);
  return (
    <ThemeProvider>
      <DemoContext value={value}>
        <div className="demo-frame flex min-h-svh flex-col md:h-svh md:min-h-0">
          <DemoBar />
          {ready ? (
            <DemoApp messages={loaded.messages}>{children}</DemoApp>
          ) : (
            <div role="status" className="text-muted-foreground flex flex-1 items-center justify-center gap-2 p-6 text-sm">
              {loaded === 'failed' ? (
                text.loadFailed
              ) : (
                <>
                  <Spinner aria-hidden role={undefined} aria-label={undefined} />
                  {text.loading}
                </>
              )}
            </div>
          )}
        </div>
        <NoticeDialog notice={notice.kind} open={notice.open} onClose={() => setNotice((shown) => ({ ...shown, open: false }))} />
      </DemoContext>
    </ThemeProvider>
  );
}
