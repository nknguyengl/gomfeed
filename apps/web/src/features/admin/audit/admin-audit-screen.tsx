'use client';

import type { SystemAuditEntry } from '@gomfeed/contracts';
import { AUDIT_SCOPES, SYSTEM_AUDIT_RANGE_DAYS } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { XIcon } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { ActiveFilterChip, useFilterDisplayMode, useReportActiveFilters } from '@/components/data-table/mobile-filters';
import { Button } from '@/components/ui/button';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { systemAuditQuery } from '@/data/queries';
import { KNOWN_AUDIT_ACTIONS } from '@/features/audit/audit-actions';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatDateTime } from '@/lib/format';
import { AUDIT_ACTOR_TYPES, SYSTEM_AUDIT_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { AdminTablePanel } from '../admin-table-panel';
import { AUDIT_DEFAULT_DAYS, auditWindowTooLong, withAuditWindow } from './audit-window';

/** Verbs the back office and the catalog write, beside the workspaces' own: the action filter's choices. */
const SYSTEM_AUDIT_ACTIONS = [
  'user.listed',
  'workspace.viewed',
  'system.write',
  'industry.created',
  'industry.approved',
  'industry.auto_approved',
  'industry.rejected',
  'industry.retired',
  'industry.updated',
  'industry.moved',
  'industry.reused',
  'industry_source.added',
  'industry_source.updated',
  'industry_source.removed',
  'workspace.purged',
  'source.system_assigned',
  'source.suggested_added',
] as const;

const ACTION_OPTIONS = [...new Set<string>([...KNOWN_AUDIT_ACTIONS, ...SYSTEM_AUDIT_ACTIONS])].sort().map((value) => ({ value, label: value }));

const NO_ROWS: SystemAuditEntry[] = [];

/**
 * The audit trail across workspaces, newest first. Without a workspace the hub reads a bounded
 * window: the last week unless days are picked, at most `SYSTEM_AUDIT_RANGE_DAYS` days.
 */
export function AdminAuditScreen() {
  const t = useTranslations('admin.audit');
  const tActor = useTranslations('audit.actor');
  const format = useFormatter();
  const now = useNow();
  const { query: urlQuery, extras } = useHubTableQuery(SYSTEM_AUDIT_TABLE);
  const hubQuery = useMemo(() => withAuditWindow(urlQuery, now), [urlQuery, now]);
  const tooLong = auditWindowTooLong(hubQuery, now);
  const query = useQuery({ ...systemAuditQuery(useHubFetcher(), hubQuery), enabled: !tooLong });
  const page = query.data;
  const workspace = extras.values.workspace;
  const filtered = Object.keys(urlQuery).some((key) => !['page', 'perPage', 'sort'].includes(key));

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemAuditEntry>[]>(
    () => [
      {
        id: 'at',
        accessorKey: 'at',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.at') },
        size: 170,
        cell: ({ row: { original: e } }) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(format, e.at)}</span>,
      },
      {
        id: 'scope',
        accessorFn: (e) => (e.workspaceId ? 'workspace' : 'system'),
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.workspace'), options: AUDIT_SCOPES.map((value) => ({ value, label: t(`scope.${value}`) })), multiple: false },
        size: 190,
        cell: ({ row: { original: e } }) =>
          e.workspaceId ? (
            <Link href={`/admin/workspaces/${e.workspaceId}`} className="block truncate underline-offset-4 hover:underline">
              {e.workspaceName ?? e.workspaceId}
            </Link>
          ) : (
            <span className="text-muted-foreground">{t('scope.system')}</span>
          ),
      },
      {
        id: 'actorType',
        accessorKey: 'actorType',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.actor'), options: AUDIT_ACTOR_TYPES.map((value) => ({ value, label: t(`actorType.${value}`) })), multiple: false },
        size: 170,
        cell: ({ row: { original: e } }) =>
          e.actorType === 'user' ? (
            <span className="block truncate">{e.actorName ?? e.actorId ?? tActor('deleted')}</span>
          ) : e.actorName ? (
            // A system row an admin made in the back office: who, then on whose behalf.
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{e.actorName}</span>
              <span className="text-muted-foreground truncate text-xs">{tActor(e.actorType)}</span>
            </span>
          ) : (
            <span className="block truncate">{tActor(e.actorType)}</span>
          ),
      },
      {
        id: 'action',
        accessorKey: 'action',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.action'), options: ACTION_OPTIONS },
        size: 210,
        cell: ({ row: { original: e } }) => <code className="font-mono text-xs">{e.action}</code>,
      },
      {
        id: 'target',
        header: t('columns.target'),
        size: 150,
        cell: ({ row: { original: e } }) => <span className="text-muted-foreground block truncate text-xs">{e.target ?? '—'}</span>,
      },
      {
        id: 'details',
        header: t('columns.details'),
        size: 340,
        cell: ({ row: { original: e } }) =>
          Object.keys(e.metadata).length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <code title={JSON.stringify(e.metadata)} className="line-clamp-2 font-mono text-xs break-all whitespace-normal">
              {JSON.stringify(e.metadata)}
            </code>
          ),
      },
    ],
    [t, tActor, format],
  );

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_ROWS,
    columns,
    config: SYSTEM_AUDIT_TABLE.config,
    getRowId: (e) => e.id,
  });

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm" role="status">
        {workspace ? t('windowWorkspace') : urlQuery.from ? t('windowPicked', { days: SYSTEM_AUDIT_RANGE_DAYS }) : t('windowDefault', { days: AUDIT_DEFAULT_DAYS, max: SYSTEM_AUDIT_RANGE_DAYS })}
      </p>
      <AdminTablePanel
        query={query}
        table={table}
        label={t('label')}
        errorTitle={t('loadFailed')}
        loading={tooLong ? false : undefined}
        empty={tooLong ? t('tooLong', { days: SYSTEM_AUDIT_RANGE_DAYS }) : filtered ? t('noneMatch') : t('empty')}
        toolbar={
          <TableToolbar table={table} filtered={Boolean(workspace)} onResetFilters={() => extras.set({ workspace: null })}>
            {workspace ? <WorkspaceFilterChip workspace={workspace} onClear={() => extras.set({ workspace: null })} /> : null}
          </TableToolbar>
        }
      />
    </div>
  );
}

/** The workspace the log is narrowed to, cleared by a tap; on a phone it sits with the other values in force, not in the sheet. */
function WorkspaceFilterChip({ workspace, onClear }: { workspace: string; onClear: () => void }) {
  const t = useTranslations('admin.audit');
  const mode = useFilterDisplayMode();
  useReportActiveFilters(1);
  const label = t('workspaceChip', { id: workspace.slice(0, 8) });
  if (mode === 'groups') return null;
  if (mode === 'chips') return <ActiveFilterChip title={t('workspaceTitle')} label={label} onRemove={onClear} />;
  return (
    <Button variant="outline" onClick={onClear} aria-label={t('clearWorkspace')}>
      <span className="max-w-48 truncate font-mono text-xs">{label}</span>
      <XIcon data-icon="inline-end" aria-hidden />
    </Button>
  );
}
