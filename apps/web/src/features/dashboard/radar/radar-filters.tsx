'use client';

import type { Channel } from '@gomfeed/contracts';
import { FlameIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { formatCount } from '@/lib/format';
import type { RadarFilter } from '@/data/radar-view';
import { useChannelName } from '@/lib/source-display';
import { cn } from '@/lib/utils';

export interface RadarFiltersProps {
  /** The channels on the face, in its order. */
  channels: readonly Channel[];
  /** Leads of the day per channel. */
  counts: Partial<Record<Channel, number>>;
  total: number;
  /** The day has more leads than were read, so the total is a floor. */
  more: boolean;
  value: RadarFilter;
  onChange: (filter: RadarFilter) => void;
}

function Pill({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'focus-visible:ring-ring/50 inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3',
        pressed ? 'bg-primary text-primary-foreground border-primary' : 'bg-card hover:border-border-hover',
      )}
    >
      {children}
    </button>
  );
}

/** One channel or all, and all leads or only the hot ones. Kept on the screen, not in the URL. */
export function RadarFilters({ channels, counts, total, more, value, onChange }: RadarFiltersProps) {
  const t = useTranslations('dashboard.radar.filters');
  const channelName = useChannelName();
  const format = useFormatter();
  const count = (n: number, floor = false) => (
    <span className="font-normal opacity-70 tabular-nums">{floor ? t('more', { count: formatCount(format, n) }) : formatCount(format, n)}</span>
  );
  return (
    <div
      role="group"
      aria-label={t('label')}
      className="flex items-center gap-2 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]"
    >
      <Pill pressed={value.channel === null} onClick={() => onChange({ ...value, channel: null })}>
        {t('all')} {count(total, more)}
      </Pill>
      {channels.map((channel) => (
        <Pill key={channel} pressed={value.channel === channel} onClick={() => onChange({ ...value, channel: value.channel === channel ? null : channel })}>
          {channelName(channel)} {count(counts[channel] ?? 0)}
        </Pill>
      ))}
      <span aria-hidden className="bg-border mx-1 h-5 w-px shrink-0" />
      <Pill pressed={value.hotOnly} onClick={() => onChange({ ...value, hotOnly: !value.hotOnly })}>
        <FlameIcon aria-hidden className={cn('size-3.5', value.hotOnly ? '' : 'text-hot')} />
        {t('hotOnly')}
      </Pill>
    </div>
  );
}
