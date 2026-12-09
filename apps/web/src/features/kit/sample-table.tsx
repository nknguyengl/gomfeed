'use client';

import type { ColumnDef } from '@tanstack/react-table';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { ChannelChip, type ChannelChipProps } from '@/components/app/channel-chip';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { Panel } from '@/components/app/panel';
import { StatusBadge, type StatusTone } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { DataTableToolbar } from '@/components/data-table/data-table-toolbar';
import { useDataTable } from '@/hooks/use-data-table';
import { createDataTableConfig } from '@/lib/data-table-config';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatEvery } from '@/lib/format';

interface SampleSource {
  id: string;
  name: string;
  source: ChannelChipProps;
  everyMinutes: number;
  tone: StatusTone;
}

const TONES: StatusTone[] = ['ok', 'warn', 'err', 'info', 'off'];

// Display samples for the kit only; the screens read their rows from the data layer.
const ROWS: SampleSource[] = [
  { id: 'thu-duc', name: 'Nhóm BĐS Thủ Đức', source: { channel: 'facebook', action: 'group' }, everyMinutes: 30, tone: 'ok' },
  { id: 'thue-nha', name: 'thuê nhà quận 7', source: { channel: 'threads', action: 'search' }, everyMinutes: 60, tone: 'info' },
  { id: 'r-vietnam', name: 'r/vietnam', source: { channel: 'reddit', action: 'subreddit' }, everyMinutes: 1440, tone: 'off' },
  { id: 'x-feed', name: 'X · For you', source: { channel: 'x', action: 'feed' }, everyMinutes: 15, tone: 'err' },
  { id: 'can-ho-q2', name: 'Căn hộ Quận 2', source: { channel: 'facebook', action: 'group' }, everyMinutes: 45, tone: 'ok' },
  { id: 'noi-that', name: 'nội thất giá rẻ', source: { channel: 'threads', action: 'search' }, everyMinutes: 120, tone: 'warn' },
  { id: 'r-saigon', name: 'r/saigon', source: { channel: 'reddit', action: 'subreddit' }, everyMinutes: 360, tone: 'ok' },
  { id: 'x-following', name: 'X · Following', source: { channel: 'x', action: 'feed' }, everyMinutes: 30, tone: 'info' },
  { id: 'dat-nen', name: 'Đất nền Bình Dương', source: { channel: 'facebook', action: 'group' }, everyMinutes: 90, tone: 'warn' },
  { id: 'xe-cu', name: 'xe cũ Hà Nội', source: { channel: 'threads', action: 'search' }, everyMinutes: 240, tone: 'off' },
  { id: 'r-hanoi', name: 'r/hanoi', source: { channel: 'reddit', action: 'subreddit' }, everyMinutes: 720, tone: 'err' },
  { id: 'phong-tro', name: 'Phòng trọ sinh viên', source: { channel: 'facebook', action: 'group' }, everyMinutes: 20, tone: 'ok' },
];

// The `kit.` prefix keeps this table's page, sort and filters apart from any other table's URL keys.
const CONFIG = createDataTableConfig({
  id: 'kit',
  columns: {
    name: { variant: 'text' },
    everyMinutes: {},
    tone: { variant: 'select', enableSorting: false },
  },
  defaultPageSize: 5,
  pageSizeOptions: [5, 10, 20],
});

/** The DiceUI data table as the screens use it: straight inside a Panel, filtered, sorted and paged here. */
export function SampleTable() {
  const t = useTranslations('kit');
  const format = useFormatter();
  const [openId, setOpenId] = useState<string | null>(null);

  const columns = useMemo<ColumnDef<DataTableFeatures, SampleSource>[]>(
    () => [
      {
        id: 'name',
        accessorKey: 'name',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
        meta: { label: t('table.source'), placeholder: t('table.filterName') },
        size: 220,
      },
      {
        id: 'source',
        accessorFn: (row) => row.source.channel,
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        cell: ({ row }) => <ChannelChip {...row.original.source} />,
        meta: { label: t('table.channel') },
      },
      {
        id: 'everyMinutes',
        accessorKey: 'everyMinutes',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        cell: ({ row }) => formatEvery(format, row.original.everyMinutes),
        meta: { label: t('table.every') },
      },
      {
        id: 'tone',
        accessorKey: 'tone',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        cell: ({ row }) => <StatusBadge tone={row.original.tone}>{t(`tones.${row.original.tone}`)}</StatusBadge>,
        meta: { label: t('table.status'), options: TONES.map((tone) => ({ value: tone, label: t(`tones.${tone}`) })) },
      },
    ],
    [t, format],
  );

  const { table } = useDataTable({ mode: 'client', data: ROWS, columns, config: CONFIG, getRowId: (row) => row.id });

  return (
    <Panel>
      <AppDataTable
        table={table}
        label={t('table.label')}
        toolbar={<DataTableToolbar table={table} className="p-0" />}
        onRowClick={(row) => setOpenId((current) => (current === row.id ? null : row.id))}
        selectedRowId={openId}
      />
    </Panel>
  );
}
