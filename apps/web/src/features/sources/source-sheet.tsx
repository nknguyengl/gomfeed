'use client';

import { type Backend, type Channel, CHANNELS, type ParamSpec, type SocialAccount, type Source } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { type FormEvent, type ReactNode, useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Segmented } from '@/components/app/segmented';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useHubFetcher } from '@/data/data-source-context';
import { createSource, updateSource } from '@/data/hub/sources';
import { accountsQuery, sourcesKey, sourcesQuery } from '@/data/queries';
import { type ErrorDetails, errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useCan } from '@/lib/permissions';
import { sourcesSearchParams } from '@/lib/search-params';
import { sourceChip, sourceTarget, useChannelLabel, useChannelName, useSourceName } from '@/lib/source-display';

import { AgentSetupHint } from './agent-setup-hint';
import {
  accountsFor,
  backendsOf,
  buildSourcePatch,
  type DraftErrors,
  type DraftIssue,
  draftFor,
  EVERY_MAX,
  EVERY_MIN,
  editValuesOf,
  type EditValues,
  LABEL_MAX,
  MAX_ITEMS_MAX,
  memberActionsOf,
  paramsOf,
  type SourceDraft,
  validateDraft,
} from './source-form';

type Kind = `${Channel}:${string}`;

// Every read the catalog lets a member add, as one list, so the form follows the contracts.
const KIND_OPTIONS = CHANNELS.flatMap((channel) =>
  memberActionsOf(channel).map((action) => ({ value: `${channel}:${action}` as Kind, channel, action })),
);
const DEFAULT_KIND: Kind = 'reddit:subreddit';

/** The first kind a member adds that is read with an account, that way chosen. */
function accountDraft(): SourceDraft {
  const kind = KIND_OPTIONS.find((option) => backendsOf(...splitKind(option.value)).includes('account'))?.value ?? DEFAULT_KIND;
  const draft = draftFor(...splitKind(kind));
  return backendsOf(draft.channel, draft.action).includes('account') ? { ...draft, backend: 'account' } : draft;
}

function splitKind(kind: Kind): [Channel, string] {
  const [channel, action] = kind.split(':') as [Channel, string];
  return [channel, action];
}

const NO_ACCOUNT = '';

/** The words of a refused field; a choice names its options by their labels. */
function useIssueText() {
  const t = useTranslations('sources.form.errors');
  const optionLabel = useOptionLabel();
  return (issue: DraftIssue | undefined) => {
    if (!issue) return undefined;
    if ('options' in issue) return t(issue.key, { options: issue.options.map(optionLabel).join(', ') });
    return 'values' in issue ? t(issue.key, issue.values) : t(issue.key);
  };
}

/** The label of a catalog option, like `recent` or `for-you`; an option without one shows as it is. */
function useOptionLabel() {
  const t = useTranslations('sources.form.option');
  return (value: string) => (t.has(value as 'recent') ? t(value as 'recent') : value);
}

/** The label of a catalog param: the X `type` is its timeline, any other `type` an order. */
function useParamLabel() {
  const t = useTranslations('sources.form.param');
  return (channel: Channel, param: ParamSpec) => {
    if (param.name === 'type') return channel === 'x' ? t('timeline') : t('order');
    return t.has(param.name as 'q') ? t(param.name as 'q') : param.label;
  };
}

/** The account that reads a source read with one: only accounts of its platform; without one, what is still missing to get one. */
function AccountField({ ws, channel, accounts, value, error, onChange }: { ws: string; channel: Channel; accounts: readonly SocialAccount[]; value: string; error?: string; onChange: (id: string) => void }) {
  const t = useTranslations('sources.form');
  const choices = accountsFor(accounts, channel);
  const channelName = useChannelName();
  return (
    <div className="flex flex-col gap-2">
    <FormField label={t('account')} error={error}>
      {(control) => (
        <OptionSelect
          id={control.id}
          className="w-full"
          value={value}
          onValueChange={onChange}
          options={[
            { value: NO_ACCOUNT, label: choices.length === 0 ? t('noAccount', { channel: channelName(channel) }) : t('chooseAccount') },
            ...choices.map((a) => ({ value: a.id, label: a.assignment ? a.handle : t('unassigned', { handle: a.handle }) })),
          ]}
        />
      )}
    </FormField>
      {choices.length === 0 ? (
        <div className="text-muted-foreground text-sm">
          <AgentSetupHint ws={ws} channel={channel} />
        </div>
      ) : null}
    </div>
  );
}

