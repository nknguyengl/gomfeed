'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { StatusBadge, type StatusTone } from '@/components/app/status-badge';
import { useHubFetcher } from '@/data/data-source-context';
import { agentsQuery, sourcesQuery, systemSummaryQuery } from '@/data/queries';
import { type Listening, listening } from '@/data/radar-view';
import { useHubEventsState } from '@/providers/hub-events-provider';

/** Whether the radar hears anything, from this tab's stream, the agents, the sources and what the system reads; null until all are read. */
export function useListening(ws: string): Listening | null {
  const fetcher = useHubFetcher();
  const { status } = useHubEventsState();
  const sources = useQuery(sourcesQuery(fetcher, ws));
  const agents = useQuery(agentsQuery(fetcher, ws));
  const system = useQuery(systemSummaryQuery(fetcher, ws));
  // The summary only adds to what is heard: a failed read of it counts no system source.
  if (!sources.data || !agents.data || (!system.data && !system.isError)) return null;
  return listening(status, agents.data.items, sources.data.items, system.data?.kinds ?? []);
}

const TONE: Record<Listening['state'], StatusTone> = { live: 'ok', idle: 'off', offline: 'off' };

/** The word for what the radar hears, as the chip and the face say it. */
export function listeningWord(state: Listening): 'live' | 'noAgent' | 'noSource' | 'offline' {
  if (state.state === 'offline') return 'offline';
  return state.reason ?? 'live';
}

/** "Đang nghe", "Agent ngoại tuyến" or "Mất kết nối" beside the dashboard's title, with the sources it listens to on hover. */
export function ListeningChip({ ws }: { ws: string }) {
  const t = useTranslations('dashboard.radar.listening');
  const state = useListening(ws);
  if (!state) return null;
  return (
    <span role="status" data-state={state.state} title={t('detail', { sources: state.sources, channels: state.channels })} className="inline-flex shrink-0">
      <StatusBadge tone={TONE[state.state]}>{t(listeningWord(state))}</StatusBadge>
    </span>
  );
}
