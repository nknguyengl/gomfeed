'use client';

import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';

import type { PageCount } from '@/data/dashboard-view';
import type { RadarSummary } from '@/data/radar-view';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

import { useCountUp } from './use-count-up';

export interface RadarHeroProps {
  ws: string;
  summary: RadarSummary;
  /** Some lead of the day is hot, taken or not: tells "all taken" from "none yet". */
  anyHot: boolean;
  /** Leads waiting for approval. */
  waiting: PageCount;
  /** Leads with a reply posted. */
  posted: number;
  /** Posts that match the industry; null while the workspace has none. */
  matches: number | null;
  /** Posts read by every source. */
  items: number;
}

interface Tile {
  key: 'waiting' | 'posted' | 'matches' | 'items';
  value: string;
  href: string;
  /** The tile's tint and the color of its number. */
  tone: [string, string];
}

/** The day in one number, what to do about it, and four counts that each open their screen. */
export function RadarHero({ ws, summary, anyHot, waiting, posted, matches, items }: RadarHeroProps) {
  const t = useTranslations('dashboard.radar.hero');
  const format = useFormatter();
  const { day, hotOpen } = summary;
  const dayShown = useCountUp(day.count);
  const count = (value: PageCount) => (value.more ? t('more', { count: formatCount(format, value.count) }) : formatCount(format, value.count));

  const sub =
    day.count === 0
      ? t('none')
      : hotOpen > 0
        ? t.rich('hotOpen', { count: hotOpen, hot: (chunks) => <b className="text-hot font-semibold">{chunks}</b> })
        : anyHot
          ? t('hotTaken')
          : t('noHot');

  const tiles = ([
    { key: 'waiting', value: count(waiting), href: `/w/${ws}/leads?status=pending_approval`, tone: ['bg-surface-raised', ''] },
    { key: 'posted', value: formatCount(format, posted), href: `/w/${ws}/leads?status=posted`, tone: ['bg-ok-bg', 'text-ok'] },
    { key: 'matches', value: matches === null ? '' : formatCount(format, matches), href: `/w/${ws}/items?match=industry`, tone: ['bg-tone-info-bg', 'text-tone-info'] },
    { key: 'items', value: formatCount(format, items), href: `/w/${ws}/items`, tone: ['bg-surface-raised', ''] },
  ] satisfies Tile[]).filter((tile) => tile.key !== 'matches' || matches !== null);

  return (
    <section aria-label={t('label')} className="flex flex-wrap items-center gap-x-6 gap-y-3 max-md:flex-col max-md:items-stretch">
      <div className="flex min-w-0 items-center gap-3.5">
        <b data-slot="radar-day" className="text-6xl leading-none font-semibold tracking-[-0.035em] tabular-nums max-md:text-5xl">
          {count({ ...day, count: dayShown })}
        </b>
        <div className="flex min-w-0 flex-col">
          <strong className="text-base font-semibold">{t('unit', { count: day.count })}</strong>
          <span className="text-muted-foreground text-sm text-pretty">{sub}</span>
        </div>
      </div>
      <ul className="grid grid-flow-col gap-2 md:ms-auto max-md:auto-cols-fr">
        {tiles.map((tile) => (
          <li key={tile.key} className="min-w-0">
            <Link
              href={tile.href}
              className={cn(
                'focus-visible:ring-ring/50 flex flex-col rounded-xl px-3.5 py-2 transition-[filter] outline-none hover:brightness-95 focus-visible:ring-3 max-md:px-2 max-md:py-1.5',
                tile.tone[0],
              )}
            >
              <span className="text-muted-foreground truncate text-xs">{t(tile.key)}</span>
              <span className={cn('text-xl leading-tight font-semibold tracking-[-0.01em] tabular-nums max-md:text-lg', tile.tone[1])}>{tile.value}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
