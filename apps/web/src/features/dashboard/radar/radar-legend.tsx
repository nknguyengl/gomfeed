'use client';

import { InfoIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** What the marks on the face say, each beside a dot drawn the way the radar draws it. */
const KEYS = [
  ['near', 'legend-near'],
  ['size', 'legend-size'],
  ['hot', 'legend-hot'],
  ['taken', 'legend-taken'],
  ['count', 'legend-count'],
  ['dust', 'legend-dust'],
] as const;

/** How to read the radar, behind an icon: it opens under the pointer, and on a press for keyboard and touch. */
export function RadarLegend({ className }: { className?: string }) {
  const t = useTranslations('dashboard.radar.legend');
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={100}
        render={<Button variant="ghost" size="icon" aria-label={t('title')} className={cn('text-muted-foreground', className)} />}
      >
        <InfoIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="radar-legend w-auto max-w-80 gap-2 px-3.5 py-3">
        <PopoverTitle className="text-sm font-semibold">{t('title')}</PopoverTitle>
        <ul className="flex flex-col gap-1.5">
          {KEYS.map(([key, dot]) => (
            <li key={key} className="text-muted-foreground flex items-center gap-2.5 text-xs">
              <span aria-hidden className="grid size-4 shrink-0 place-items-center">
                <i className={dot} />
              </span>
              {t(key)}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
