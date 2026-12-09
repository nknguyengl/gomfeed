'use client';

import { useQuery } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useHubFetcher } from '@/data/data-source-context';
import { leadDetailQuery } from '@/data/queries';
import { LEAD_CONTACT_ID } from '@/features/leads/lead-contact';
import { LeadDetailContent } from '@/features/leads/lead-detail';

import type { OpenAt } from './radar-card';

export interface RadarLeadSheetProps {
  ws: string;
  me: string | null;
  /** The lead in `?lead=`, null when the sheet is closed. */
  leadId: string | null;
  /** Where to open it: Zalo opens at the contact block. */
  at: OpenAt;
  onClose: () => void;
}

/**
 * The lead from the radar in a sheet on the right: the same detail as the Leads screen, to claim,
 * contact, edit the draft and approve without leaving Tổng quan. It keeps the last lead while it
 * slides out and hands focus back to the blip, card or row that opened it.
 */
export function RadarLeadSheet({ ws, me, leadId, at, onClose }: RadarLeadSheetProps) {
  const t = useTranslations();
  const [shown, setShown] = useState(leadId);
  if (leadId && shown !== leadId) setShown(leadId);
  const open = leadId !== null;
  const opener = useRef<HTMLElement | null>(null);

  // Before the sheet takes focus, so the active element is still what opened it.
  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      opener.current = document.activeElement;
    }
  }, [open]);

  // Zalo opens the sheet at the contact block, once the lead has loaded and the block exists.
  const loaded = useQuery({ ...leadDetailQuery(useHubFetcher(), ws, leadId ?? ''), enabled: leadId !== null }).isSuccess;
  useEffect(() => {
    if (!open || at !== 'contact' || !loaded) return;
    const frame = requestAnimationFrame(() => document.getElementById(LEAD_CONTACT_ID)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [open, at, loaded]);

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent showCloseButton={false} finalFocus={opener} className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-(--detail-w)">
        <SheetHeader className="sticky top-0 z-10 border-b bg-popover pr-12">
          <SheetTitle>{t('leads.detail.label')}</SheetTitle>
        </SheetHeader>
        <SheetClose render={<Button variant="ghost" size="icon" className="absolute top-3 right-3 z-10" aria-label={t('common.close')} />}>
          <XIcon aria-hidden />
        </SheetClose>
        {shown ? <LeadDetailContent ws={ws} selectedId={shown} me={me} /> : null}
      </SheetContent>
    </Sheet>
  );
}
