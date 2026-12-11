'use client';

import type { Source } from '@gomfeed/contracts';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useCallback } from 'react';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { FormAlert } from '@/components/app/form-alert';
import { StatusBadge } from '@/components/app/status-badge';
import { runOutcome } from '@/data/dashboard-view';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useChannelLabel, useSourceTitle } from '@/lib/source-display';
import { RUN_OUTCOME_TONE, SWITCH_TONE } from '@/lib/status-tone';

import type { ActionError } from './source-actions';
import { RunErrorBadge } from './source-runs';

/** A source's network logo and how it reads, in words: "Reddit · subreddit". */
export function SourceChannel({ source }: { source: Pick<Source, 'channel' | 'action'> }) {
  const label = useChannelLabel()(source);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <BrandLogo name={source.channel} />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** Failures or empty reads in a row, and why the last action on the row was refused. */
function RunNotes({ source, error }: { source: Source; error: ActionError | null }) {
  const t = useTranslations('sources.run');
  return (
    <>
      {source.failCount > 0 ? <span className="text-warn text-xs">{t('failedInARow', { count: source.failCount })}</span> : null}
      {source.emptyCount > 1 ? <span className="text-warn text-xs">{t('emptyInARow', { count: source.emptyCount })}</span> : null}
      {error ? (
        <div className="mt-1 max-w-72 text-xs">
          <FormAlert details={error.details}>{error.message}</FormAlert>
        </div>
      ) : null}
    </>
  );
}

/** The last run as a word on a pill, when it was, and the warnings it left. */
export function LastRun({ source, now, error }: { source: Source; now: number; error: ActionError | null }) {
  const t = useTranslations('sources.run');
  const format = useFormatter();
  const run = source.lastRun;
  if (!run) {
    return (
      <div className="flex flex-col items-start gap-1">
        <StatusBadge tone={RUN_OUTCOME_TONE.never}>{t('never')}</StatusBadge>
        <RunNotes source={source} error={error} />
      </div>
    );
  }

  const outcome = runOutcome(run);
  const at = run.finishedAt ?? run.startedAt;
  return (
    <div className="flex flex-col items-start gap-1">
      {outcome.kind === 'error' ? (
        <RunErrorBadge code={outcome.code} />
      ) : outcome.kind === 'running' ? (
        <StatusBadge tone={RUN_OUTCOME_TONE.running}>{t('running')}</StatusBadge>
      ) : (
        // A source that is off keeps its last result, greyed like the rest of the row.
        <StatusBadge tone={source.enabled ? RUN_OUTCOME_TONE.ok : SWITCH_TONE.off}>{t('ok', { count: outcome.fresh })}</StatusBadge>
      )}
      <time dateTime={at} title={formatDateTime(format, at)} className="text-muted-foreground text-xs tabular-nums">
        {formatRelative(format, at, now)}
      </time>
      <RunNotes source={source} error={error} />
    </div>
  );
}

/** When the source runs next: nothing while it is off or running, "now" once the time has come. */
export function NextRun({ source, now }: { source: Source; now: number }) {
  const t = useTranslations('sources');
  const format = useFormatter();
  const running = source.lastRun !== null && source.lastRun.finishedAt === null;
  if (!source.enabled || running || !source.nextRunAt) return <span className="text-muted-foreground">—</span>;
  const due = Date.parse(source.nextRunAt) <= now;
  return (
    <time dateTime={source.nextRunAt} title={formatDateTime(format, source.nextRunAt)} className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
      {due ? t('nextNow') : formatRelative(format, source.nextRunAt, now)}
    </time>
  );
}

export interface SourceCardProps {
  ws: string;
  source: Source;
  now: number;
  /** Why the last action on this source was refused, in the reader's words. */
  error: ActionError | null;
  /** The on/off switch for a manager; a reader sees the state as a word instead. */
  toggle: ReactNode | null;
  /** Run now and the menu. */
  actions: ReactNode;
}

/**
 * A source on a narrow screen, top to bottom: its name, which opens its posts, and how it reads;
 * the last run as a word; then the switch and the actions.
 */
export function SourceCard({ ws, source, now, error, toggle, actions }: SourceCardProps) {
  const t = useTranslations('sources');
  const title = useSourceTitle()(source);
  return (
    <article aria-label={title} className="flex flex-col gap-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Link href={`/w/${ws}/items?source=${source.id}`} className="text-link max-w-full truncate text-sm font-medium">
          {title}
        </Link>
        <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
          <SourceChannel source={source} />
          <span aria-hidden>·</span>
          <span className="tabular-nums">{t('card.items', { count: source.itemCount })}</span>
        </span>
      </div>
      <LastRun source={source} now={now} error={error} />
      <div className="flex items-center justify-between gap-3">
        {toggle ?? <StatusBadge tone={source.enabled ? SWITCH_TONE.on : SWITCH_TONE.off}>{source.enabled ? t('on') : t('off')}</StatusBadge>}
        {actions}
      </div>
    </article>
  );
}
