'use client';

import type { Source } from '@gomfeed/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EllipsisIcon, HistoryIcon, PencilIcon, PlayIcon, Trash2Icon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useHubFetcher } from '@/data/data-source-context';
import { deleteSource, runSource, updateSource } from '@/data/hub/sources';
import { sourcesKey } from '@/data/queries';
import { type ErrorDetails, errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { sourcesSearchParams } from '@/lib/search-params';
import { useSourceName } from '@/lib/source-display';

import { runRefusal } from './source-form';

/** Why the last action on a row did not go through, shown under that row's last run. */
export interface ActionError {
  sourceId: string;
  message: string;
  /** The failure's code and raw message, folded under "Details". */
  details?: ErrorDetails | undefined;
}

/**
 * Turning a source on or off and running it now. A refusal stays on its row; the list is read
 * again either way, since the hub may have changed it meanwhile.
 */
export function useSourceMutations(ws: string) {
  const t = useTranslations('sources');
  const sourceName = useSourceName();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: sourcesKey(ws) }, { cancelRefetch: false });

  const toggle = useMutation({
    mutationFn: ({ source, enabled }: { source: Source; enabled: boolean }) => updateSource(fetcher, ws, source.id, { enabled }),
    onMutate: () => setActionError(null),
    onSuccess: (_data, { source, enabled }) => toast(t(enabled ? 'toggledOn' : 'toggledOff', { name: sourceName(source) })),
    onError: (error, { source }) => setActionError({ sourceId: source.id, message: describe(error), details: errorDetailsOf(error) }),
    onSettled: refresh,
  });
  const run = useMutation({
    mutationFn: (source: Source) => runSource(fetcher, ws, source.id),
    onMutate: () => setActionError(null),
    onSuccess: (_data, source) => toast(t('runStarted', { name: sourceName(source) })),
    onError: (error, source) => {
      const refusal = runRefusal(error);
      const message = refusal ? t(`runRefused.${refusal}`) : describe(error);
      setActionError({ sourceId: source.id, message, details: errorDetailsOf(error) });
    },
    onSettled: refresh,
  });
  return { toggle, run, actionError };
}

export interface SourceRowActionsProps {
  source: Source;
  canManage: boolean;
  /** This source's run request is in flight. */
  running: boolean;
  /** Another source's run request is in flight. */
  runBlocked: boolean;
  onRun: (source: Source) => void;
  onShowRuns: (source: Source) => void;
  onDelete: (source: Source) => void;
}

/** Run now for a manager, then a menu: the runs for everyone, edit and delete for a manager. */
export function SourceRowActions({ source, canManage, running, runBlocked, onRun, onShowRuns, onDelete }: SourceRowActionsProps) {
  const t = useTranslations('sources.actions');
  const [, setParams] = useQueryStates(sourcesSearchParams);
  const name = useSourceName()(source);
  return (
    <div className="flex items-center justify-end gap-1">
      {canManage ? (
        <Button type="button" variant="outline" size="sm" disabled={runBlocked} loading={running} onClick={() => onRun(source)} aria-label={t('runNamed', { name })}>
          <PlayIcon data-icon="inline-start" aria-hidden />
          {t('run')}
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('more', { name })} />}>
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => onShowRuns(source)}>
              <HistoryIcon aria-hidden />
              {t('runs')}
            </DropdownMenuItem>
            {canManage ? (
              <DropdownMenuItem onClick={() => void setParams({ edit: source.id, new: false })}>
                <PencilIcon aria-hidden />
                {t('edit')}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
          {canManage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" onClick={() => onDelete(source)}>
                  <Trash2Icon aria-hidden />
                  {t('delete')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Deleting stops the reads; the items it collected stay. */
export function DeleteSourceDialog({ ws, source, onClose }: { ws: string; source: Source; onClose: () => void }) {
  const t = useTranslations('sources.delete');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const name = useSourceName()(source);
  const remove = useMutation({
    mutationFn: () => deleteSource(fetcher, ws, source.id),
    onSuccess: () => {
      toast(t('done', { name }));
      onClose();
      void qc.invalidateQueries({ queryKey: sourcesKey(ws) }, { cancelRefetch: false });
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('title')}
      description={t('description', { name })}
      confirmLabel={t('confirm')}
      danger
      pending={remove.isPending}
      error={remove.error ? describe(remove.error) : null} errorDetails={errorDetailsOf(remove.error)}
      onConfirm={() => remove.mutate()}
    />
  );
}
