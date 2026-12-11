'use client';

import { ChevronDownIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

import { EnrollPanel } from './enroll-panel';

/**
 * Adding a computer without a browser, by a one-time token and a terminal command: folded under
 * "Advanced", since a seller installs the app instead and rarely needs it.
 */
export function EnrollAdvanced({ ws }: { ws: string }) {
  const t = useTranslations('agents.enroll');
  return (
    <Collapsible className="flex max-w-2xl flex-col gap-3">
      <h2 className="text-h2 font-semibold tracking-tight">
        <CollapsibleTrigger className="group/trigger focus-visible:focus-mark inline-flex items-center gap-2 rounded-sm text-left outline-none">
          {t('headlessFold')}
          <ChevronDownIcon aria-hidden className="text-muted-foreground size-5 shrink-0 transition-transform group-data-panel-open/trigger:rotate-180" />
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent className="flex flex-col gap-3">
        <p className="text-muted-foreground text-sm">{t('headlessDescription')}</p>
        <EnrollPanel ws={ws} />
      </CollapsibleContent>
    </Collapsible>
  );
}
