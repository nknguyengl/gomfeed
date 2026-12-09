'use client';

import { CHANNELS, type SocialAccount, type Source, type SourcePage } from '@gomfeed/contracts';
import type { ColumnDef } from '@tanstack/react-table';
import { SearchXIcon } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useCallback, useMemo, useState } from 'react';

import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { StatusBadge } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Switch } from '@/components/ui/switch';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatCount, formatEvery } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { SOURCES_TABLE } from '@/lib/search-params';
import { useChannelName, sourceTarget, useSourceName, useSourceTitle } from '@/lib/source-display';
import { SWITCH_TONE } from '@/lib/status-tone';
import { cn } from '@/lib/utils';

import { DeleteSourceDialog, SourceRowActions, useSourceMutations } from './source-actions';
import { LastRun, NextRun, SourceCard, SourceChannel } from './source-card';
import { SourceRunsDialog } from './source-runs';

export interface SourcesTableProps {
  ws: string;
  /** The page on screen; unknown while the first one loads. */
  page: SourcePage | undefined;
  now: number;
  /** The workspace's accounts, to name the one a source reads with; unknown until read. */
  accounts: readonly SocialAccount[] | undefined;
  /** The screen's own filters, set in the table's toolbar beside the column filters. */
  filters: ReactNode;
  /** The search box, where the column filters' row ends. */
  search: ReactNode;
  /** Whether the screen's own filters or search are set. */
  filtered: boolean;
  /** Clears the screen's own filters; the column filters are cleared here. */
  onClearFilters: () => void;
}

type OpenDialog = { kind: 'runs' | 'delete'; source: Source } | null;

const NO_SOURCES: Source[] = [];
const NUMERIC_CLASS = 'block text-end font-mono text-xs tabular-nums';
/** A span of time in words ("15 phút"), so it takes the body face with even digits. */
const DURATION_CLASS = 'block text-end text-xs tabular-nums';

/**
 * The sources a page at a time, with on/off, Run now, the runs, edit and delete; a reader without
 * `source:manage` only sees, and a source the system assigned has no edit or delete.
 */
