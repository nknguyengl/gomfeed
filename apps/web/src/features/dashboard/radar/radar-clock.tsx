'use client';

import { useFormatter } from 'next-intl';

import { useNow } from '@/data/data-source-context';

/** Today in Vietnam time, as "Thứ Sáu, 5 tháng 12 · 14:32", ticking with the app's clock. */
export function RadarClock() {
  const format = useFormatter();
  const now = useNow();
  return (
    <time dateTime={new Date(now).toISOString()} className="tabular-nums">
      {format.dateTime(now, { weekday: 'long', day: 'numeric', month: 'long' })} · {format.dateTime(now, { hour: '2-digit', minute: '2-digit' })}
    </time>
  );
}
