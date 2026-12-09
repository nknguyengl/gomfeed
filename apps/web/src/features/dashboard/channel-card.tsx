'use client';

import type { Source } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { itemsByChannel } from '@/data/dashboard-view';
import { formatCount } from '@/lib/format';
import { sourceChip } from '@/lib/source-display';

import { CardLink } from './card-link';
import { DashboardCard, DashboardEmpty, DashboardList } from './dashboard-card';

/** Kept posts per channel and action as bars against the largest. */
export function ChannelCard({ ws, sources }: { ws: string; sources: readonly Source[] }) {
  const t = useTranslations('dashboard.byChannel');
  const format = useFormatter();
  const rows = itemsByChannel(sources);

  return (
    <DashboardCard title={t('title')} description={t('description')} action={<CardLink href={`/w/${ws}/items`}>{t('open')}</CardLink>}>
      {rows.length ? (
        <DashboardList label={t('title')}>
          {rows.map((row) => (
            <li
              key={`${row.channel}:${row.action}`}
              className="grid grid-cols-[7.5rem_minmax(0,1fr)_3rem] items-center gap-3 px-4 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)_4rem]"
            >
              <ChannelChip {...sourceChip(row)} />
              <div role="img" aria-label={t('bar', { count: row.items })} className="bg-surface-raised h-1.5 overflow-hidden rounded-full">
                <div className="bg-foreground h-full rounded-full" style={{ width: `${Math.max(row.share * 100, 2)}%` }} />
              </div>
              <span className="text-right font-mono text-xs tabular-nums">{formatCount(format, row.items)}</span>
            </li>
          ))}
        </DashboardList>
      ) : (
        <DashboardEmpty>{t('empty')}</DashboardEmpty>
      )}
    </DashboardCard>
  );
}
