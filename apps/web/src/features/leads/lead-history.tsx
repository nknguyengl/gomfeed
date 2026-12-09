'use client';

import type { LeadEvent } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { Timeline, TimelineContent, TimelineDate, TimelineHeader, TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle } from '@/components/reui/timeline';
import { formatDateTime, formatRelative } from '@/lib/format';

export interface LeadHistoryProps {
  /** Oldest first, as the hub sends them. */
  events: readonly LeadEvent[];
  me: string | null;
  now: number;
}

/** What happened to the lead, latest first, and who did it: a member or the hub. */
export function LeadHistory({ events, me, now }: LeadHistoryProps) {
  const t = useTranslations('leads.detail');
  const format = useFormatter();
  const latestFirst = [...events].reverse();

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">{t('history')}</h3>
      <Timeline value={latestFirst.length} render={<ol />}>
        {latestFirst.map((event, index) => (
          <TimelineItem key={`${index}-${event.kind}-${event.at}`} step={index + 1} render={<li />}>
            <TimelineHeader>
              <TimelineSeparator />
              <TimelineDate dateTime={event.at} title={formatDateTime(format, event.at)} className="tabular-nums">
                {formatRelative(format, event.at, now)}
              </TimelineDate>
              <TimelineTitle render={<h4 />}>{t(`events.${event.kind}`)}</TimelineTitle>
              <TimelineIndicator />
            </TimelineHeader>
            <TimelineContent className="text-xs">
              {t(`actor.${event.actor === null ? 'hub' : event.actor === me ? 'me' : 'member'}`)}
            </TimelineContent>
          </TimelineItem>
        ))}
      </Timeline>
    </section>
  );
}
