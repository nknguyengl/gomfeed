'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type CSSProperties, type KeyboardEvent, useState } from 'react';

import type { Channel } from '@gomfeed/contracts';

import { holderState, nowFor, passesFilter, type RadarBlip, type RadarFilter, radarTag } from '@/data/radar-view';
import { formatRelative } from '@/lib/format';
import { useChannelName } from '@/lib/source-display';

export interface RadarBlipsProps {
  blips: readonly RadarBlip[];
  filter: RadarFilter;
  now: number;
  /** The signed-in member, to tell their leads from a teammate's. */
  me: string | null;
  /** The lead lit by a hover or focus, here or in the dock. */
  litId: string | null;
  onLight: (id: string | null) => void;
  onOpen: (id: string) => void;
  /** The lead list, where a counted blip leads. */
  /** The lead list of the last 24 hours, narrowed to a channel when one is given. */
  leadsHref: (channel?: Channel) => string;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * One mark per blip, where its channel and age put it: hot leads in the warm accent, taken ones
 * hollow, the ones outside the filter faded. A blip of one lead is a button that opens it; a blip
 * of several carries their count and links to the lead list. A hover or focus lights the
 * blip's newest lead. The radar is one tab stop: the arrow keys walk the shown blips from the
 * newest, Home and End jump to either end. The sweep sets `--g` on each blip through `data-angle`;
 * `data-leads` names every lead a blip stands for.
 */
export function RadarBlips({ blips, filter, now, me, litId, onLight, onOpen, leadsHref }: RadarBlipsProps) {
  const t = useTranslations();
  const channelName = useChannelName();
  const format = useFormatter();
  const shownIds: string[] = blips.filter((blip) => blip.leads.some((lead) => passesFilter(lead, filter))).map((blip) => blip.id);
  const [current, setCurrent] = useState<string | null>(null);
  const stop = current && shownIds.includes(current) ? current : (shownIds[0] ?? null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!stop) return;
    const at = shownIds.indexOf(stop);
    const step = STEP[event.key];
    const next =
      step !== undefined
        ? shownIds[(at + step + shownIds.length) % shownIds.length]
        : event.key === 'Home'
          ? shownIds[0]
          : event.key === 'End'
            ? shownIds.at(-1)
            : undefined;
    if (!next) return;
    event.preventDefault();
    setCurrent(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-blip=${JSON.stringify(next)}]`)?.focus();
  };
  return (
    <div className="radar-blips" onKeyDown={onKeyDown}>
      {blips.map((blip) => {
        const passing = blip.leads.filter((lead) => passesFilter(lead, filter));
        const shown = passing.length > 0;
        // A faded blip still stands for all its leads; a shown one for those the filter keeps.
        const leads = shown ? passing : blip.leads;
        const newest = leads[0]!;
        const hot = leads.filter((lead) => radarTag(lead.score) === 'hot').length;
        const age = formatRelative(format, newest.detectedAt, nowFor(newest, now));
        const channel = channelName(blip.channel);
        const common = {
          className: 'radar-blip',
          style: { '--x': `${blip.x}%`, '--y': `${blip.y}%`, '--score': Math.max(...leads.map((lead) => lead.score)) } as CSSProperties,
          'data-blip': blip.id,
          'data-leads': blip.leads.map((lead) => lead.id).join(' '),
          'data-angle': blip.angle,
          'data-hot': hot ? '' : undefined,
          'data-dim': shown ? undefined : '',
          'data-lit': blip.leads.some((lead) => lead.id === litId) ? '' : undefined,
          tabIndex: blip.id === stop ? 0 : -1,
          onPointerEnter: () => onLight(newest.id),
          onPointerLeave: () => onLight(null),
          onFocus: () => {
            if (shown) setCurrent(blip.id);
            onLight(newest.id);
          },
          onBlur: () => onLight(null),
        };
        if (leads.length > 1) {
          return (
            <Link key={blip.id} {...common} href={leadsHref(blip.channel)} data-count={leads.length} aria-label={t('dashboard.radar.blipGroup', { count: leads.length, channel, age, hot })}>
              <span className="dot">{leads.length}</span>
            </Link>
          );
        }
        const tag = radarTag(newest.score);
        const holder = holderState(newest, me);
        return (
          <button
            key={blip.id}
            type="button"
            {...common}
            data-holder={holder}
            aria-label={t('dashboard.radar.blip', { author: newest.item.author ?? t('common.anonymous'), channel, age, tag, holder })}
            onClick={() => onOpen(newest.id)}
          >
            <span className="dot" />
          </button>
        );
      })}
    </div>
  );
}
