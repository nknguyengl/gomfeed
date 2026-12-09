'use client';

import { useTranslations } from 'next-intl';

import type { StreamStatus } from '@/lib/use-hub-events';
import { useHubEventsState } from '@/providers/hub-events-provider';

import { STREAM_TONE } from '@/lib/status-tone';

import { StatusBadge } from './status-badge';

/** A stream state as a chip: live, connecting for the first time, or reconnecting. */
export function StreamChip({ status }: { status: StreamStatus }) {
  const t = useTranslations('shell.stream');
  return (
    <span role="status" data-status={status} title={t('hint')} className="inline-flex shrink-0">
      <StatusBadge tone={STREAM_TONE[status]}>{t(status)}</StatusBadge>
    </span>
  );
}

/** The state of this tab's event stream of the workspace. */
export function LiveChip() {
  return <StreamChip status={useHubEventsState().status} />;
}
