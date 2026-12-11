'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { INVITABLE_ROLES, InvitableRole, type Invitation, type Member, WORKSPACE_ROLES, type WorkspaceRole } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { MailIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { CopyButton } from '@/components/app/copy-button';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Panel } from '@/components/app/panel';
import { SearchInput } from '@/components/app/search-input';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import { invitationsTableQuery, meQuery, membersTableQuery, wsKey } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { invitationLink, orgApi } from '@/lib/auth-client';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useFormErrorMap } from '@/lib/form-errors';
import { useCan } from '@/lib/permissions';
import { INVITATIONS_TABLE, MEMBERS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

const InviteInput = z.object({ email: z.email().max(254), role: InvitableRole });
type InviteInput = z.infer<typeof InviteInput>;

/** better-auth keeps several roles as a comma list; the owner's row is never edited here. */
const isOwner = (role: string) => role.split(',').some((r) => r.trim() === 'owner');
const isInvitable = (role: string): role is InvitableRole => (INVITABLE_ROLES as readonly string[]).includes(role);

function useRoleName() {
  const t = useTranslations('shell.role');
  return (role: string) => (isInvitable(role) || role === 'owner' ? t(role as WorkspaceRole) : role);
}

function useRoleOptions() {
  const roleName = useRoleName();
  return INVITABLE_ROLES.map((role) => ({ value: role, label: roleName(role) }));
}

function RoleBadge({ role }: { role: string }) {
  const roleName = useRoleName();
  return <Badge variant="secondary">{roleName(role)}</Badge>;
}

function InviteForm({ ws }: { ws: string }) {
  const t = useTranslations('settings.members.invite');
  const qc = useQueryClient();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const roleOptions = useRoleOptions();
  const [link, setLink] = useState<string | null>(null);
  const { register, handleSubmit, formState, reset, control: formControl } = useForm<InviteInput>({
    resolver: zodResolver(InviteInput, { error: errorMap }),
    defaultValues: { email: '', role: 'viewer' },
  });
  const invite = useMutation({
    // The workspace travels with the call, so the invitation list read again is the one it went to.
    mutationFn: ({ ws, input }: { ws: string; input: InviteInput }) => orgApi(ws).inviteMember(input.email, input.role),
    onSuccess: async (invitation, { ws }) => {
      setLink(invitationLink(invitation.id));
      reset({ email: '', role: 'viewer' });
      await qc.invalidateQueries({ queryKey: wsKey(ws, 'invitations') });
    },
  });

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-start gap-3"
          aria-label={t('label')}
          noValidate
          onSubmit={(e) => {
            setLink(null);
            void handleSubmit((input) => invite.mutate({ ws, input }))(e);
          }}
        >
          <FormField label={t('email')} error={formState.errors.email?.message} className="min-w-56 flex-1">
            {(control) => <Input type="email" autoComplete="off" {...control} {...register('email')} />}
          </FormField>
          <FormField label={t('role')} className="w-40">
            {(control) => (
              <Controller
                control={formControl}
                name="role"
                render={({ field }) => <OptionSelect id={control.id} className="w-full" value={field.value} onValueChange={field.onChange} options={roleOptions} />}
              />
            )}
          </FormField>
          <Button type="submit" className="mt-6" loading={invite.isPending}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('submit')}
          </Button>
        </form>
        {invite.error ? <ErrorAlert error={invite.error} /> : null}
        {link ? (
          <div className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-lg border p-3" data-testid="invite-link">
            <span className="text-muted-foreground text-sm">{t('linkHint')}</span>
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{link}</code>
            <CopyButton text={link} label={t('copyLink')} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function RoleSelect({ ws, member }: { ws: string; member: Member }) {
  const t = useTranslations('settings.members');
  const qc = useQueryClient();
  const describe = useDescribeError();
  const roleOptions = useRoleOptions();
  const roleName = useRoleName();
  const change = useMutation({
    mutationFn: ({ ws, role }: { ws: string; role: InvitableRole }) => orgApi(ws).updateMemberRole(member.id, role),
    onSuccess: (_data, { role }) => toast(t('roleChanged', { email: member.email, role: roleName(role) })),
    onSettled: (_data, _error, { ws }) => qc.invalidateQueries({ queryKey: wsKey(ws, 'members') }),
  });
  return (
    <span className="flex flex-col gap-1">
      <OptionSelect
        aria-label={t('table.roleOf', { email: member.email })}
        className="w-36"
        value={isInvitable(member.role) ? member.role : 'viewer'}
        disabled={change.isPending}
        options={roleOptions}
        onValueChange={(role) => {
          if (role !== member.role) change.mutate({ ws, role });
        }}
      />
      {change.error ? <span className="text-destructive text-xs">{describe(change.error)}</span> : null}
    </span>
  );
}

const NO_MEMBERS: Member[] = [];
const NO_INVITATIONS: Invitation[] = [];

function useRoleFilterOptions() {
  const roleName = useRoleName();
  return WORKSPACE_ROLES.map((role) => ({ value: role, label: roleName(role) }));
}

function MembersTable({ ws }: { ws: string }) {
  const t = useTranslations('settings.members');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const roleFilterOptions = useRoleFilterOptions();
  const myUserId = useQuery(meQuery(fetcher)).data?.user.id ?? null;
  const canUpdate = useCan('member:update');
  const canRemove = useCan('member:delete');
  const { query: hubQuery, extras } = useHubTableQuery(MEMBERS_TABLE);
  const query = useQuery(membersTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  const [removing, setRemoving] = useState<Member | null>(null);
  const remove = useMutation({
    mutationFn: ({ ws, member }: { ws: string; member: Member }) => orgApi(ws).removeMember(member.id),
    onSuccess: (_data, { ws, member }) => {
      setRemoving(null);
      toast(t('remove.done', { email: member.email }));
      // A removed member also leaves the account grants and the lead assignees.
      for (const key of ['members', 'accounts', 'post-accounts']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
    },
  });

  const columns = useMemo<ColumnDef<DataTableFeatures, Member>[]>(() => {
    const header: ColumnDef<DataTableFeatures, Member>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    // The owner's row and the member's own row stay as they are: there is no ownership transfer or leaving yet.
    const editable = (member: Member) => !isOwner(member.role) && member.userId !== myUserId;
    return [
      {
        id: 'name',
        accessorFn: (member) => member.name || member.email,
        header,
        meta: { label: t('table.name') },
        size: 200,
        cell: ({ row: { original: member } }) => (
          <span className="block truncate">
            <b className="font-semibold">{member.name || member.email}</b>
            {member.userId === myUserId ? <span className="text-muted-foreground ml-1.5 text-xs">({t('table.you')})</span> : null}
          </span>
        ),
      },
      {
        id: 'email',
        accessorKey: 'email',
        header,
        meta: { label: t('table.email') },
        size: 240,
        cell: ({ row }) => <span className="block truncate">{row.original.email}</span>,
      },
      {
        id: 'role',
        accessorKey: 'role',
        header,
        meta: { label: t('table.role'), options: roleFilterOptions },
        size: 170,
        cell: ({ row: { original: member } }) => (canUpdate && editable(member) ? <RoleSelect ws={ws} member={member} /> : <RoleBadge role={member.role} />),
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header,
        meta: { label: t('table.joined') },
        size: 150,
        cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(format, row.original.createdAt)}</span>,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('table.actions')}</span>,
        enableHiding: false,
        size: 100,
        cell: ({ row: { original: member } }) =>
          canRemove && editable(member) ? (
            <span className="flex justify-end">
              <Button type="button" variant="destructive" size="sm" onClick={() => setRemoving(member)} aria-label={t('remove.named', { email: member.email })}>
                <Trash2Icon data-icon="inline-start" aria-hidden />
                {t('remove.action')}
              </Button>
            </span>
          ) : null,
      },
    ];
  }, [t, format, ws, myUserId, canUpdate, canRemove, roleFilterOptions]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_MEMBERS,
    columns,
    config: MEMBERS_TABLE.config,
    getRowId: (member) => member.id,
  });

  return (
    <>
      <Panel>
        {query.isError && !page ? (
          <ErrorState message={t('loadFailed')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <AppDataTable
            table={table}
            label={t('table.label')}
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
            loading={!page}
            empty={hasHubFilters(hubQuery) ? t('noneMatch') : undefined}
          />
        )}
      </Panel>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (open) return;
          setRemoving(null);
          remove.reset();
        }}
        title={t('remove.title')}
        description={t('remove.description', { email: removing?.email ?? '' })}
        confirmLabel={t('remove.action')}
        danger
        pending={remove.isPending}
        error={remove.error ? describe(remove.error) : null} errorDetails={errorDetailsOf(remove.error)}
        onConfirm={() => {
          if (removing) remove.mutate({ ws, member: removing });
        }}
      />
    </>
  );
}

function InvitationsTable({ ws }: { ws: string }) {
  const t = useTranslations('settings.members');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const roleFilterOptions = useRoleFilterOptions();
  const canCancel = useCan('invitation:cancel');
  const { query: hubQuery } = useHubTableQuery(INVITATIONS_TABLE);
  const query = useQuery(invitationsTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  const cancel = useMutation({
    mutationFn: ({ ws, invitation }: { ws: string; invitation: Invitation }) => orgApi(ws).cancelInvitation(invitation.id),
    onSuccess: (_data, { invitation }) => toast(t('invitations.cancelled', { email: invitation.email })),
    onSettled: (_data, _error, { ws }) => qc.invalidateQueries({ queryKey: wsKey(ws, 'invitations') }),
  });
  const cancelling = cancel.isPending;
  // Only the row whose cancel is running shows the spinner; the other rows wait disabled.
  const cancellingId = cancelling ? cancel.variables?.invitation.id : undefined;
  const cancelNow = cancel.mutate;

  const columns = useMemo<ColumnDef<DataTableFeatures, Invitation>[]>(() => {
    const header: ColumnDef<DataTableFeatures, Invitation>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      {
        id: 'email',
        accessorKey: 'email',
        header,
        meta: { label: t('table.email') },
        size: 260,
        cell: ({ row }) => <span className="block truncate">{row.original.email}</span>,
      },
      {
        id: 'role',
        accessorKey: 'role',
        header,
        meta: { label: t('table.role'), options: roleFilterOptions },
        size: 140,
        cell: ({ row }) => (row.original.role ? <RoleBadge role={row.original.role} /> : <span className="text-muted-foreground">—</span>),
      },
      {
        id: 'expiresAt',
        accessorKey: 'expiresAt',
        header,
        meta: { label: t('invitations.expires') },
        size: 150,
        cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(format, row.original.expiresAt)}</span>,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('table.actions')}</span>,
        enableHiding: false,
        size: 230,
        cell: ({ row: { original: invitation } }) => (
          <span className="flex items-center justify-end gap-2 whitespace-nowrap">
            <CopyButton size="sm" text={() => invitationLink(invitation.id)} label={t('invite.copyLink')} />
            {canCancel ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={cancelling}
                loading={cancellingId === invitation.id}
                onClick={() => cancelNow({ ws, invitation })}
                aria-label={t('invitations.cancelNamed', { email: invitation.email })}
              >
                {t('invitations.cancel')}
              </Button>
            ) : null}
          </span>
        ),
      },
    ];
  }, [t, format, ws, canCancel, cancelling, cancellingId, cancelNow, roleFilterOptions]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_INVITATIONS,
    columns,
    config: INVITATIONS_TABLE.config,
    getRowId: (invitation) => invitation.id,
  });

  let body;
  if (query.isError && !page) body = <ErrorState message={t('invitations.loadFailed')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (page && page.total === 0 && !hasHubFilters(hubQuery))
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MailIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('invitations.empty')}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  else
    body = (
      <AppDataTable table={table} label={t('invitations.label')} toolbar={<TableToolbar table={table} />} loading={!page} empty={t('invitations.noneMatch')} />
    );

  return (
    <>
      {cancel.error ? <ErrorAlert error={cancel.error} /> : null}
      <Panel>{body}</Panel>
    </>
  );
}

/**
 * Members and pending invitations of the workspace: read from the hub a page at a time, changed
 * through better-auth with an explicit `organizationId`. Inviting and the invitation list need
 * `invitation:create`; without it the invitations are neither read nor built.
 */
export function MembersPanel({ ws }: { ws: string }) {
  const t = useTranslations('settings.members');
  const canInvite = useCan('invitation:create');

  return (
    <div className="flex flex-col gap-6">
      {canInvite ? <InviteForm ws={ws} /> : null}
      <MembersTable ws={ws} />
      {canInvite ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-h2 font-semibold tracking-tight">{t('invitations.title')}</h2>
          <InvitationsTable ws={ws} />
        </section>
      ) : null}
    </div>
  );
}
