'use client';

import { useFormatter } from 'next-intl';

import { formatDateTime, formatRelative } from '@/lib/format';

/** "5 phút trước" with the exact time on hover, or a dash when there is no time. */
export function RelativeTime({ at, now }: { at: string | null; now: number }) {
  const format = useFormatter();
  if (!at) return <span className="text-muted-foreground">—</span>;
  return (
    <time dateTime={at} title={formatDateTime(format, at)} className="tabular-nums text-muted-foreground text-xs whitespace-nowrap">
      {formatRelative(format, at, now)}
    </time>
  );
}
