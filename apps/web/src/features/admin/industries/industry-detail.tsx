'use client';

import { CHANNELS, type SystemIndustryDetail, type SystemIndustrySource } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { KvList } from '@/components/app/kv-list';
import { NotFoundState } from '@/components/app/not-found-state';
import { Panel } from '@/components/app/panel';
import { TableSkeleton } from '@/components/app/table-skeleton';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge } from '@/components/reui/badge';
import { useHubFetcher } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { systemIndustryQuery, systemIndustrySourcesQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatDate, formatDateTime } from '@/lib/format';
import { SYSTEM_INDUSTRY_SOURCES_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { errorDetailsOf } from '@/lib/describe-error';

import { useAdminDescribeError } from '../admin-error';
import { AdminTablePanel } from '../admin-table-panel';
import { SourceParamsText } from '../source-params';
import { IndustryActions } from './industry-actions';
import { IndustryProfileForm } from './industry-profile-form';
import { AddIndustrySourceButton, IndustrySourceRowActions, SyncIndustrySourcesButton } from './industry-source-actions';
import { IndustryStatusBadge } from './industry-status-badge';

/** One industry: its profile as the model reads it, then the sources its catalog assigns. */
export function IndustryDetail({ id }: { id: string }) {
  const t = useTranslations('admin.industry');
  const describe = useAdminDescribeError();
  const query = useQuery(systemIndustryQuery(useHubFetcher(), id));
  const industry = query.data;
  const [editing, setEditing] = useState(false);

  if (isHubError(query.error, 'NOT_FOUND')) return <NotFoundState signedIn />;
  if (query.isError && !industry) {
    return (
      <Panel>
        <ErrorState title={t('loadFailed')} message={describe(query.error)} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      </Panel>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {!industry ? (
        <TableSkeleton rows={6} />
      ) : editing ? (
        <IndustryProfileForm industry={industry} onClose={() => setEditing(false)} />
      ) : (
        <>
          <IndustryActions industry={industry} onEdit={() => setEditing(true)} />
          <IndustryProfile industry={industry} />
        </>
      )}
      <IndustrySources id={id} />
    </div>
  );
}

/** A stored JSON value as text, so nothing in it is ever markup. */
function JsonText({ value }: { value: unknown }) {
  return <pre className="bg-muted/50 max-h-64 overflow-auto rounded-md p-2 font-mono text-xs break-all whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>;
}

function IndustryProfile({ industry: i }: { industry: SystemIndustryDetail }) {
  const t = useTranslations('admin');
  const format = useFormatter();
  const none = <span className="text-muted-foreground">—</span>;
  return (
    <Panel className="p-5">
      <KvList
        entries={[
          { key: 'nameVi', label: t('industry.nameVi'), value: i.nameVi },
          { key: 'nameEn', label: t('industry.nameEn'), value: i.nameEn },
          { key: 'status', label: t('industries.columns.status'), value: <IndustryStatusBadge status={i.status} /> },
          {
            key: 'priority',
            label: t('industries.priority'),
            value: i.priority ? <Badge variant="info-light">{t('industry.priorityOn')}</Badge> : <span className="text-muted-foreground">{t('industry.priorityOff')}</span>,
          },
          {
            key: 'origin',
            label: t('industries.columns.origin'),
            value: i.createdByWorkspaceId ? (
              <Link href={`/admin/workspaces/${i.createdByWorkspaceId}`} className="underline-offset-4 hover:underline">
                {t('industries.origin.workspace')}
              </Link>
            ) : (
              t('industries.origin.operator')
            ),
          },
          { key: 'createdAt', label: t('industries.columns.createdAt'), value: formatDateTime(format, i.createdAt) },
          {
            key: 'reviewed',
            label: t('industries.columns.reviewedAt'),
            value: i.reviewedAt ? `${formatDateTime(format, i.reviewedAt)}${i.reviewedBy ? ` · ${i.reviewedBy}` : ''}` : none,
          },
          { key: 'lead', label: t('industry.leadDefinition'), value: <span className="whitespace-pre-wrap">{i.leadDefinition}</span> },
          {
            key: 'keywords',
            label: t('industry.keywords'),
            value: i.defaultKeywords.length ? (
              <span className="flex flex-wrap gap-1">
                {i.defaultKeywords.map((keyword) => (
                  <Badge key={keyword} variant="secondary">
                    {keyword}
                  </Badge>
                ))}
              </span>
            ) : (
              none
            ),
          },
          {
            key: 'excludeKeywords',
            label: t('industry.excludeKeywords'),
            value: i.defaultExcludeKeywords.length ? (
              <span className="flex flex-wrap gap-1">
                {i.defaultExcludeKeywords.map((keyword) => (
                  <Badge key={keyword} variant="secondary">
                    {keyword}
                  </Badge>
                ))}
              </span>
            ) : (
              none
            ),
          },
          { key: 'criteria', label: t('industry.scoreCriteria'), value: <JsonText value={i.scoreCriteria} /> },
          { key: 'profile', label: t('industry.serviceProfile'), value: <JsonText value={i.defaultServiceProfile} /> },
        ]}
      />
    </Panel>
  );
}

const NO_SOURCES: SystemIndustrySource[] = [];

function IndustrySources({ id }: { id: string }) {
  const t = useTranslations('admin.industry.sources');
  const format = useFormatter();
  const { query: hubQuery } = useHubTableQuery(SYSTEM_INDUSTRY_SOURCES_TABLE);
  const query = useQuery(systemIndustrySourcesQuery(useHubFetcher(), id, hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemIndustrySource>[]>(
    () => [
      {
        id: 'channel',
        accessorKey: 'channel',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.channel'), options: CHANNELS.map((value) => ({ value, label: value })), multiple: false },
        size: 160,
        cell: ({ row: { original: s } }) => (
          <span className="text-sm whitespace-nowrap">
            {s.channel}
            <span className="text-muted-foreground"> · {s.action}</span>
          </span>
        ),
      },
      {
        id: 'params',
        header: t('columns.params'),
        size: 340,
        cell: ({ row: { original: s } }) => <SourceParamsText params={s.params} />,
      },
      {
        id: 'note',
        header: t('columns.note'),
        size: 200,
        cell: ({ row: { original: s } }) => (s.note ? <span className="block truncate">{s.note}</span> : <span className="text-muted-foreground">—</span>),
      },
      {
        id: 'enabled',
        accessorFn: (s) => String(s.enabled),
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: {
          label: t('columns.enabled'),
          options: [
            { value: 'true', label: t('enabled.on') },
            { value: 'false', label: t('enabled.off') },
          ],
          multiple: false,
        },
        size: 120,
        cell: ({ row: { original: s } }) =>
          s.enabled ? <Badge variant="success-light">{t('enabled.on')}</Badge> : <Badge variant="secondary">{t('enabled.off')}</Badge>,
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.createdAt') },
        size: 160,
        cell: ({ row: { original: s } }) => (
          <span className="whitespace-nowrap tabular-nums">
            {formatDate(format, s.createdAt)}
            <span className="text-muted-foreground text-xs"> · {s.createdBy}</span>
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('columns.actions')}</span>,
        size: 140,
        cell: ({ row: { original: s } }) => <IndustrySourceRowActions source={s} />,
      },
    ],
    [t, format],
  );

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_SOURCES,
    columns,
    config: SYSTEM_INDUSTRY_SOURCES_TABLE.config,
    getRowId: (s) => s.id,
  });

  return (
    <section aria-labelledby="industry-sources" className="flex flex-col gap-3">
      <h2 id="industry-sources" className="text-base font-semibold">
        {t('title')}
      </h2>
      <AdminTablePanel
        query={query}
        table={table}
        label={t('title')}
        errorTitle={t('loadFailed')}
        empty={hasHubFilters(hubQuery) ? t('noneMatch') : t('empty')}
        toolbar={
          <TableToolbar
            table={table}
            actions={
              <>
                <SyncIndustrySourcesButton industryId={id} />
                <AddIndustrySourceButton industryId={id} />
              </>
            }
          />
        }
      />
    </section>
  );
}