/** Every, max items and label: the fields a source keeps when its read is fixed. */
function ScheduleFields({ values, errors, onChange }: { values: Pick<SourceDraft, 'everyMinutes' | 'maxItems' | 'label'>; errors: DraftErrors; onChange: (patch: Partial<EditValues>) => void }) {
  const t = useTranslations('sources.form');
  const issue = useIssueText();
  return (
    <>
      <FormField label={t('every')} error={issue(errors.everyMinutes)} description={t('everyHint', { min: EVERY_MIN, max: EVERY_MAX })}>
        {(control) => <Input {...control} inputMode="numeric" value={values.everyMinutes} onChange={(e) => onChange({ everyMinutes: e.target.value })} />}
      </FormField>
      <FormField label={t('maxItems')} error={issue(errors.maxItems)} description={t('maxItemsHint', { max: MAX_ITEMS_MAX })}>
        {(control) => <Input {...control} inputMode="numeric" value={values.maxItems} onChange={(e) => onChange({ maxItems: e.target.value })} />}
      </FormField>
      <FormField
        label={
          <>
            {t('label')} <span className="text-muted-foreground font-normal">{t('optional')}</span>
          </>
        }
        error={issue(errors.label)}
      >
        {(control) => (
          <Input {...control} value={values.label} onChange={(e) => onChange({ label: e.target.value })} placeholder={t('labelPlaceholder')} autoComplete="off" maxLength={LABEL_MAX + 20} />
        )}
      </FormField>
    </>
  );
}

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

/** The add form, built from the channel catalog: kind → params → how it is read → account, then the schedule. */
function AddSourceForm({ ws, via, accounts, onDone }: { ws: string; via: 'account' | null; accounts: readonly SocialAccount[]; onDone: () => void }) {
  const t = useTranslations('sources');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const issue = useIssueText();
  const sourceName = useSourceName();
  const paramLabel = useParamLabel();
  const optionLabel = useOptionLabel();
  const [draft, setDraft] = useState<SourceDraft>(() => (via === 'account' ? accountDraft() : draftFor(...splitKind(DEFAULT_KIND))));
  const [errors, setErrors] = useState<DraftErrors>({});
  const create = useMutation({
    mutationFn: (input: Parameters<typeof createSource>[2]) => createSource(fetcher, ws, input),
    onSuccess: (_created, input) => {
      toast(t('add.added', { name: sourceName({ ...input, label: input.label ?? null }) }));
      void qc.invalidateQueries({ queryKey: sourcesKey(ws) }, { cancelRefetch: false });
      onDone();
    },
  });

  const update = (patch: Partial<SourceDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const keep = { everyMinutes: draft.everyMinutes, maxItems: draft.maxItems, label: draft.label };
  const backends = backendsOf(draft.channel, draft.action);
  const kindLabel = useChannelLabel();
  const kindOptions = KIND_OPTIONS.map(({ value, channel, action }) => ({ value, label: kindLabel({ channel, action }) }));
  const submit = () => {
    const result = validateDraft(draft, accounts);
    setErrors(result.ok ? {} : result.errors);
    if (result.ok) create.mutate(result.input);
  };

  return (
    <SheetForm onSubmit={submit} error={create.error ? describe(create.error) : null} errorDetails={errorDetailsOf(create.error)} submitLabel={t('add.submit')} pending={create.isPending}>
      <FormField label={t('add.kind')} error={issue(errors.action)}>
        {(control) => (
          <OptionSelect
            id={control.id}
            options={kindOptions}
            value={`${draft.channel}:${draft.action}` as Kind}
            onValueChange={(kind) => {
              setDraft(draftFor(...splitKind(kind), keep));
              setErrors({});
            }}
            className="w-full"
          />
        )}
      </FormField>
      {paramsOf(draft.channel, draft.action).map((param) => (
        <FormField key={param.name} label={paramLabel(draft.channel, param)} error={issue(errors[`param.${param.name}`])}>
          {(control) =>
            param.type === 'enum' ? (
              <OptionSelect
                id={control.id}
                options={(param.options ?? []).map((value) => ({ value, label: optionLabel(value) }))}
                value={draft.params[param.name] ?? ''}
                onValueChange={(value) => update({ params: { ...draft.params, [param.name]: value } })}
                className="w-full"
              />
            ) : (
              <Input
                {...control}
                value={draft.params[param.name] ?? ''}
                onChange={(e) => update({ params: { ...draft.params, [param.name]: e.target.value } })}
                placeholder={t.has(`add.targetPlaceholder.${param.name}` as 'add.targetPlaceholder.q') ? t(`add.targetPlaceholder.${param.name}` as 'add.targetPlaceholder.q') : undefined}
                autoComplete="off"
              />
            )
          }
        </FormField>
      ))}
      {/* Asked only where the kind can be read both ways. */}
      {backends.length > 1 ? (
        <Field data-invalid={errors.backend ? true : undefined}>
          <FieldTitle>{t('add.reads')}</FieldTitle>
          <Segmented<Backend>
            aria-label={t('add.reads')}
            options={backends.map((value) => ({ value, label: t(`reads.${value}`), description: t(`add.readsHint.${value}`) }))}
            value={draft.backend}
            onValueChange={(backend) => update({ backend, socialAccountId: NO_ACCOUNT })}
          />
        </Field>
      ) : null}
      {draft.backend === 'account' ? (
        <AccountField
          ws={ws}
          channel={draft.channel}
          accounts={accounts}
          value={draft.socialAccountId}
          error={issue(errors.socialAccountId)}
          onChange={(socialAccountId) => update({ socialAccountId })}
        />
      ) : null}
      <ScheduleFields values={draft} errors={errors} onChange={update} />
    </SheetForm>
  );
}

/** The edit form: the read itself is fixed, the schedule, label and account change. */
function EditSourceForm({ ws, source, accounts, onDone }: { ws: string; source: Source; accounts: readonly SocialAccount[]; onDone: () => void }) {
  const t = useTranslations('sources');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const issue = useIssueText();
  const sourceName = useSourceName();
  const [values, setValues] = useState<EditValues>(() => editValuesOf(source));
  const [errors, setErrors] = useState<DraftErrors>({});
  const save = useMutation({
    mutationFn: (patch: Parameters<typeof updateSource>[3]) => updateSource(fetcher, ws, source.id, patch),
    onSuccess: () => {
      toast(t('edit.saved', { name: sourceName({ ...source, label: values.label.trim() || null }) }));
      void qc.invalidateQueries({ queryKey: sourcesKey(ws) }, { cancelRefetch: false });
      onDone();
    },
  });
  const result = buildSourcePatch(source, values, accounts);
  const set = (patch: Partial<EditValues>) => setValues((v) => ({ ...v, ...patch }));
  const target = sourceTarget(source);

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
      <Field>
        <FieldTitle>{t('edit.reads')}</FieldTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ChannelChip {...sourceChip(source)} />
          {target ? <span className="text-muted-foreground font-mono text-xs">{target}</span> : null}
          <span className="text-muted-foreground text-xs">{t(`reads.${source.backend}`)}</span>
        </div>
        <p className="text-muted-foreground text-xs">{t('edit.fixed')}</p>
      </Field>
      {source.backend === 'account' ? (
        <AccountField ws={ws} channel={source.channel} accounts={accounts} value={values.socialAccountId} error={issue(errors.socialAccountId)} onChange={(socialAccountId) => set({ socialAccountId })} />
      ) : null}
      <ScheduleFields values={values} errors={errors} onChange={set} />
    </SheetForm>
  );
}

