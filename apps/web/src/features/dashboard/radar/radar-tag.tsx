'use client';

import { useTranslations } from 'next-intl';

import { radarTag } from '@/data/radar-view';
import { cn } from '@/lib/utils';

const TONE = { hot: 'bg-hot-bg text-hot', good: 'bg-ok-bg text-ok', watch: 'bg-off-bg text-off' } as const;

/** How well a lead fits, in a word: Nóng, Đúng ý or Đáng xem. */
export function RadarTag({ score, className }: { score: number; className?: string }) {
  const t = useTranslations('dashboard.radar.tag');
  const tag = radarTag(score);
  return <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONE[tag], className)}>{t(tag)}</span>;
}
