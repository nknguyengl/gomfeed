'use client';

import type { SystemSourceSummary } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';

import { Panel, PanelHead, PanelTitle } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { systemSummaryQuery } from '@/data/queries';
import { industryName } from '@/features/settings/industry-picker';
import { formatCount } from '@/lib/format';

import { SourceChannel } from './source-card';

/** Sources the system reads for the summary's industry, every kind together. */
export const systemSourceCount = (summary: SystemSourceSummary | undefined): number => summary?.kinds.reduce((sum, kind) => sum + kind.count, 0) ?? 0;

/**
 * What the system reads for the workspace's industry, a row per kind of source, and when its last
 * posts came. No source is named and none can be switched: the system runs them. Nothing while the
 * industry has none.
 */
export function SystemSummaryCard({ ws, className }: { ws: string; className?: string }) {
  const summary = useQuery(systemSummaryQuery(useHubFetcher(), ws)).data;
  if (!summary?.industry || summary.kinds.length === 0) return null;
  return <SystemSummaryView summary={summary} className={className} />;
}

export function SystemSummaryView({ summary, className }: { summary: SystemSourceSummary; className?: string }) {
  const t = useTranslations('sources.system');
  const format = useFormatter();
  const locale = useLocale();
  const now = useNow();
  const industry = summary.industry ? industryName(summary.industry, locale) : '';
  return (
    <Panel className={className} role="region" aria-labelledby="system-summary-title">
      <PanelHead>
        <PanelTitle id="system-summary-title" className="text-body">
          {t('title', { count: systemSourceCount(summary), countText: formatCount(format, systemSourceCount(summary)), industry })}
        </PanelTitle>
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          {t('lastDelivered')} <RelativeTime at={summary.lastDeliveredAt} now={now} />
        </span>
      </PanelHead>
      <ul aria-label={t('kinds')} className="grid gap-x-6 px-4 py-1 sm:grid-cols-2">
        {summary.kinds.map((kind) => (
          <li key={`${kind.channel}.${kind.action}`} className="border-subtle flex items-center justify-between gap-3 border-b py-2.5 text-sm">
            <SourceChannel source={kind} />
            <span className="text-muted-foreground tabular-nums">{t('kindCount', { count: kind.count })}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground px-4 py-3 text-sm">{t('note')}</p>
    </Panel>
  );
}