/**
 * The source drawer: `?new=true` adds a source, `?edit=<id>` edits one. Each is a history entry, so
 * Back closes it. Only a member who can manage sources gets it, and only for a source the
 * workspace added: one the system assigned is not edited.
 */
export function SourceSheet({ ws }: { ws: string }) {
  const t = useTranslations();
  const fetcher = useHubFetcher();
  const canManage = useCan('source:manage');
  const sourceName = useSourceName();
  const [{ new: adding, via, edit }, setParams] = useQueryStates(sourcesSearchParams);
  const sources = useQuery(sourcesQuery(fetcher, ws));
  const accounts = useQuery({ ...accountsQuery(fetcher, ws), enabled: canManage && (adding || edit !== null) });
  const editing = edit === null ? undefined : sources.data?.items.find((s) => s.id === edit);
  const open = canManage && (adding || editing !== undefined);
  const close = () => void setParams({ new: false, via: null, edit: null });
  const accountList = accounts.data?.items ?? [];

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : close())}>
      {/* The generated close button has an English label, so the sheet brings its own. */}
      <SheetContent showCloseButton={false} className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-(--drawer-w)">
        <SheetHeader className="border-b pr-12">
          <SheetTitle>{editing ? t('sources.edit.title') : t('sources.add.title')}</SheetTitle>
          <SheetDescription>{editing ? sourceName(editing) : t('sources.add.description')}</SheetDescription>
        </SheetHeader>
        <SheetClose render={<Button variant="ghost" size="icon" className="absolute top-3 right-3" aria-label={t('common.close')} />}>
          <XIcon aria-hidden />
        </SheetClose>
        {editing ? (
          <EditSourceForm key={editing.id} ws={ws} source={editing} accounts={accountList} onDone={close} />
        ) : open ? (
          <AddSourceForm ws={ws} via={via} accounts={accountList} onDone={close} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
