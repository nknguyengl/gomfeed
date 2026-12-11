'use client';

import { type AccountAssignment, type CreateSocialAccountInput, defaultReadLimitsOf, SOCIAL_PLATFORMS, type SocialAccount, type SocialPlatform } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { type FormEvent, type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { ChannelChip } from '@/components/app/channel-chip';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { FieldGroup, FieldSeparator } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useHubFetcher } from '@/data/data-source-context';
import { createAccount, updateAccount } from '@/data/hub/accounts';
import { accountsQuery, agentsQuery, wsKey } from '@/data/queries';
import { type ErrorDetails, errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useCan } from '@/lib/permissions';
import { accountsSearchParams } from '@/lib/search-params';
import { platformName } from '@/lib/source-display';

import { assignmentOf, buildAccountPatch, type EditDraft, type EditErrors, TEXT_MAX } from './account-form';
import { AssignmentPicker } from './assignment-picker';
import { GrantsList } from './grants-list';
import { parseReadLimits, type ReadLimitsDraft, type ReadLimitsErrors, readLimitsDraftOf } from './read-limits';
import { ReadLimitsFields } from './read-limits-fields';

const PLATFORM_OPTIONS = SOCIAL_PLATFORMS.map((platform) => ({ value: platform, label: platformName(platform), icon: <BrandLogo name={platform} /> }));

/** `pending`: the save is running (the submit shows it and takes no second submit); `unchanged`: nothing to save. */
function SheetForm({ onSubmit, error, errorDetails, submitLabel, pending, unchanged = false, children }: { onSubmit: () => void; error: string | null; errorDetails?: ErrorDetails | undefined; submitLabel: string; pending: boolean; unchanged?: boolean; children: ReactNode }) {
  const tc = useTranslations('common');
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!pending) onSubmit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <FieldGroup className="flex-1 overflow-y-auto p-4">
        {error ? <FormAlert details={errorDetails}>{error}</FormAlert> : null}
        {children}
      </FieldGroup>
      <SheetFooter className="flex-row justify-end border-t">
        <SheetClose render={<Button type="button" variant="outline" />}>{tc('cancel')}</SheetClose>
        <Button type="submit" disabled={unchanged} loading={pending}>
          {submitLabel}
        </Button>
      </SheetFooter>
    </form>
  );
}

function LabelField({ value, error, onChange }: { value: string; error: string | undefined; onChange: (label: string) => void }) {
  const t = useTranslations('accounts.form');
  return (
    <FormField
      label={
        <>
          {t('label')} <span className="text-muted-foreground font-normal">{t('optional')}</span>
        </>
      }
      error={error}
    >
      {(control) => <Input {...control} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t('labelPlaceholder')} autoComplete="off" />}
    </FormField>
  );
}

interface CreateDraft {
  platform: SocialPlatform;
  handle: string;
  label: string;
  assignment: AccountAssignment | null;
  limits: ReadLimitsDraft;
}

type CreateErrors = ReadLimitsErrors & { handle?: 'required' | 'tooLong'; label?: 'tooLong' };

function checkCreate(draft: CreateDraft): { ok: true; input: CreateSocialAccountInput } | { ok: false; errors: CreateErrors } {
  const handle = draft.handle.trim();
  const label = draft.label.trim();
  const limits = parseReadLimits(draft.limits);
  const errors: CreateErrors = limits.ok ? {} : { ...limits.errors };
  if (!handle) errors.handle = 'required';
  else if (handle.length > TEXT_MAX) errors.handle = 'tooLong';
  if (label.length > TEXT_MAX) errors.label = 'tooLong';
  if (!limits.ok || errors.handle || errors.label) return { ok: false, errors };
  return {
    ok: true,
    input: { platform: draft.platform, handle, readLimits: limits.value, ...(label ? { label } : {}), ...(draft.assignment ? { assignment: draft.assignment } : {}) },
  };
}

/** The words of a refused text field. */
function useTextIssue() {
  const t = useTranslations('forms');
  return (issue: 'required' | 'tooLong' | undefined) => (issue === 'tooLong' ? t('tooLong', { max: TEXT_MAX }) : issue ? t(issue) : undefined);
}

/** Switching platform moves an untouched daily cap to the new platform's default (TikTok reads fewer times a day). */
function withPlatform(draft: CreateDraft, platform: SocialPlatform): CreateDraft {
  const untouched = draft.limits.dailyRunCap === String(defaultReadLimitsOf(draft.platform).dailyRunCap);
  const dailyRunCap = String(defaultReadLimitsOf(platform).dailyRunCap);
  return { ...draft, platform, limits: untouched ? { ...draft.limits, dailyRunCap } : draft.limits };
}

