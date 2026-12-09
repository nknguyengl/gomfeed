'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { type KeyboardEvent, useState } from 'react';

import { type ActivityHour, activityTotals } from '@/data/radar-view';

/** The tallest bar's share of the strip's height, which leaves room for the dot over an hour with leads. */
const FULL_BAR = 82;
/** The shortest bar of an hour that read anything, so one post still shows beside a busy hour. */
const LEAST_BAR = 10;
const HOUR_MS = 3_600_000;

/**
 * The radar's day as a strip: one bar per hour, as tall as the posts first read in it, oldest on
 * the left; an hour that caught a lead is coloured and carries a dot. The line under it sums the
 * day, or reads one hour: the one under the pointer, the one tapped, or the one the arrow keys
 * reach once the strip has focus (Home and End jump to either end, Escape returns to the day).
 * `more` marks the lead count as a floor.
 */
export function RadarActivity({ hours, showMatches, more = false }: { hours: readonly ActivityHour[]; showMatches: boolean; more?: boolean }) {
  const t = useTranslations('dashboard.radar.activity');
  const format = useFormatter();
  const [at, setAt] = useState<number | null>(null);
  const totals = activityTotals(hours);
  const leads = hours.reduce((sum, hour) => sum + hour.leads, 0);
  const most = Math.max(1, ...hours.map((hour) => hour.items));
  const summary = t(showMatches ? 'summaryMatched' : 'summary', { items: totals.items, matches: totals.matches, leads, more: more ? 'yes' : 'no' });
  const clock = (time: number) => format.dateTime(new Date(time), { hour: '2-digit', minute: '2-digit' });
  const pointed = at === null ? null : hours[at];
  const readout = pointed ? t('hour', { from: clock(pointed.from), to: clock(pointed.from + HOUR_MS), items: pointed.items, leads: pointed.leads }) : summary;
  const last = hours.length - 1;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = at ?? last;
    const next =
      event.key === 'ArrowLeft' || event.key === 'ArrowDown'
        ? Math.max(0, at === null ? last : from - 1)
        : event.key === 'ArrowRight' || event.key === 'ArrowUp'
          ? Math.min(last, from + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : event.key === 'Escape'
                ? null
                : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setAt(next);
  };

  return (
    <div className="radar-activity flex flex-col gap-1.5">
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('label')}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at ?? last}
        aria-valuetext={readout}
        className="bars flex h-10 items-end gap-0.5"
        onKeyDown={onKeyDown}
        onBlur={() => setAt(null)}
        // A finger has no hover: its hour stays until a tap elsewhere takes the focus.
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') setAt(null);
        }}
      >
        {hours.map((hour, index) => (
          <span
            key={hour.from}
            className="col"
            data-lead={hour.leads ? '' : undefined}
            data-hot={hour.hot ? '' : undefined}
            data-on={at === index ? '' : undefined}
            onPointerEnter={() => setAt(index)}
            onClick={() => setAt(index)}
          >
            <i style={{ height: hour.items ? `${Math.max(LEAST_BAR, (hour.items / most) * FULL_BAR)}%` : undefined }} />
          </span>
        ))}
      </div>
      <div className="text-muted-foreground flex items-baseline gap-2 text-xs">
        <span className="shrink-0">{t('start')}</span>
        <span className="text-foreground min-w-0 flex-1 truncate text-center tabular-nums">{readout}</span>
        <span className="shrink-0">{t('end')}</span>
      </div>
    </div>
  );
}
