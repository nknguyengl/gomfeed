'use client';

import { PauseIcon, PlayIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useReducedMotion } from '@gomfeed/web-kit/use-reduced-motion';

import { ErrorState } from '@/components/app/error-state';
import { StreamChip } from '@/components/app/live-chip';
import { Button } from '@/components/ui/button';
import { useNow } from '@/data/data-source-context';
import { cn } from '@/lib/utils';
import { errorDetailsOf } from '@/lib/describe-error';

import { signalFontVariable } from './signal-font';
import { SignalFlow } from './signal-flow';
import { AgentsPanel, AlertsPanel, FailingPanel, LlmPanel, StatsRow } from './signal-panels';
import './signal-room.css';
import type { SignalRoom } from './signal-state';
import { useSignalRoom } from './use-signal-room';

const isEmpty = (room: SignalRoom) => room.recent.length === 0 && room.steps.reads === 0 && room.outs.leads === 0;

/**
 * The system's signal room: what the hub read, classified and turned into leads in the last
 * 24 hours, moving as each signal arrives. On its route the back office's frame turns dark with it
 * (see admin-frame.tsx), so the room has no card of its own.
 */
export function SignalRoomScreen() {
  const t = useTranslations('admin.signals');
  const format = useFormatter();
  const now = useNow();
  const still = useReducedMotion();
  const { room, status, paused, togglePause, error, retry, subscribe } = useSignalRoom();

  let body;
  if (room) {
    body = (
      <>
        {isEmpty(room) ? <p className="sr-note">{t('empty')}</p> : null}
        <div className="sr-grid">
          <div className="sr-col">
            <AlertsPanel room={room} />
            <FailingPanel room={room} />
          </div>
          <SignalFlow room={room} still={still} paused={paused} subscribe={subscribe} />
          <div className="sr-col">
            <AgentsPanel room={room} />
            <LlmPanel room={room} still={still} />
          </div>
        </div>
        <StatsRow room={room} still={still} />
      </>
    );
  } else if (error) {
    body = <ErrorState message={t('loadFailed')} details={errorDetailsOf(error)} onRetry={retry} />;
  } else {
    body = <RoomSkeleton />;
  }

  return (
    <div className={cn('dark signal-room', signalFontVariable, paused && 'sr-paused')} data-testid="signal-room">
      <header className="sr-top">
        <h1>{t('title')}</h1>
        <span className="sr-pill" aria-live="polite" data-testid="signal-alert-count">
          <span className="sr-dot" data-tone={room?.alerts.length ? room.alerts[0]!.severity : 'ok'} data-ping={room?.alerts.length ? '' : undefined} aria-hidden />
          {t('openAlerts', { count: room?.alerts.length ?? 0 })}
        </span>
        <StreamChip status={status} />
        <div className="sr-tools">
          <time dateTime={new Date(now).toISOString()}>{format.dateTime(new Date(now), 'dateTime')}</time>
          <Button variant="outline" aria-pressed={paused} onClick={togglePause} disabled={!room}>
            {paused ? <PlayIcon data-icon="inline-start" aria-hidden /> : <PauseIcon data-icon="inline-start" aria-hidden />}
            {paused ? t('resume') : t('pause')}
          </Button>
        </div>
      </header>
      {paused ? <p className="sr-note">{t('paused')}</p> : null}
      {body}
    </div>
  );
}

/** The room's boxes, dim, while the first snapshot loads. */
function RoomSkeleton() {
  return (
    <div className="sr-grid" aria-busy>
      {['side', 'core', 'side'].map((kind, i) => (
        <div key={i} className={cn('sr-panel', kind === 'core' && 'sr-core')}>
          <div className={cn('sr-skeleton', kind === 'core' ? 'h-96' : 'h-64')} />
        </div>
      ))}
    </div>
  );
}
