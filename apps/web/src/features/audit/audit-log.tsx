'use client';

import type { AuditEntry } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ScrollTextIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { Panel } from '@/components/app/panel';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher } from '@/data/data-source-context';
import { errorCodeOf } from '@/data/hub/errors';
import { auditQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { AUDIT_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

/** Audit verbs the hub writes today: the choices of the action filter. */
export const KNOWN_AUDIT_ACTIONS = [
  'workspace.created',
  'workspace.settings_updated',
  'workspace.deleted',
  'workspace.delete_denied',
  'workspace.restored',
  'secret.key_created',
  'member.invited',
  'invitation.accepted',
  'member.role_changed',
  'member.removed',
] as const;

const NO_ENTRIES: AuditEntry[] = [];

/** The workspace's audit trail, newest first, a page at a time, filtered by action and day from the URL. */
export function AuditLog({ ws }: { ws: string }) {
  const t = useTranslations('audit');
  const format = useFormatter();
  const describe = useDescribeError();
  const { query: hubQuery } = useHubTableQuery(AUDIT_TABLE);
  const query = useQuery(auditQuery(useHubFetcher(), ws, hubQuery));
  const page = query.data;
  const filtered = Boolean(hubQuery.action || hubQuery.from || hubQuery.to);

  const columns = useMemo<ColumnDef<DataTableFeatures, AuditEntry>[]>(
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
        id: 'actor',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.actor') },
        size: 160,
        cell: ({ row: { original: e } }) => (
          <span className="block truncate">{e.actorType === 'user' ? (e.actorName ?? e.actorId ?? t('actor.deleted')) : t(`actor.${e.actorType}`)}</span>
        ),
      },
      {
        id: 'action',
        accessorKey: 'action',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.action'), options: KNOWN_AUDIT_ACTIONS.map((value) => ({ value, label: value })) },
        size: 200,
        cell: ({ row: { original: e } }) => <code className="font-mono text-xs">{e.action}</code>,
      },
      {
        id: 'target',
        accessorKey: 'target',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.target') },
        size: 160,
        cell: ({ row: { original: e } }) => <span className="text-muted-foreground block truncate text-xs">{e.target ?? '—'}</span>,
      },
      {
        id: 'details',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.details') },
        size: 360,
        cell: ({ row: { original: e } }) =>
          Object.keys(e.metadata).length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <code className="font-mono text-xs break-all whitespace-normal">{JSON.stringify(e.metadata)}</code>
          ),
      },
    ],
    [t, format],
  );

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_ENTRIES,
    columns,
    config: AUDIT_TABLE.config,
    getRowId: (e) => e.id,
  });

  return (
    <Panel>
      {query.isError && !page ? (
        <ErrorState title={t('loadFailed')} message={describe(query.error)} code={errorCodeOf(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <AppDataTable
          table={table}
          label={t('label')}
          toolbar={<TableToolbar table={table} />}
          loading={!page}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ScrollTextIcon aria-hidden />
                </EmptyMedia>
                <EmptyTitle role="status">{filtered ? t('noneMatch') : t('empty')}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          }
        />
      )}
    </Panel>
  );
}
