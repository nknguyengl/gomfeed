'use client';

import { CHANNELS, type Item, TOPIC_KEYS } from '@gomfeed/contracts';
import type { ColumnDef } from '@tanstack/react-table';
import { ExternalLinkIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useMemo } from 'react';

import { ChannelChip } from '@/components/app/channel-chip';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { StatusBadge } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { buttonVariants } from '@/components/ui/button';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatDateTime, formatRelative } from '@/lib/format';
import { ITEMS_TABLE } from '@/lib/search-params';
import { useChannelName } from '@/lib/source-display';
import { cn } from '@/lib/utils';
import { isWebUrl } from '@/lib/web-url';

import { authorOf } from './item-labels';
import { ItemTopics } from './item-topics';

export interface ItemsTableProps {
  items: Item[];
  /** Posts matching the filters on every page; unknown until the first page is read. */
  total: number | undefined;
  perPage: number;
  now: number;
  selectedId: string | null;
  onSelect: (item: Item) => void;
  /** The screen's own filters, above the column filters. */
  filters?: ReactNode;
  /** The search box, where the column filters' row ends. */
  search?: ReactNode;
  /** Whether the screen's own filters or search are set, and how to clear them with the column filters. */
  filtered?: boolean;
  onResetFilters?: () => void;
  loading?: boolean;
  /** What an empty page says, given a way to clear the column filters along with the screen's own. */
  empty: (clearColumnFilters: () => void) => ReactNode;
}

/** One page of items; paging, the posted-at sort and the channel and topic filters live in the URL. */
export function ItemsTable({ items, total, perPage, now, selectedId, onSelect, filters, search, filtered, onResetFilters, loading, empty }: ItemsTableProps) {
  const t = useTranslations('items');
  const channelName = useChannelName();
  const format = useFormatter();
  const anonymous = useTranslations('common')('anonymous');

  const columns = useMemo<ColumnDef<DataTableFeatures, Item>[]>(
    () => [
      {
        id: 'postedAt',
        accessorKey: 'postedAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('table.posted') },
        size: 120,
        cell: ({ row: { original: item } }) =>
          item.postedAt ? (
            <time dateTime={item.postedAt} title={formatDateTime(format, item.postedAt)} className="tabular-nums text-muted-foreground text-xs whitespace-nowrap">
              {formatRelative(format, item.postedAt, now)}
            </time>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'channel',
        accessorKey: 'channel',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('table.channel'), options: CHANNELS.map((value) => ({ value, label: channelName(value) })) },
        size: 100,
        cell: ({ row }) => <ChannelChip channel={row.original.channel} />,
      },
      {
        id: 'author',
        accessorKey: 'author',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('table.author') },
        size: 102,
        cell: ({ row: { original: item } }) => (
          <span className={cn('block truncate font-medium', !item.author && 'text-muted-foreground font-normal')}>{authorOf(item, anonymous)}</span>
        ),
      },
      {
        id: 'text',
        accessorKey: 'text',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('table.text') },
        // Narrow enough that the whole row fits beside the open detail panel; a wider table gives it the rest.
        size: 190,
        // The text is the row's button, so the row is reachable and selectable from the keyboard too.
        cell: ({ row }) => (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onSelect(row.original);
            }}
            className="focus-visible:focus-mark line-clamp-2 cursor-pointer rounded-sm text-start whitespace-normal outline-none"
          >
            {row.original.text}
          </button>
        ),
      },
      {
        id: 'topic',
        accessorFn: (item) => item.topics?.join(',') ?? '',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('table.topics'), options: TOPIC_KEYS.map((value) => ({ value, label: t(`topics.${value}`) })) },
        size: 144,
        cell: ({ row: { original: item } }) => (
          <span className="flex flex-wrap items-center gap-1.5">
            {item.industryMatch ? <StatusBadge tone="ok">{t('toolbar.industryMatch')}</StatusBadge> : null}
            {/* A matched post with no topics says so with its badge alone, not a dash beside it. */}
            {item.industryMatch && item.topics?.length === 0 ? null : <ItemTopics topics={item.topics} />}
          </span>
        ),
      },
      {
        id: 'open',
        header: () => <span className="sr-only">{t('table.open')}</span>,
        enableHiding: false,
        size: 44,
        cell: ({ row: { original: item } }) =>
          isWebUrl(item.url) ? (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
              aria-label={t('openPost', { author: authorOf(item, anonymous), channel: channelName(item.channel) })}
              className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
            >
              <ExternalLinkIcon aria-hidden />
            </a>
          ) : null,
      },
    ],
    [t, format, now, anonymous, onSelect, channelName],
  );

  const pageCount = total === undefined ? -1 : Math.ceil(total / perPage);
  const { table } = useDataTable({ mode: 'server', pageCount, rowCount: total, data: items, columns, config: ITEMS_TABLE.config, getRowId: (item) => item.id });

  return (
    <AppDataTable
      table={table}
      label={t('table.label')}
      toolbar={<TableToolbar table={table} search={search} filtered={filtered} onResetFilters={onResetFilters}>
          {filters}
        </TableToolbar>}
      onRowClick={onSelect}
      selectedRowId={selectedId}
      loading={loading}
      empty={empty(() => table.resetColumnFilters(true))}
    />
  );
}
