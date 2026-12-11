'use client';

import { RunWarning, type Source, type SourceRun } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';

import { ErrorDetailsToggle } from '@/components/app/error-details';
import { ErrorState } from '@/components/app/error-state';
import { StatusBadge } from '@/components/app/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useHubFetcher } from '@/data/data-source-context';
import { sourceRunsQuery } from '@/data/queries';
import { useErrorText } from '@/lib/error-text';
import { formatDateTime } from '@/lib/format';
import { useSourceName } from '@/lib/source-display';
import { RUN_OUTCOME_TONE } from '@/lib/status-tone';
import { errorDetailsOf } from '@/lib/describe-error';

/** A failed run as a pill with a short label; the sentence and the raw code are in its tooltip. */
export function RunErrorBadge({ code }: { code: string }) {
  const t = useTranslations('errors');
  const { short, text } = useErrorText()(code);
  return (
    <span title={`${text} ${t('code', { code })}`}>
      <StatusBadge tone={RUN_OUTCOME_TONE.error}>{short}</StatusBadge>
    </span>
  );
}

/** A failed run in words: the short label on the pill, what to do beside it, the raw code only in the tooltip. */
export function RunError({ code }: { code: string }) {
  const { text } = useErrorText()(code);
  return (
    <div className="flex flex-col items-start gap-1">
      <RunErrorBadge code={code} />
      <span className="text-xs">{text}</span>
    </div>
  );
}

/**
 * A warning a run left, in words. Runs from before warnings had codes kept a sentence, and a newer
 * hub may send a code this page does not know: both get the general sentence, the stored text
 * only under "Details".
 */
function RunWarningLine({ warning }: { warning: SourceRun['warnings'][number] }) {
  const t = useTranslations('sources.runs.warnings');
  const known = RunWarning.safeParse(warning);
  if (known.success) {
    return <span className="text-warn text-xs">{t(known.data.code, { count: known.data.n ?? 0 })}</span>;
  }
  return (
    <div className="text-warn flex flex-col items-start gap-1 text-xs">
      <span>{t('unknown')}</span>
      <ErrorDetailsToggle details={{ detail: typeof warning === 'string' ? warning : JSON.stringify(warning) }} />
    </div>
  );
}

/** One run: when, then its counts or its error, then the warnings it left. */
export function RunOutcome({ run }: { run: SourceRun }) {
  const t = useTranslations('sources.runs');
  const format = useFormatter();
  const at = run.finishedAt ?? run.startedAt;
  return (
    <div className="flex flex-col items-start gap-1">
      <time dateTime={at} className="text-muted-foreground text-xs tabular-nums">
        {formatDateTime(format, at)}
      </time>
      {run.finishedAt === null ? (
        <StatusBadge tone={RUN_OUTCOME_TONE.running}>{t('running')}</StatusBadge>
      ) : run.errorCode ? (
        <RunError code={run.errorCode} />
      ) : (
        <StatusBadge tone={RUN_OUTCOME_TONE.ok}>{t('counts', { fetched: run.fetched, fresh: run.new, updated: run.updated })}</StatusBadge>
      )}
      {run.warnings.map((warning, index) => (
        // By position: two warnings may be alike, and a run's warnings never reorder.
        <RunWarningLine key={index} warning={warning} />
      ))}
    </div>
  );
}

function RunsList({ ws, sourceId }: { ws: string; sourceId: string }) {
  const t = useTranslations();
  const query = useQuery(sourceRunsQuery(useHubFetcher(), ws, sourceId));
  if (query.isError) return <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  if (!query.data) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <span role="status" className="sr-only">
          {t('sources.runs.loading')}
        </span>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }
  if (query.data.items.length === 0) return <p className="text-muted-foreground">{t('sources.runs.none')}</p>;
  return (
    <ol aria-label={t('sources.runs.label')} className="flex list-decimal flex-col gap-2.5 ps-5 sm:max-h-[60vh] sm:overflow-y-auto">
      {query.data.items.map((run) => (
        <li key={run.id}>
          <RunOutcome run={run} />
        </li>
      ))}
    </ol>
  );
}

/** The latest runs of one source, read when the dialog opens and kept fresh by `source.run` events. */
export function SourceRunsDialog({ ws, source, onClose }: { ws: string; source: Source; onClose: () => void }) {
  const t = useTranslations();
  const name = useSourceName()(source);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('sources.runs.title')}</DialogTitle>
          <DialogDescription>{name}</DialogDescription>
        </DialogHeader>
        <RunsList ws={ws} sourceId={source.id} />
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t('common.close')}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
