'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type RefObject, useLayoutEffect, useRef } from 'react';

import { BrandLogo } from '@/components/app/brand-logo';
import type { Channel } from '@gomfeed/contracts';

import { type FeedEvent, type Listening, type RadarLead, radarTag } from '@/data/radar-view';
import { useErrorText } from '@/lib/error-text';
import { formatDateTime } from '@/lib/format';
import { useSourceName } from '@/lib/source-display';
import { cn } from '@/lib/utils';

import { listeningWord } from './listening-chip';
import { MOTION, play } from './radar-motion';
import { RadarTag } from './radar-tag';

export interface RadarFeedProps {
  events: readonly FeedEvent[];
  listening: Listening;
  onOpen: (id: string) => void;
  /** The lead list, where a row of several leads goes. */
  /** The lead list of the last 24 hours, narrowed to a channel when one is given. */
  leadsHref: (channel?: Channel) => string;
}

// A row of several leads keeps its key while newer leads of the minute join: the oldest names it.
const eventKey = (event: FeedEvent) =>
  event.kind === 'lead' ? `lead-${event.lead.id}` : event.kind === 'leads' ? `leads-${event.leads.at(-1)!.id}` : `run-${event.source.id}-${event.at}`;

/** Opens each row the feed did not show before; the first list shows still, and so does a list read again. */
function useNewRows(list: RefObject<HTMLOListElement | null>, keys: readonly string[]) {
  const seen = useRef<Set<string> | null>(null);
  const key = keys.join(' ');
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = new Set(keys);
    if (!before || !list.current) return;
    for (const row of list.current.querySelectorAll<HTMLElement>(':scope > li[data-event]')) {
      if (before.has(row.dataset.event!)) continue;
      play(row, [{ height: '0', opacity: 0 }, { height: `${row.offsetHeight}px`, opacity: 1 }], { duration: MOTION.feedRow, easing: MOTION.ease });
      const tint = row.dataset.hot !== undefined ? 'color-mix(in srgb, var(--hot) 16%, transparent)' : 'color-mix(in srgb, var(--ink) 8%, transparent)';
      if (row.dataset.lead !== undefined) play(row.firstElementChild, [{ backgroundColor: tint }, { backgroundColor: 'transparent' }], { duration: MOTION.feedTint, easing: 'ease-out' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, list]);
}

const hotOf = (leads: readonly RadarLead[]) => leads.filter((lead) => radarTag(lead.score) === 'hot').length;
/** The channel every lead shares, if they share one. */
const oneChannel = (leads: readonly RadarLead[]): Channel | undefined =>
  leads.every((lead) => lead.item.channel === leads[0]!.item.channel) ? leads[0]!.item.channel : undefined;

const ROW = 'flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-sm';

/**
 * What the radar just did, newest first: the leads it caught (one opens; several caught in a minute
 * go to the lead list) and each source's last read.
 */
export function RadarFeed({ events, listening, onOpen, leadsHref }: RadarFeedProps) {
  const t = useTranslations('dashboard.radar');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const sourceName = useSourceName();
  const errorText = useErrorText();
  const word = listeningWord(listening);
  const interactive = 'hover:bg-accent focus-visible:ring-ring/50 outline-none focus-visible:ring-3';
  const list = useRef<HTMLOListElement>(null);
  useNewRows(list, events.map(eventKey));
  const clock = (at: string) => (
    <time dateTime={at} title={formatDateTime(format, at)} className="text-muted-foreground w-10 shrink-0 text-xs font-medium tabular-nums">
      {format.dateTime(new Date(at), { hour: '2-digit', minute: '2-digit' })}
    </time>
  );

  return (
    <section aria-labelledby="radar-feed-title" className="bg-card flex min-w-0 flex-col gap-2 rounded-xl px-3.5 py-3 shadow-card">
      <header className="flex min-w-0 items-baseline gap-2">
        <h2 id="radar-feed-title" className="text-sm font-semibold">
          {t('feed.title')}
        </h2>
        <span className={cn('ms-auto truncate text-xs', word === 'live' ? 'text-muted-foreground' : 'text-off')}>
          {word === 'live' ? t('feed.listening', { sources: listening.sources, channels: listening.channels }) : t(`stage.${word}`)}
        </span>
      </header>
      {events.length ? (
        <ol ref={list} aria-label={t('feed.label')} className="flex flex-col">
          {events.map((event) =>
            event.kind === 'lead' ? (
              <li key={eventKey(event)} data-event={eventKey(event)} data-lead="" data-hot={radarTag(event.lead.score) === 'hot' ? '' : undefined} className="overflow-hidden">
                <button type="button" className={cn(ROW, interactive)} onClick={() => onOpen(event.lead.id)}>
                  {clock(event.at)}
                  <BrandLogo name={event.lead.item.channel} />
                  <span className="min-w-0 flex-1 truncate">
                    <b className="font-semibold">{event.lead.item.author ?? tCommon('anonymous')}</b>: {event.lead.item.text}
                  </span>
                  <RadarTag score={event.lead.score} />
                </button>
              </li>
            ) : event.kind === 'leads' ? (
              <li key={eventKey(event)} data-event={eventKey(event)} data-lead="" data-hot={hotOf(event.leads) ? '' : undefined} className="overflow-hidden">
                <Link href={leadsHref(oneChannel(event.leads))} className={cn(ROW, interactive)}>
                  {clock(event.at)}
                  <BrandLogo name={event.leads[0]!.item.channel} />
                  <span className="min-w-0 flex-1 truncate font-semibold">{t('feed.caught', { count: event.leads.length, hot: hotOf(event.leads) })}</span>
                </Link>
              </li>
            ) : (
              <li key={eventKey(event)} data-event={eventKey(event)} className={cn(ROW, 'text-muted-foreground overflow-hidden')}>
                {clock(event.at)}
                <BrandLogo name={event.source.channel} />
                <span className="min-w-0 flex-1 truncate">
                  {event.outcome.kind === 'running'
                    ? t('feed.running', { source: sourceName(event.source) })
                    : event.outcome.kind === 'ok'
                      ? t('feed.fresh', { source: sourceName(event.source), count: event.outcome.fresh })
                      : t('feed.failed', { source: sourceName(event.source), reason: errorText(event.outcome.code).short })}
                </span>
              </li>
            ),
          )}
        </ol>
      ) : (
        <p className="text-muted-foreground py-2 text-sm">{t('feed.empty')}</p>
      )}
    </section>
  );
}
