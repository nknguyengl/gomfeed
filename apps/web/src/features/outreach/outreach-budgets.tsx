'use client';

import { DEFAULT_WRITE_LIMITS, type OutreachBudget, RAMP_UP_DAYS, type WriteLimits, type WriteLimitsInput, WRITE_PLATFORMS } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { GaugeIcon, PencilIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { Panel } from '@/components/app/panel';
import { StatusBadge } from '@/components/app/status-badge';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { updateOutreachBudget } from '@/data/hub/outreach';
import { outreachBudgetsTableQuery, outreachKey } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { OUTREACH_BUDGETS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { platformName } from '@/lib/source-display';

import {
  parseWriteLimits,
  rampedLimit,
  WRITE_LIMIT_FIELDS,
  type WriteLimitError,
  type WriteLimitsDraft,
  type WriteLimitsErrors,
  writeLimitsDraftOf,
} from './write-limits';

const NO_BUDGETS: OutreachBudget[] = [];
const PLATFORM_OPTIONS = WRITE_PLATFORMS.map((value) => ({ value, label: platformName(value) }));

const isFuture = (at: string | null, now: number) => at !== null && Date.parse(at) > now;

function useLimitsSummary() {
  const t = useTranslations('outreach.budgets');
  return (limits: WriteLimits) => t('summary', { perHour: limits.perHour, perDay: limits.perDay, gap: limits.minGapMinutes, jitter: limits.jitterMinutes });
}

function BudgetState({ budget, now }: { budget: OutreachBudget; now: number }) {
  const t = useTranslations('outreach.budgets');
  const format = useFormatter();
  const badges = [];
  if (budget.lockedUntil && isFuture(budget.lockedUntil, now)) {
    badges.push(<StatusBadge key="locked" tone="err">{t('locked', { until: formatDateTime(format, budget.lockedUntil) })}</StatusBadge>);
  }
  if (budget.rampUp && budget.rampUpUntil && isFuture(budget.rampUpUntil, now)) {
    badges.push(<StatusBadge key="ramp" tone="warn">{t('rampUpUntil', { until: formatDateTime(format, budget.rampUpUntil) })}</StatusBadge>);
  }
  if (!budget.rampUp) badges.push(<span key="off" className="text-muted-foreground text-xs whitespace-nowrap">{t('rampUpOff')}</span>);
  if (budget.autoPostBlocked) {
    badges.push(<StatusBadge key="auto" tone="warn">{t('noAutoPost', { reason: t(`autoPostBlock.${budget.autoPostBlocked}`) })}</StatusBadge>);
  }
  if (badges.length === 0) badges.push(<StatusBadge key="ready" tone="ok">{t('ready')}</StatusBadge>);
  return <span className="flex flex-wrap items-center gap-1.5">{badges}</span>;
}

interface EditLimitsDialogProps {
  ws: string;
  budget: OutreachBudget;
  onClose: () => void;
}

/** The four write limits of one account, checked against the contract before anything is sent. */
function EditLimitsDialog({ ws, budget, onClose }: EditLimitsDialogProps) {
  const t = useTranslations('outreach.edit');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const summary = useLimitsSummary();
  const [draft, setDraft] = useState<WriteLimitsDraft>(() => writeLimitsDraftOf(budget.limits));
  const [errors, setErrors] = useState<WriteLimitsErrors>({});
  const save = useMutation({
    mutationFn: (input: WriteLimitsInput) => updateOutreachBudget(fetcher, ws, budget.accountId, input),
    onSuccess: (_data, input) => {
      toast(input.limits ? t('done', { handle: budget.handle }) : t('restored', { handle: budget.handle }));
      void qc.invalidateQueries({ queryKey: outreachKey(ws) }, { cancelRefetch: false });
      onClose();
    },
  });
  const message = (error: WriteLimitError | undefined) => {
    if (!error) return undefined;
    return error.kind === 'whole' ? t('errors.whole') : t('errors.range', { min: error.min, max: error.max });
  };
  const submit = () => {
    const parsed = parseWriteLimits(draft);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    save.mutate({ limits: parsed.value });
  };
  // Save and Restore share one request: the pressed one shows it running, the other waits.
  const restoring = save.isPending && save.variables?.limits === null;
  const saving = save.isPending && !restoring;

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
      title={t('title', { handle: budget.handle })}
      description={t('defaults', { platform: platformName(budget.platform), limits: summary(DEFAULT_WRITE_LIMITS[budget.platform]) })}
      confirmLabel={t('submit')}
      pending={saving}
      busy={restoring}
      error={save.error ? describe(save.error) : null} errorDetails={errorDetailsOf(save.error)}
      onConfirm={submit}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {WRITE_LIMIT_FIELDS.map((field) => (
          <FormField key={field} label={t(`fields.${field}`)} error={message(errors[field])}>
            {(control) => (
              <Input
                {...control}
                inputMode="numeric"
                value={draft[field]}
                disabled={save.isPending}
                onChange={(event) => setDraft((current) => ({ ...current, [field]: event.target.value }))}
              />
            )}
          </FormField>
        ))}
      </div>
      {budget.custom ? (
        <Button type="button" variant="outline" className="self-start" disabled={saving} loading={restoring} onClick={() => save.mutate({ limits: null })}>
          {t('restore')}
        </Button>
      ) : null}
    </ConfirmDialog>
  );
}

/**
 * What each posting account may still write: its limits, what it used, its next free slot and why it
 * may not post now. A member who manages accounts turns the ramp-up off or sets custom limits.
 */
export function OutreachBudgets({ ws }: { ws: string }) {
  const t = useTranslations('outreach');
  const te = useTranslations('errors');
  const format = useFormatter();
  const now = useNow();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const canManage = useCan('socialAccount:manage');
  const summary = useLimitsSummary();
  const { query: hubQuery } = useHubTableQuery(OUTREACH_BUDGETS_TABLE);
  const query = useQuery(outreachBudgetsTableQuery(fetcher, ws, hubQuery));
  const [editing, setEditing] = useState<OutreachBudget | null>(null);

  const rampUp = useMutation({
    mutationFn: ({ budget, on }: { budget: OutreachBudget; on: boolean }) =>
      updateOutreachBudget(fetcher, ws, budget.accountId, { limits: budget.custom ? budget.limits : null, rampUp: on }),
    onSettled: () => void qc.invalidateQueries({ queryKey: outreachKey(ws) }, { cancelRefetch: false }),
  });

  const pending = rampUp.isPending ? rampUp.variables : undefined;
  const toggle = rampUp.mutate;
  const columns = useMemo<ColumnDef<DataTableFeatures, OutreachBudget>[]>(() => {
    const header: ColumnDef<DataTableFeatures, OutreachBudget>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      {
        id: 'handle',
        accessorKey: 'handle',
        header,
        meta: { label: t('budgets.account') },
        size: 180,
        cell: ({ row }) => <b className="block truncate font-semibold">{row.original.handle}</b>,
      },
      {
        id: 'platform',
        accessorKey: 'platform',
        header,
        meta: { label: t('budgets.platform'), options: PLATFORM_OPTIONS },
        size: 120,
        cell: ({ row }) => <ChannelChip channel={row.original.platform} />,
      },
      {
        id: 'limits',
        header,
        meta: { label: t('budgets.limits') },
        size: 260,
        cell: ({ row: { original: budget } }) => (
          <span className="flex flex-wrap items-center gap-1.5 text-sm whitespace-nowrap">
            {summary(budget.limits)}
            <StatusBadge tone={budget.custom ? 'info' : 'off'}>{budget.custom ? t('budgets.custom') : t('budgets.default')}</StatusBadge>
          </span>
        ),
      },
      {
        id: 'usedToday',
        accessorKey: 'usedToday',
        header,
        meta: { label: t('budgets.used') },
        size: 130,
        cell: ({ row: { original: budget } }) => {
          const ramping = budget.rampUp && isFuture(budget.rampUpUntil, now);
          return (
            <span data-testid="budget-used" className="flex flex-col text-sm whitespace-nowrap tabular-nums">
              <span>{t('budgets.usedHour', { used: budget.usedLastHour, max: rampedLimit(budget.limits.perHour, ramping) })}</span>
              <span>{t('budgets.usedDay', { used: budget.usedToday, max: rampedLimit(budget.limits.perDay, ramping) })}</span>
            </span>
          );
        },
      },
      {
        id: 'nextSlotAt',
        accessorKey: 'nextSlotAt',
        header,
        meta: { label: t('budgets.nextSlot') },
        size: 150,
        cell: ({ row }) => {
          const at = row.original.nextSlotAt;
          return at ? (
            <time dateTime={at} className="tabular-nums text-xs whitespace-nowrap">
              {formatDateTime(format, at)}
            </time>
          ) : (
            <StatusBadge tone="warn">{t('budgets.noSlot')}</StatusBadge>
          );
        },
      },
      {
        id: 'state',
        header,
        meta: { label: t('budgets.state') },
        size: 220,
        cell: ({ row: { original: budget } }) => <BudgetState budget={budget} now={now} />,
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: () => <span className="sr-only">{t('budgets.actions')}</span>,
              enableHiding: false,
              size: 150,
              cell: ({ row: { original: budget } }) => {
                const checked = pending?.budget.accountId === budget.accountId ? pending.on : budget.rampUp;
                return (
                  <span className="flex items-center justify-end gap-3 whitespace-nowrap">
                    <label className="flex items-center gap-2 text-xs" title={t('budgets.rampUp', { days: RAMP_UP_DAYS })}>
                      <Checkbox
                        checked={checked}
                        disabled={pending !== undefined}
                        aria-label={t('budgets.rampUpNamed', { handle: budget.handle })}
                        onCheckedChange={(on) => toggle({ budget, on })}
                      />
                      {t('budgets.rampUpShort')}
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      onClick={() => setEditing(budget)}
                      aria-label={t('edit.named', { handle: budget.handle })}
                      title={t('edit.action')}
                    >
                      <PencilIcon aria-hidden />
                    </Button>
                  </span>
                );
              },
            } satisfies ColumnDef<DataTableFeatures, OutreachBudget>,
          ]
        : []),
    ];
  }, [t, format, now, canManage, pending, toggle, summary]);

  const page = query.data;
  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_BUDGETS,
    columns,
    config: OUTREACH_BUDGETS_TABLE.config,
    getRowId: (budget) => budget.accountId,
  });

  let body;
  if (query.isError && !page) body = <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (page && page.total === 0 && !hasHubFilters(hubQuery))
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <GaugeIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('budgets.empty')}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  else
    body = <AppDataTable table={table} label={t('budgets.label')} toolbar={<TableToolbar table={table} />} loading={!page} empty={t('budgets.noneMatch')} />;

  return (
    <>
      {rampUp.error ? (
        <div className="mb-4">
          <ErrorAlert error={rampUp.error} />
        </div>
      ) : null}
      <Panel>
        {body}
      </Panel>
      {editing ? <EditLimitsDialog key={editing.accountId} ws={ws} budget={editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
