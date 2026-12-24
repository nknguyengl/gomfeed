'use client';

import { SOCIAL_PLATFORMS, type SocialAccount } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef, ReactTable } from '@tanstack/react-table';
import { BotIcon, EllipsisIcon, FlaskConicalIcon, LockOpenIcon, PencilIcon, PlusIcon, Trash2Icon, UserIcon, XIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorCell } from '@/components/app/error-cell';
import { ErrorState } from '@/components/app/error-state';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { Panel } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { SearchInput } from '@/components/app/search-input';
import { StatusBadge } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { getDataTableSelectColumn } from '@/components/data-table/data-table-select-column';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { deleteAccount, unlockAccount } from '@/data/hub/accounts';
import type { MemberRow } from '@/data/hub/members';
import { accountsTableQuery, membersQuery, wsKey } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { getVisibleSelectedRows } from '@/lib/data-table-utils';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { useProfileName } from '@/lib/agent-display';
import { ACCOUNTS_TABLE, accountsSearchParams } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { ACCOUNT_HEALTH_TONE } from '@/lib/status-tone';
import { platformName } from '@/lib/source-display';

import { AccountSheet } from './account-sheet';
import { BulkAssignDialog } from './bulk-assign-dialog';
import { hourSpan, wrapsMidnight } from './read-limits';
import { TestReadDialog } from './test-read-dialog';

export const isLocked = (account: SocialAccount, now: number) => account.health.lockedUntil !== null && Date.parse(account.health.lockedUntil) > now;

/** Add account, for a manager. */
export function AccountsHeaderAction() {
  const t = useTranslations('accounts');
  const canManage = useCan('socialAccount:manage');
  const [, setParams] = useQueryStates(accountsSearchParams);
  if (!canManage) return null;
  return (
    <Button onClick={() => void setParams({ new: true, account: null })}>
      <PlusIcon data-icon="inline-start" aria-hidden />
      {t('add')}
    </Button>
  );
}

function HealthCell({ account, now }: { account: SocialAccount; now: number }) {
  const t = useTranslations('accounts.health');
  const format = useFormatter();
  const { health } = account;
  const rest = account.assignment?.restsUntil;
  const restsUntil = rest && Date.parse(rest) > now ? rest : null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {isLocked(account, now) && health.lockedUntil ? (
        <span title={t('lockedHint')}>
          <StatusBadge tone={ACCOUNT_HEALTH_TONE.locked}>{t('locked', { until: formatDateTime(format, health.lockedUntil) })}</StatusBadge>
        </span>
      ) : restsUntil ? (
        <span title={t('restingHint')}>
          <StatusBadge tone={ACCOUNT_HEALTH_TONE.resting}>{t('resting', { until: formatDateTime(format, restsUntil) })}</StatusBadge>
        </span>
      ) : (
        <StatusBadge tone={ACCOUNT_HEALTH_TONE.ready}>{t('ready')}</StatusBadge>
      )}
      {health.strikes > 0 ? <StatusBadge tone={ACCOUNT_HEALTH_TONE.strikes}>{t('strikes', { count: health.strikes })}</StatusBadge> : null}
      <span className="text-muted-foreground text-xs whitespace-nowrap">{t('runsToday', { count: health.runsToday })}</span>
      {health.lastErrorCode ? (
        <span className="flex items-center gap-1 text-xs whitespace-nowrap">
          {t('lastError')} <ErrorCell code={health.lastErrorCode} />
          <RelativeTime at={health.lastErrorAt} now={now} />
        </span>
      ) : null}
    </span>
  );
}

function ReadLimitsCell({ account }: { account: SocialAccount }) {
  const t = useTranslations('accounts.limits');
  const { dailyRunCap, activeHours } = account.readLimits;
  const span = hourSpan(activeHours);
  const hours = span === null ? t('anyHour') : activeHours && wrapsMidnight(activeHours) ? t('overnight', { span }) : span;
  return <span className="text-sm whitespace-nowrap">{t('summary', { cap: dailyRunCap, hours })}</span>;
}

