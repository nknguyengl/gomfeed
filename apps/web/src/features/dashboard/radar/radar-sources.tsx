'use client';

import type { Source, SystemSourceSummary } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { LinkButton } from '@/components/app/link-button';
import { listeningSources, type RadarLead } from '@/data/radar-view';
import { SourceChannel } from '@/features/sources/source-card';
import { formatCount, formatDateTime, formatRelative } from '@/lib/format';
import { useSourceName } from '@/lib/source-display';

export interface RadarSourcesProps {
  ws: string;
  sources: readonly Source[];
  /** The day's leads, to count what each source brought. */
  leads: readonly RadarLead[];
  now: number;
  /** The member may add sources. */
  canAdd: boolean;
  /** What the system reads for the workspace's industry, by kind, after the workspace's own sources. */
  system?: SystemSourceSummary['kinds'];
}

/**
 * The sources the radar listens to: when each was last read, how many posts it holds and the leads
 * it brought today. The system's follow, one row per kind with its count, none named.
 */
export function RadarSources({ ws, sources, leads, now, canAdd, system = [] }: RadarSourcesProps) {
  const t = useTranslations('dashboard.radar.sources');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const sourceName = useSourceName();
  const { rows, rest } = listeningSources(sources, leads);

  return (
    <section aria-labelledby="radar-sources-title" className="bg-card flex min-w-0 flex-col gap-1 rounded-xl px-3.5 py-3 shadow-card">
      <header className="flex min-h-8 items-center gap-2">
        <h2 id="radar-sources-title" className="text-sm font-semibold">
          {t('title')}
        </h2>
        {canAdd ? (
          <LinkButton variant="ghost" href={`/w/${ws}/sources?new=true`} className="ms-auto">
            {tCommon('addSource')}
          </LinkButton>
        ) : null}
      </header>
      {rows.length || system.length ? (
        <ul aria-labelledby="radar-sources-title" className="flex flex-col">
          {rows.map(({ source, leads: caught }) => {
            const run = source.lastRun;
            const at = run ? (run.finishedAt ?? run.startedAt) : null;
            return (
              <li key={source.id} className="flex min-w-0 items-center gap-2 px-1.5 py-1.5">
                <BrandLogo name={source.channel} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{sourceName(source)}</span>
                  <span className="text-muted-foreground truncate text-xs">
                    {run && at ? (
                      <time dateTime={at} title={formatDateTime(format, at)}>
                        {run.finishedAt ? t('read', { when: formatRelative(format, at, Math.max(now, Date.parse(at))) }) : t('reading')}
                      </time>
                    ) : (
                      t('never')
                    )}
                    {' · '}
                    {t('items', { count: source.itemCount, shown: formatCount(format, source.itemCount) })}
                  </span>
                </div>
                {caught ? <span className="text-brand shrink-0 text-xs font-semibold tabular-nums">{t('leads', { count: caught })}</span> : null}
              </li>
            );
          })}
          {system.map((kind) => (
            <li key={`system.${kind.channel}.${kind.action}`} className="flex min-w-0 items-center justify-between gap-2 px-1.5 py-1.5 text-sm">
              <SourceChannel source={kind} />
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{t('system', { count: kind.count })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground py-2 text-sm">{t('empty')}</p>
      )}
      {rest ? (
        <LinkButton variant="ghost" href={`/w/${ws}/sources`} className="self-start">
          {t('more', { count: rest })}
        </LinkButton>
      ) : null}
    </section>
  );
}
