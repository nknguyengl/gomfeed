'use client';

import { OUTREACH_POST_STATES, type OutreachPost } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo } from 'react';

import { ChannelChip } from '@/components/app/channel-chip';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorCell } from '@/components/app/error-cell';
import { ErrorState } from '@/components/app/error-state';
import { Panel } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { StatusBadge } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { accountsQuery, outreachPostsQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { OUTREACH_HISTORY_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { isWebUrl } from '@/lib/web-url';
import { useWorkspace } from '@/providers/workspace-provider';
import { errorDetailsOf } from '@/lib/describe-error';
import { platformName } from '@/lib/source-display';

import { useWorkspaceMembers } from '../leads/lead-members';
import { PostStateBadge, useApproverName } from './outreach-labels';

const NO_POSTS: OutreachPost[] = [];
const TEXT_LIMIT = 200;

const LINK_CLASS = 'text-link text-xs underline-offset-2 hover:underline';

/**
 * Every posting attempt of the workspace, newest first, a page at a time. Paging, sort and the state
 * and account filters live in the URL, apart from the budgets table above it.
 */
export function OutreachHistory({ ws }: { ws: string }) {
  const me = useWorkspace().memberId;
  const t = useTranslations('outreach');
  const te = useTranslations('errors');
  const ts = useTranslations('states.postState');
  const now = useNow();
  const fetcher = useHubFetcher();
  const { query: hubQuery } = useHubTableQuery(OUTREACH_HISTORY_TABLE);
  const query = useQuery(outreachPostsQuery(fetcher, ws, hubQuery));
  const accounts = useQuery(accountsQuery(fetcher, ws)).data?.items;
  const members = useWorkspaceMembers(ws);
  const approver = useApproverName(members.nameOf, me);
  const page = query.data;
  const accountId = typeof hubQuery.accountId === 'string' ? hubQuery.accountId : null;

  const accountOptions = useMemo(() => {
    const options = (accounts ?? []).map((account) => ({ value: account.id as string, label: t('history.accountOption', { handle: account.handle, platform: platformName(account.platform) }) }));
    // An account from a link that is not in the list (removed, or the list still loading) keeps a choice of its own.
    if (accountId && !options.some((option) => option.value === accountId)) options.push({ value: accountId, label: t('history.removedAccount') });
    return options;
  }, [accounts, accountId, t]);

  const columns = useMemo<ColumnDef<DataTableFeatures, OutreachPost>[]>(
    () => [
      {
        id: 'state',
        accessorKey: 'state',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.state'), options: OUTREACH_POST_STATES.map((value) => ({ value, label: ts(value) })) },
        size: 130,
        cell: ({ row }) => <PostStateBadge state={row.original.state} />,
      },
      {
        id: 'accountId',
        accessorKey: 'accountId',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.account'), options: accountOptions, multiple: false },
        size: 190,
        cell: ({ row: { original: post } }) => (
          <span className="flex items-center gap-2 whitespace-nowrap">
            <ChannelChip channel={post.platform} />
            {post.accountHandle ? <b className="font-semibold">{post.accountHandle}</b> : <span className="text-muted-foreground">{t('history.removed')}</span>}
          </span>
        ),
      },
      {
        id: 'text',
        accessorKey: 'text',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.comment') },
        size: 380,
        cell: ({ row: { original: post } }) => (
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-sm" title={post.text.length > TEXT_LIMIT ? post.text : undefined}>
              {post.text.length > TEXT_LIMIT ? `${post.text.slice(0, TEXT_LIMIT)}…` : post.text}
            </span>
            <span className="flex flex-wrap gap-3">
              <Link href={`/w/${ws}/leads?lead=${post.leadId}`} className={LINK_CLASS}>
                {t('history.lead')}
              </Link>
              {isWebUrl(post.postUrl) ? (
                <a href={post.postUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                  {t('history.post')}
                </a>
              ) : null}
              {post.commentUrl && isWebUrl(post.commentUrl) ? (
                <a href={post.commentUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                  {t('history.commentLink')}
                </a>
              ) : null}
            </span>
          </span>
        ),
      },
      {
        id: 'attempt',
        accessorKey: 'attempt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.attempt') },
        size: 70,
        cell: ({ row }) => <span className="tabular-nums">{row.original.attempt}</span>,
      },
      {
        id: 'approvedBy',
        accessorKey: 'approvedBy',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.approvedBy') },
        size: 150,
        cell: ({ row }) => {
          const by = row.original.approvedBy;
          return by === null ? <StatusBadge tone="info">{approver(null)}</StatusBadge> : <span className="text-sm whitespace-nowrap">{approver(by)}</span>;
        },
      },
      {
        id: 'notBefore',
        accessorKey: 'notBefore',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.notBefore') },
        size: 120,
        cell: ({ row }) => <RelativeTime at={row.original.notBefore} now={now} />,
      },
      {
        id: 'finishedAt',
        accessorKey: 'finishedAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.finished') },
        size: 120,
        cell: ({ row }) => <RelativeTime at={row.original.finishedAt} now={now} />,
      },
      {
        id: 'error',
        accessorKey: 'error',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('history.error') },
        size: 220,
        cell: ({ row }) => {
          const error = row.original.error;
          if (!error) return <span className="text-muted-foreground">—</span>;
          return <ErrorCell code={error.code} />;
        },
      },
    ],
    [t, ts, ws, now, approver, accountOptions],
  );

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_POSTS,
    columns,
    config: OUTREACH_HISTORY_TABLE.config,
    getRowId: (post) => post.jobId,
  });
  const filtered = Boolean(hubQuery.state || accountId);

  return (
    <Panel>
      {query.isError && !page ? (
        <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <AppDataTable
          table={table}
          label={t('history.label')}
          toolbar={<TableToolbar table={table} />}
          loading={!page}
          empty={filtered ? t('history.noneMatch') : t('history.none')}
        />
      )}
    </Panel>
  );
}
