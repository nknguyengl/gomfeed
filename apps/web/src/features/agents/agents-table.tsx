'use client';

import { AgentStatus, type AgentSummary } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { BotIcon, ChevronDownIcon, KeyRoundIcon, PlayIcon, Trash2Icon, UnplugIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { OS_NAMES, useProfileName } from '@/lib/agent-display';
import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { FormAlert } from '@/components/app/form-alert';
import { Panel, PanelFoot } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { deleteAgent, endAgentRest, revokeAgent, rotateAgent } from '@/data/hub/agents';
import { isHubError } from '@/data/hub/errors';
import { agentsTableQuery, wsKey } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useCan } from '@/lib/permissions';
import { AGENTS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { cn } from '@/lib/utils';

import { AgentRestNote, AgentStatusBadge, AgentWritesBadge, restOf } from './agent-badges';
import { AgentCard, AgentVersion } from './agent-card';
import { AgentsPreview } from './agents-preview';

const NO_AGENTS: AgentSummary[] = [];

/**
 * The workspace's agents, newest first, a page at a time, with Rotate and Revoke for `agent:manage` folded under
 * "Advanced" (a seller rarely needs them), there too the end of a rest, and Delete once revoked. Revoking also cancels the agent's jobs and unassigns its accounts, deleting removes its
 * jobs, so those lists are read again.
 */
export function AgentsTable({ ws }: { ws: string }) {
  const t = useTranslations();
  const profileName = useProfileName();
  const now = useNow();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const canManage = useCan('agent:manage');
  const { query: hubQuery } = useHubTableQuery(AGENTS_TABLE);
  const query = useQuery(agentsTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  const [revoking, setRevoking] = useState<AgentSummary | null>(null);
  const [deleting, setDeleting] = useState<AgentSummary | null>(null);
  const [waking, setWaking] = useState<AgentSummary | null>(null);

  const revoke = useMutation({
    mutationFn: (agent: AgentSummary) => revokeAgent(fetcher, ws, agent.id),
    onSuccess: (_data, agent) => {
      setRevoking(null);
      toast(t('agents.revoke.done', { hostname: agent.hostname }));
      for (const key of ['agents', 'agent-jobs', 'accounts']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
    },
  });
  const remove = useMutation({
    mutationFn: (agent: AgentSummary) => deleteAgent(fetcher, ws, agent.id),
    onSuccess: (_data, agent) => {
      setDeleting(null);
      toast(t('agents.delete.done', { hostname: agent.hostname }));
      for (const key of ['agents', 'agent-jobs']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
    },
  });
  const wake = useMutation({
    mutationFn: (agent: AgentSummary) => endAgentRest(fetcher, ws, agent.id),
    onSuccess: (_data, agent) => {
      setWaking(null);
      toast(t('agents.rest.done', { hostname: agent.hostname }));
    },
    // Also after a conflict: the rest ended meanwhile, and the list shows it.
    onSettled: () => {
      for (const key of ['agents', 'accounts', 'outreach']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
    },
  });
  const rotate = useMutation({
    mutationFn: (agent: AgentSummary) => rotateAgent(fetcher, ws, agent.id),
    onSuccess: (_data, agent) => toast(t('agents.rotate.done', { hostname: agent.hostname })),
  });
  const minVersion = page?.minVersion ?? '';
  const rotating = rotate.isPending;
  // Only the row whose key is being rotated shows the spinner; the others wait disabled.
  const rotatingId = rotating ? rotate.variables?.id : undefined;
  const rotateAgentNow = rotate.mutate;

  // Row actions stay compact so rows stay dense; on a phone the small size is a full touch target.
  const actionsOf = useCallback(
    (agent: AgentSummary, className?: string) => {
      if (!canManage) return null;
      if (agent.status === 'revoked') {
        return (
          <span className={cn('flex items-center justify-end gap-2 whitespace-nowrap', className)}>
            <Button type="button" variant="destructive" size="sm" onClick={() => setDeleting(agent)} aria-label={t('agents.delete.named', { hostname: agent.hostname })}>
              <Trash2Icon data-icon="inline-start" aria-hidden />
              {t('agents.delete.action')}
            </Button>
          </span>
        );
      }
      return (
        <span className={cn('flex items-center justify-end gap-2 whitespace-nowrap', className)}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button type="button" variant="outline" size="sm" loading={agent.id === rotatingId} aria-label={t('agents.advanced.named', { hostname: agent.hostname })} />
              }
            >
              {t('agents.advanced.action')}
              <ChevronDownIcon data-icon="inline-end" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuGroup>
                {restOf(agent, now) ? (
                  <DropdownMenuItem onClick={() => setWaking(agent)}>
                    <PlayIcon aria-hidden />
                    {t('agents.rest.action')}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem disabled={rotating} onClick={() => rotateAgentNow(agent)}>
                  <KeyRoundIcon aria-hidden />
                  {t('agents.rotate.action')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" onClick={() => setRevoking(agent)}>
                  <UnplugIcon aria-hidden />
                  {t('agents.revoke.action')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      );
    },
    [t, now, canManage, rotating, rotatingId, rotateAgentNow],
  );

  const columns = useMemo<ColumnDef<DataTableFeatures, AgentSummary>[]>(() => {
    const header: ColumnDef<DataTableFeatures, AgentSummary>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      {
        id: 'hostname',
        accessorKey: 'hostname',
        header,
        meta: { label: t('agents.table.host') },
        size: 200,
        cell: ({ row: { original: agent } }) => (
          <span className="block truncate">
            <b className="font-semibold">{agent.hostname}</b> <span className="text-muted-foreground text-xs">{OS_NAMES[agent.os]}</span>
          </span>
        ),
      },
      {
        id: 'version',
        accessorKey: 'version',
        header,
        meta: { label: t('agents.table.version') },
        size: 130,
        cell: ({ row: { original: agent } }) => <AgentVersion agent={agent} minVersion={minVersion} />,
      },
      {
        id: 'owner',
        accessorFn: (agent) => agent.owner.name ?? t('agents.formerMember'),
        header,
        meta: { label: t('agents.table.owner') },
        size: 150,
        cell: ({ getValue }) => <span className="block truncate">{getValue<string>()}</span>,
      },
      {
        id: 'profiles',
        accessorFn: (agent) => agent.profiles.map(profileName).join(', '),
        header,
        meta: { label: t('agents.table.profiles') },
        size: 150,
        cell: ({ getValue }) => <span className="block truncate">{getValue<string>()}</span>,
      },
      {
        id: 'status',
        accessorKey: 'status',
        header,
        meta: { label: t('agents.table.status'), options: AgentStatus.options.map((value) => ({ value, label: t(`agents.status.${value}`) })) },
        size: 170,
        cell: ({ row: { original: agent } }) => (
          <span className="flex flex-col items-start gap-1">
            <AgentStatusBadge status={agent.status} />
            <AgentRestNote agent={agent} now={now} />
          </span>
        ),
      },
      {
        id: 'writes',
        accessorKey: 'writes',
        header,
        meta: {
          label: t('agents.table.writes'),
          options: [
            { value: 'true', label: t('agents.writes.on') },
            { value: 'false', label: t('agents.writes.off') },
          ],
          multiple: false,
        },
        size: 170,
        cell: ({ row: { original: agent } }) =>
          agent.status === 'revoked' ? <span className="text-muted-foreground">—</span> : <AgentWritesBadge writes={agent.writes} hostname={agent.hostname} />,
      },
      {
        id: 'lastSeenAt',
        accessorKey: 'lastSeenAt',
        header,
        meta: { label: t('agents.table.lastSeen') },
        size: 120,
        cell: ({ row }) => <RelativeTime at={row.original.lastSeenAt} now={now} />,
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header,
        meta: { label: t('agents.table.enrolled') },
        size: 120,
        cell: ({ row }) => <RelativeTime at={row.original.createdAt} now={now} />,
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: () => <span className="sr-only">{t('agents.table.actions')}</span>,
              enableHiding: false,
              size: 190,
              cell: ({ row: { original: agent } }) => actionsOf(agent),
            } satisfies ColumnDef<DataTableFeatures, AgentSummary>,
          ]
        : []),
    ];
  }, [t, now, minVersion, canManage, actionsOf, profileName]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_AGENTS,
    columns,
    config: AGENTS_TABLE.config,
    getRowId: (agent) => agent.id,
  });

  let body;
  if (query.isError && !page) body = <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (page && page.total === 0 && !hasHubFilters(hubQuery)) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BotIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('agents.empty.title')}</EmptyTitle>
          <EmptyDescription>{t('agents.empty.description')}</EmptyDescription>
        </EmptyHeader>
        <AgentsPreview />
      </Empty>
    );
  } else
    body = (
      <AppDataTable
        table={table}
        label={t('agents.table.label')}
        toolbar={<TableToolbar table={table} />}
        loading={!page}
        empty={t('agents.noneMatch')}
        renderMobileCard={(agent) => <AgentCard agent={agent} now={now} minVersion={minVersion} actions={actionsOf(agent, 'justify-start')} />}
      />
    );

  return (
    <>
      {rotate.error ? (
        <div className="mb-4">
          <FormAlert details={errorDetailsOf(rotate.error)}>{t('agents.rotate.failed', { hostname: rotate.variables?.hostname ?? '', error: describe(rotate.error) })}</FormAlert>
        </div>
      ) : null}
      <Panel>
        {body}
        {page ? (
          <PanelFoot>
            <p>{t('agents.minVersion', { minVersion: page.minVersion })}</p>
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (open) return;
          setRevoking(null);
          revoke.reset();
        }}
        title={t('agents.revoke.title')}
        description={t('agents.revoke.description', { hostname: revoking?.hostname ?? '' })}
        confirmLabel={t('agents.revoke.action')}
        danger
        pending={revoke.isPending}
        error={revoke.error ? describe(revoke.error) : null} errorDetails={errorDetailsOf(revoke.error)}
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking);
        }}
      />
      <ConfirmDialog
        open={waking !== null}
        onOpenChange={(open) => {
          if (open) return;
          setWaking(null);
          wake.reset();
        }}
        title={t('agents.rest.title')}
        description={t('agents.rest.description', { hostname: waking?.hostname ?? '' })}
        confirmLabel={t('agents.rest.action')}
        pending={wake.isPending}
        error={wake.error ? (isHubError(wake.error, 'CONFLICT') ? t('agents.rest.over') : describe(wake.error)) : null}
        errorDetails={errorDetailsOf(wake.error)}
        onConfirm={() => {
          if (waking) wake.mutate(waking);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (open) return;
          setDeleting(null);
          remove.reset();
        }}
        title={t('agents.delete.title')}
        description={t('agents.delete.description', { hostname: deleting?.hostname ?? '' })}
        confirmLabel={t('agents.delete.action')}
        danger
        pending={remove.isPending}
        error={remove.error ? (isHubError(remove.error, 'CONFLICT') ? t('agents.delete.busy') : describe(remove.error)) : null}
        errorDetails={errorDetailsOf(remove.error)}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting);
        }}
      />
    </>
  );
}
