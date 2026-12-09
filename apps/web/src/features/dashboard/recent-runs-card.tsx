'use client';

import type { Source } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/app/status-badge';
import { RunErrorBadge } from '@/features/sources/source-runs';
import { type RunOutcome, recentRuns } from '@/data/dashboard-view';
import { formatDateTime, formatRelative } from '@/lib/format';
import { RUN_OUTCOME_TONE } from '@/lib/status-tone';
import { useSourceName } from '@/lib/source-display';

import { CardLink } from './card-link';
import { DashboardCard, DashboardEmpty, DashboardList } from './dashboard-card';

function OutcomeBadge({ outcome }: { outcome: RunOutcome }) {
  const t = useTranslations('dashboard.runs');
  if (outcome.kind === 'error') return <RunErrorBadge code={outcome.code} />;
  if (outcome.kind === 'running') return <StatusBadge tone={RUN_OUTCOME_TONE.running}>{t('running')}</StatusBadge>;
  return <StatusBadge tone={RUN_OUTCOME_TONE.ok}>{t('ok')}</StatusBadge>;
}

/** The last run of each source, latest first: what it found, how it ended and when. */
export function RecentRunsCard({ ws, sources, now }: { ws: string; sources: readonly Source[]; now: number }) {
  const t = useTranslations('dashboard.runs');
  const format = useFormatter();
  const runs = recentRuns(sources);
  const sourceName = useSourceName();

  return (
    <DashboardCard title={t('title')} description={t('description')} action={<CardLink href={`/w/${ws}/sources`}>{t('open')}</CardLink>}>
      {runs.length ? (
        <DashboardList label={t('title')}>
          {runs.map(({ source, run, outcome }) => {
            // A run still going is dated by its start; a finished one by its end.
            const at = run.finishedAt ?? run.startedAt;
            return (
              <li key={run.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{sourceName(source)}</span>
                  <span className="text-muted-foreground text-xs">{outcome.kind === 'ok' ? t('fresh', { count: outcome.fresh }) : '—'}</span>
                </div>
                <OutcomeBadge outcome={outcome} />
                <time dateTime={at} title={formatDateTime(format, at)} className="tabular-nums text-muted-foreground w-24 shrink-0 text-right text-xs">
                  {formatRelative(format, at, now)}
                </time>
              </li>
            );
          })}
        </DashboardList>
      ) : (
        <DashboardEmpty>{t('empty')}</DashboardEmpty>
      )}
    </DashboardCard>
  );
}