function CreateAccountForm({ ws, onDone }: { ws: string; onDone: () => void }) {
  const t = useTranslations('accounts');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const issue = useTextIssue();
  const agents = useQuery(agentsQuery(fetcher, ws));
  const [draft, setDraft] = useState<CreateDraft>(() => ({ platform: 'facebook', handle: '', label: '', assignment: null, limits: readLimitsDraftOf() }));
  const [errors, setErrors] = useState<CreateErrors>({});
  const create = useMutation({
    mutationFn: (input: CreateSocialAccountInput) => createAccount(fetcher, ws, input),
    onSuccess: (_created, input) => {
      toast(t('create.done', { handle: input.handle }));
      // Outreach budgets and the approval picker list the accounts too.
      for (const key of ['accounts', 'outreach', 'post-accounts']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
      onDone();
    },
  });
  const set = (patch: Partial<CreateDraft>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <SheetForm
      onSubmit={() => {
        const result = checkCreate(draft);
        setErrors(result.ok ? {} : result.errors);
        if (result.ok) create.mutate(result.input);
      }}
      error={create.error ? describe(create.error) : null} errorDetails={errorDetailsOf(create.error)}
      submitLabel={t('create.submit')}
      pending={create.isPending}
    >
      <FormField label={t('form.platform')}>
        {(control) => <OptionSelect id={control.id} className="w-full" value={draft.platform} onValueChange={(platform) => setDraft((d) => withPlatform(d, platform))} options={PLATFORM_OPTIONS} />}
      </FormField>
      <FormField label={t('form.handle')} error={issue(errors.handle)}>
        {(control) => <Input {...control} value={draft.handle} onChange={(e) => set({ handle: e.target.value })} autoComplete="off" />}
      </FormField>
      <LabelField value={draft.label} error={issue(errors.label)} onChange={(label) => set({ label })} />
      <AssignmentPicker agents={agents.data?.items ?? []} value={draft.assignment} onChange={(assignment) => set({ assignment })} />
      <ReadLimitsFields value={draft.limits} errors={errors} onChange={(limits) => set({ limits })} />
    </SheetForm>
  );
}

function EditAccountForm({ ws, account, onDone }: { ws: string; account: SocialAccount; onDone: () => void }) {
  const t = useTranslations('accounts');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const issue = useTextIssue();
  const agents = useQuery(agentsQuery(fetcher, ws));
  // The draft and what it is compared with are both taken when the sheet opens: a change another
  // member makes meanwhile is neither sent back nor undone.
  const [opened] = useState(account);
  const [draft, setDraft] = useState<EditDraft>(() => ({ label: opened.label ?? '', assignment: assignmentOf(opened), limits: readLimitsDraftOf(opened.readLimits) }));
  const [errors, setErrors] = useState<EditErrors>({});
  const save = useMutation({
    mutationFn: (patch: Parameters<typeof updateAccount>[3]) => updateAccount(fetcher, ws, account.id, patch),
    onSuccess: () => {
      toast(t('edit.done', { handle: account.handle }));
      for (const key of ['accounts', 'agent-jobs', 'outreach', 'post-accounts']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
      onDone();
    },
  });
  const result = buildAccountPatch(opened, draft);
  const set = (patch: Partial<EditDraft>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <SheetForm
      onSubmit={() => {
        setErrors(result.ok ? {} : result.errors);
        if (result.ok && result.patch) save.mutate(result.patch);
      }}
      error={save.error ? describe(save.error) : null} errorDetails={errorDetailsOf(save.error)}
      submitLabel={t('edit.submit')}
      pending={save.isPending}
      unchanged={result.ok && result.patch === null}
    >
      <LabelField value={draft.label} error={issue(errors.label)} onChange={(label) => set({ label })} />
      <AssignmentPicker agents={agents.data?.items ?? []} value={draft.assignment} onChange={(assignment) => set({ assignment })} />
      <p className="text-muted-foreground -mt-2 text-xs">{t('assignment.moveHint')}</p>
      <ReadLimitsFields value={draft.limits} errors={errors} onChange={(limits) => set({ limits })} />
      <FieldSeparator />
      <GrantsList ws={ws} account={account} />
    </SheetForm>
  );
}

/**
 * The account drawer: `?new=true` adds an account, `?account=<id>` edits one with who may post
 * with it. Each is a history entry, so Back closes it. Only a member who manages accounts gets it.
 */
export function AccountSheet({ ws }: { ws: string }) {
  const t = useTranslations();
  const fetcher = useHubFetcher();
  const canManage = useCan('socialAccount:manage');
  const [{ new: adding, account: editId }, setParams] = useQueryStates(accountsSearchParams);
  const accounts = useQuery(accountsQuery(fetcher, ws));
  const editing = editId === null ? undefined : accounts.data?.items.find((a) => a.id === editId);
  const open = canManage && (adding || editing !== undefined);
  const close = () => void setParams({ new: false, account: null });

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : close())}>
      {/* The generated close button has an English label, so the sheet brings its own. */}
      <SheetContent showCloseButton={false} className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-(--drawer-w)">
        <SheetHeader className="border-b pr-12">
          <SheetTitle>{editing ? t('accounts.edit.title') : t('accounts.create.title')}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {editing ? (
              <>
                <ChannelChip channel={editing.platform} />
                <span className="text-foreground font-medium">{editing.handle}</span>
              </>
            ) : (
              t('accounts.create.description')
            )}
          </SheetDescription>
        </SheetHeader>
        <SheetClose render={<Button variant="ghost" size="icon" className="absolute top-3 right-3" aria-label={t('common.close')} />}>
          <XIcon aria-hidden />
        </SheetClose>
        {editing ? <EditAccountForm key={editing.id} ws={ws} account={editing} onDone={close} /> : open ? <CreateAccountForm ws={ws} onDone={close} /> : null}
      </SheetContent>
    </Sheet>
  );
}
