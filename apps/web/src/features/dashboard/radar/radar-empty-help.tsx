'use client';

import type { Channel } from '@gomfeed/contracts';
import { ArrowRightIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';

import { useChannelName } from '@/lib/source-display';

export interface RadarEmptyHelpProps {
  ws: string;
  /** Posts read and posts matching the industry in the day, when the hub's counts are in. */
  read: { items: number; matches: number } | null;
  hasIndustry: boolean;
  /** The day did catch leads, all skipped, stale or not scored yet: none to show, but not none caught. */
  caught: boolean;
  /** Channels that have sources, none switched on. */
  quiet: readonly Channel[];
  /** The member may add sources and switch them on. */
  canManageSources: boolean;
  /** The member may change the industry, the description and the keywords. */
  canConfigure: boolean;
}

/**
 * Why the day caught no lead, from what the radar did read, and what the member can do about it:
 * choose an industry, switch a quiet channel on, add sources, widen the description.
 */
export function RadarEmptyHelp({ ws, read, hasIndustry, caught, quiet, canManageSources, canConfigure }: RadarEmptyHelpProps) {
  const t = useTranslations('dashboard.radar.why');
  const channelName = useChannelName();
  const steps = [
    canConfigure && !hasIndustry ? { key: 'industry' as const, href: `/w/${ws}/settings/topics` } : null,
    canManageSources && quiet.length ? { key: 'channels' as const, href: `/w/${ws}/sources?enabled=off` } : null,
    canManageSources ? { key: 'sources' as const, href: `/w/${ws}/sources?new=true` } : null,
    canConfigure && hasIndustry ? { key: 'widen' as const, href: `/w/${ws}/settings/topics` } : null,
  ].filter((step) => step !== null);
  const fact = caught ? t('caught') : !read ? null : !read.items ? t('nothingRead') : hasIndustry ? t('noLead', read) : t('noIndustry', { items: read.items });

  return (
    <section aria-labelledby="radar-why-title" className="bg-card flex min-w-0 flex-col gap-2 rounded-xl px-3.5 py-3 shadow-card">
      <h2 id="radar-why-title" className="text-sm font-semibold">
        {t('title')}
      </h2>
      {fact ? <p className="text-muted-foreground text-sm">{fact}</p> : null}
      {steps.length ? (
        <ul className="flex flex-col">
          {steps.map(({ key, href }) => (
            <li key={key}>
              <Link
                href={href}
                className="hover:bg-accent focus-visible:ring-ring/50 -mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1.5 outline-none focus-visible:ring-3"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-medium">{t(`${key}.label`)}</span>
                  <span className="text-muted-foreground text-xs">
                    {t(`${key}.hint`, { channels: quiet.map((channel) => channelName(channel)).join(', ') })}
                  </span>
                </span>
                <ArrowRightIcon aria-hidden className="text-muted-foreground size-4 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