export function SourcesTable({ ws, page, now, accounts, filters, search, filtered, onClearFilters }: SourcesTableProps) {
  const t = useTranslations('sources');
  const tc = useTranslations('common');
  const format = useFormatter();
  const channelName = useChannelName();
  const canManage = useCan('source:manage');
  const { toggle, run, actionError } = useSourceMutations(ws);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const handleOf = useMemo(() => (accounts ? new Map(accounts.map((a) => [a.id, a.handle])) : null), [accounts]);
  const errorOf = useCallback((source: Source) => (actionError?.sourceId === source.id ? actionError.message : null), [actionError]);
  const toggling = toggle.isPending;
  // One run at a time: the pressed row shows it running, the others wait.
  const runningId = run.isPending ? run.variables.id : null;
  const toggleSource = toggle.mutate;
  const runSource = run.mutate;
  const titleOf = useSourceTitle();
  const sourceName = useSourceName();

  // The switch says whether a source is on; a reader who cannot turn it sees the state as a word.
  const toggleOf = useCallback(
    (source: Source, className?: string) =>
      canManage ? (
        <Switch
          className={className}
          checked={source.enabled}
          disabled={toggling}
          onCheckedChange={(enabled) => toggleSource({ source, enabled })}
          aria-label={t('toggle', { name: sourceName(source) })}
        />
      ) : null,
    [canManage, toggling, toggleSource, t, sourceName],
  );
  const actionsOf = useCallback(
    (source: Source) => (
      <SourceRowActions
        source={source}
        canManage={canManage}
        running={runningId === source.id}
        runBlocked={runningId !== null && runningId !== source.id}
        onRun={runSource}
        onShowRuns={(s) => setDialog({ kind: 'runs', source: s })}
        onDelete={(s) => setDialog({ kind: 'delete', source: s })}
      />
    ),
    [canManage, runningId, runSource],
  );

  const columns = useMemo<ColumnDef<DataTableFeatures, Source>[]>(() => {
    const header: ColumnDef<DataTableFeatures, Source>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      {
        id: 'channel',
        accessorKey: 'channel',
        header,
        meta: { label: t('table.channel'), options: CHANNELS.map((value) => ({ value, label: channelName(value) })) },
        size: 170,
        cell: ({ row: { original: source } }) => (
          <span className="flex text-sm">
            <SourceChannel source={source} />
          </span>
        ),
      },
      {
        id: 'name',
        accessorFn: (source) => sourceName(source),
        header,
        meta: { label: t('table.source') },
        size: 240,
        cell: ({ row: { original: source } }) => {
          const target = sourceTarget(source);
          return (
            <div className="flex min-w-0 flex-col items-start gap-0.5">
              <span className="max-w-full truncate text-sm">{titleOf(source)}</span>
              {source.label && target ? <span className="text-muted-foreground max-w-full truncate font-mono text-xs">{target}</span> : null}
            </div>
          );
        },
      },
      {
        id: 'backend',
        header: t('table.reads'),
        size: 180,
        cell: ({ row: { original: source } }) => (
          <div className="flex flex-col items-start gap-0.5">
            <span className="text-xs">{t(`reads.${source.backend}`)}</span>
            {source.socialAccountId && handleOf ? (
              <span className="text-muted-foreground text-xs">{handleOf.get(source.socialAccountId) ?? t('deletedAccount')}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'everyMinutes',
        accessorKey: 'everyMinutes',
        header,
        meta: { label: t('table.every') },
        size: 110,
        cell: ({ row }) => <span className={DURATION_CLASS}>{formatEvery(format, row.original.everyMinutes)}</span>,
      },
      {
        id: 'enabled',
        header: t('table.enabled'),
        size: 130,
        cell: ({ row: { original: source } }) =>
          toggleOf(source) ?? <StatusBadge tone={source.enabled ? SWITCH_TONE.on : SWITCH_TONE.off}>{source.enabled ? t('on') : t('off')}</StatusBadge>,
      },
      { id: 'lastRun', header: t('table.lastRun'), size: 190, cell: ({ row }) => <LastRun source={row.original} now={now} error={errorOf(row.original)} /> },
      {
        id: 'itemCount',
        accessorKey: 'itemCount',
        header,
        meta: { label: t('table.items') },
        size: 110,
        cell: ({ row: { original: source } }) => (
          <Link
            href={`/w/${ws}/items?source=${source.id}`}
            aria-label={t('itemsOf', { name: sourceName(source) })}
            className={cn(NUMERIC_CLASS, 'underline-offset-4 hover:underline')}
          >
            {formatCount(format, source.itemCount)}
          </Link>
        ),
      },
      {
        id: 'nextRunAt',
        accessorKey: 'nextRunAt',
        header,
        meta: { label: t('table.nextRun') },
        size: 140,
        cell: ({ row }) => <NextRun source={row.original} now={now} />,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('table.actions')}</span>,
        enableHiding: false,
        size: 150,
        cell: ({ row: { original: source } }) => actionsOf(source),
      },
    ];
  }, [t, format, ws, now, handleOf, errorOf, titleOf, sourceName, toggleOf, actionsOf, channelName]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_SOURCES,
    columns,
    config: SOURCES_TABLE.config,
    getRowId: (source) => source.id,
  });

  const noneMatch = (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchXIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{t('noMatch.title')}</EmptyTitle>
        <EmptyDescription>{t('noMatch.description')}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          variant="outline"
          onClick={() => {
            table.resetColumnFilters(true);
            onClearFilters();
          }}
        >
          {tc('clearFilters')}
        </Button>
      </EmptyContent>
    </Empty>
  );

  const close = () => setDialog(null);
  return (
    <>
      <AppDataTable
        table={table}
        label={t('table.label')}
        toolbar={
          <TableToolbar table={table} search={search} filtered={filtered} onResetFilters={onClearFilters}>
            {filters}
          </TableToolbar>
        }
        loading={!page}
        empty={noneMatch}
        renderMobileCard={(source) => (
          <SourceCard
            ws={ws}
            source={source}
            now={now}
            error={errorOf(source)}
            toggle={toggleOf(source, 'after:-inset-y-3')}
            actions={actionsOf(source)}
          />
        )}
      />
      {dialog?.kind === 'runs' ? <SourceRunsDialog ws={ws} source={dialog.source} onClose={close} /> : null}
      {dialog?.kind === 'delete' ? <DeleteSourceDialog ws={ws} source={dialog.source} onClose={close} /> : null}
    </>
  );
}