function grantNames(account: SocialAccount, members: readonly MemberRow[] | undefined, formerMember: string): string[] {
  return account.grants.map((id) => {
    const member = members?.find((m) => m.id === id);
    return member ? (member.user.name ?? member.user.email) : formerMember;
  });
}

interface RowActionsProps {
  account: SocialAccount;
  locked: boolean;
  /** This account's unlock request is in flight. */
  unlocking: boolean;
  /** Another account's unlock request is in flight. */
  unlockBlocked: boolean;
  onEdit: () => void;
  onTestRead: () => void;
  onUnlock: () => void;
  onDelete: () => void;
}

function RowActions({ account, locked, unlocking, unlockBlocked, onEdit, onTestRead, onUnlock, onDelete }: RowActionsProps) {
  const t = useTranslations('accounts');
  const { handle } = account;
  return (
    <span className="flex items-center justify-end gap-1 whitespace-nowrap">
      <Button type="button" variant="outline" size="sm" onClick={onEdit} aria-label={t('edit.named', { handle })}>
        <PencilIcon data-icon="inline-start" aria-hidden />
        {t('edit.action')}
      </Button>
      {locked ? (
        <Button type="button" variant="outline" size="sm" disabled={unlockBlocked} loading={unlocking} onClick={onUnlock} aria-label={t('unlock.named', { handle })}>
          <LockOpenIcon data-icon="inline-start" aria-hidden />
          {t('unlock.action')}
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('table.more', { handle })} />}>
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={onTestRead} aria-label={t('testRead.named', { handle })}>
              <FlaskConicalIcon aria-hidden />
              {t('testRead.action')}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" onClick={onDelete} aria-label={t('remove.named', { handle })}>
              <Trash2Icon aria-hidden />
              {t('remove.action')}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

type OpenDialog = { kind: 'delete' | 'test'; account: SocialAccount } | { kind: 'bulk'; accounts: SocialAccount[] } | null;

type AccountsTable = ReactTable<DataTableFeatures, SocialAccount, unknown>;

const NO_ACCOUNTS: SocialAccount[] = [];
const PLATFORM_OPTIONS = SOCIAL_PLATFORMS.map((value) => ({ value, label: platformName(value) }));

/** The ids of the checked rows that are on the page now, as one string so a re-check is cheap. */
const visibleSelectedIds = (table: AccountsTable) =>
  getVisibleSelectedRows(table)
    .map((row) => row.id)
    .join(',');

/** "Đã chọn 2 trên trang này", Assign and Clear: the checked rows still on the page, only. */
function AccountsActionBar({ table, items, onAssign }: { table: AccountsTable; items: readonly SocialAccount[]; onAssign: (accounts: SocialAccount[]) => void }) {
  const t = useTranslations('accounts.bulk');
  return (
    <table.Subscribe selector={() => visibleSelectedIds(table)}>
      {(ids) => {
        const checked = new Set(ids.split(','));
        const accounts = items.filter((account) => checked.has(account.id));
        const label = t('selectedOnPage', { count: accounts.length });
        return (
          <div className="border-subtle flex flex-wrap items-center gap-2 border-t px-4 py-3" role="region" aria-label={label}>
            <span className="text-sm font-medium">{label}</span>
            <Button onClick={() => onAssign(accounts)}>
              <BotIcon data-icon="inline-start" aria-hidden />
              {t('assign')}
            </Button>
            <Button variant="ghost" onClick={() => table.resetRowSelection(true)}>
              <XIcon data-icon="inline-start" aria-hidden />
              {t('clear')}
            </Button>
          </div>
        );
      }}
    </table.Subscribe>
  );
}

/**
 * The workspace's social accounts, a page at a time: where each runs, its read limits, health and
 * who may post with it. A member who manages accounts edits them in the drawer and tests, unlocks or
 * deletes them here, or checks several on the page and assigns them to one agent at once.
 */
export function AccountsScreen({ ws }: { ws: string }) {
  const t = useTranslations('accounts');
  const profileName = useProfileName();
  const te = useTranslations('errors');
  const now = useNow();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const canManage = useCan('socialAccount:manage');
  const [{ account: selected }, setParams] = useQueryStates(accountsSearchParams);
  const { query: hubQuery, extras } = useHubTableQuery(ACCOUNTS_TABLE);
  const query = useQuery(accountsTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  const members = useQuery(membersQuery(fetcher, ws));
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: wsKey(ws, 'accounts') }, { cancelRefetch: false });

  const unlock = useMutation({
    mutationFn: (account: SocialAccount) => unlockAccount(fetcher, ws, account.id),
    onSuccess: (_data, account) => toast(t('unlock.done', { handle: account.handle })),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (account: SocialAccount) => deleteAccount(fetcher, ws, account.id),
    onSuccess: (_data, account) => {
      setDialog(null);
      toast(t('remove.done', { handle: account.handle }));
      for (const key of ['accounts', 'agent-jobs', 'sources', 'outreach', 'post-accounts']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
    },
  });

  const memberRows = members.data?.members;
  // One unlock at a time: the pressed row shows it running, the others wait.
  const unlockingId = unlock.isPending ? unlock.variables.id : null;
  const unlockNow = unlock.mutate;
  const columns = useMemo<ColumnDef<DataTableFeatures, SocialAccount>[]>(() => {
    const header: ColumnDef<DataTableFeatures, SocialAccount>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      ...(canManage ? [getDataTableSelectColumn<SocialAccount>({ rowLabel: (account) => account.handle })] : []),
      {
        id: 'platform',
        accessorKey: 'platform',
        header,
        meta: { label: t('table.platform'), options: PLATFORM_OPTIONS },
        size: 120,
        cell: ({ row }) => <ChannelChip channel={row.original.platform} />,
      },
      {
        id: 'handle',
        accessorKey: 'handle',
        header,
        meta: { label: t('table.handle') },
        size: 220,
        cell: ({ row: { original: account } }) => (
          <span className="flex min-w-0 flex-col gap-0.5">
            <b className="truncate font-semibold">{account.handle}</b>
            {account.label ? <span className="text-muted-foreground truncate text-xs">{account.label}</span> : null}
          </span>
        ),
      },
      {
        id: 'assigned',
        accessorFn: (account) => String(account.assignment !== null),
        header,
        meta: {
          label: t('table.assignment'),
          options: [
            { value: 'true', label: t('filters.assigned') },
            { value: 'false', label: t('unassigned') },
          ],
          multiple: false,
        },
        size: 200,
        cell: ({ row: { original: account } }) =>
          account.assignment ? (
            <span className="text-sm whitespace-nowrap">
              {account.assignment.hostname} <span className="text-muted-foreground font-mono text-xs">· {profileName(account.assignment.profile)}</span>
            </span>
          ) : (
            <span className="text-muted-foreground text-sm">{t('unassigned')}</span>
          ),
      },
      { id: 'readLimits', header: t('table.readLimits'), size: 190, cell: ({ row: { original: account } }) => <ReadLimitsCell account={account} /> },
      {
        id: 'health',
        accessorFn: (account) => (isLocked(account, now) ? 'locked' : 'ready'),
        header,
        meta: {
          label: t('table.health'),
          options: [
            { value: 'ready', label: t('health.ready') },
            { value: 'locked', label: t('filters.locked') },
          ],
        },
        size: 280,
        cell: ({ row: { original: account } }) => <HealthCell account={account} now={now} />,
      },
      {
        id: 'grants',
        header: t('table.grants'),
        size: 180,
        cell: ({ row: { original: account } }) => {
          const names = grantNames(account, memberRows, t('grants.formerMember'));
          return names.length ? <span className="text-sm">{names.join(', ')}</span> : <span className="text-muted-foreground text-sm">{t('grants.none')}</span>;
        },
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: () => <span className="sr-only">{t('table.actions')}</span>,
              enableHiding: false,
              size: 210,
              cell: ({ row: { original: account } }) => (
                <RowActions
                  account={account}
                  locked={isLocked(account, now)}
                  unlocking={unlockingId === account.id}
                  unlockBlocked={unlockingId !== null && unlockingId !== account.id}
                  onEdit={() => void setParams({ account: account.id, new: false })}
                  onTestRead={() => setDialog({ kind: 'test', account })}
                  onUnlock={() => unlockNow(account)}
                  onDelete={() => setDialog({ kind: 'delete', account })}
                />
              ),
            } satisfies ColumnDef<DataTableFeatures, SocialAccount>,
          ]
        : []),
    ];
  }, [t, now, memberRows, canManage, unlockingId, unlockNow, setParams, profileName]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const items = page?.items ?? NO_ACCOUNTS;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: items,
    columns,
    config: ACCOUNTS_TABLE.config,
    getRowId: (account) => account.id,
  });

  // Checking covers the page on screen: another page, sort, filter or search starts with none.
  const hubQueryKey = JSON.stringify(hubQuery);
  const shownQueryKey = useRef(hubQueryKey);
  useEffect(() => {
    if (shownQueryKey.current === hubQueryKey) return;
    shownQueryKey.current = hubQueryKey;
    table.resetRowSelection(true);
  }, [table, hubQueryKey]);

  let body;
  if (query.isError && !page) body = <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (page && page.total === 0 && !hasHubFilters(hubQuery)) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UserIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('empty.title')}</EmptyTitle>
          <EmptyDescription>{t('empty.description')}</EmptyDescription>
        </EmptyHeader>
        {canManage ? (
          <EmptyContent>
            <Button onClick={() => void setParams({ new: true, account: null })}>
              <PlusIcon data-icon="inline-start" aria-hidden />
              {t('add')}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  } else {
    body = (
      <AppDataTable
        table={table}
        label={t('table.label')}
        selectedRowId={canManage ? selected : null}
        toolbar={
          <TableToolbar
            table={table}
            filtered={Boolean(extras.values.q)}
            onResetFilters={() => extras.set({ q: '' })}
            search={
              <SearchInput
                label={t('table.search')}
                value={extras.values.q ?? ''}
                onValueChange={(next) => extras.set({ q: next }, { debounce: true })}
                className="w-full sm:w-72"
              />
            }
          />
        }
        actionBar={canManage ? <AccountsActionBar table={table} items={items} onAssign={(accounts) => setDialog({ kind: 'bulk', accounts })} /> : undefined}
        loading={!page}
        empty={t('noneMatch')}
      />
    );
  }

  return (
    <>
      {unlock.error ? (
        <div className="mb-4">
          <ErrorAlert error={unlock.error} />
        </div>
      ) : null}
      <Panel>{body}</Panel>
      <AccountSheet ws={ws} />
      {dialog?.kind === 'bulk' ? (
        <BulkAssignDialog ws={ws} accounts={dialog.accounts} onClose={() => setDialog(null)} onAssigned={() => table.resetRowSelection(true)} />
      ) : null}
      {dialog?.kind === 'test' ? <TestReadDialog key={dialog.account.id} ws={ws} account={dialog.account} onClose={() => setDialog(null)} /> : null}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={(open) => {
          if (open) return;
          setDialog(null);
          remove.reset();
        }}
        title={t('remove.title')}
        description={dialog?.kind === 'delete' ? t('remove.description', { platform: platformName(dialog.account.platform), handle: dialog.account.handle }) : ''}
        confirmLabel={t('remove.confirm')}
        danger
        pending={remove.isPending}
        error={remove.error ? describe(remove.error) : null} errorDetails={errorDetailsOf(remove.error)}
        onConfirm={() => {
          if (dialog?.kind === 'delete') remove.mutate(dialog.account);
        }}
      />
    </>
  );
}
