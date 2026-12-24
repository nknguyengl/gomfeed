'use client';

import { type ApiKey, type ApiKeyScope, API_KEYS_PER_MEMBER, type CreatedApiKey, CreateApiKeyInput, LEAD_MARKS_PER_DAY } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { CopyButton } from '@/components/app/copy-button';
import { ErrorAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Panel } from '@/components/app/panel';
import { QueryState } from '@/components/app/query-state';
import { RelativeTime } from '@/components/app/relative-time';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { createApiKey, revokeApiKey } from '@/data/hub/api-keys';
import { apiKeysQuery } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';

const GUIDE_HREF = '/docs/developers/ai-assistants';
const EXPIRY_DAYS = ['30', '90', '365', 'never'] as const;
type Expiry = (typeof EXPIRY_DAYS)[number];

const mcpUrl = () => `${window.location.origin}/api/mcp`;
const claudeCommand = (secret: string) => `claude mcp add --transport http gomfeed ${mcpUrl()} --header "Authorization: Bearer ${secret}"`;

/** A right a key may have beside reading, offered only to a member whose role has it too. */
function ScopeOption({ scope, checked, onChange }: { scope: Exclude<ApiKeyScope, 'read'>; checked: boolean; onChange: (checked: boolean) => void }) {
  const t = useTranslations('settings.apiKeys.scopes');
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-hint`} />
      <div className="flex flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">
          {t(`${scope}.label`)}
        </label>
        <span id={`${id}-hint`} className="text-muted-foreground text-sm">
          {t(`${scope}.hint`, { max: LEAD_MARKS_PER_DAY })}
        </span>
      </div>
    </div>
  );
}

function CreateKeyDialog({ ws, onClose, onCreated }: { ws: string; onClose: () => void; onCreated: (created: CreatedApiKey) => void }) {
  const t = useTranslations('settings.apiKeys');
  const tc = useTranslations('common');
  const tf = useTranslations('forms');
  const fetcher = useHubFetcher();
  const queryClient = useQueryClient();
  const mayDraft = useCan('draft:edit');
  const mayMark = useCan('draft:approve');
  const [name, setName] = useState('');
  const [nameMissing, setNameMissing] = useState(false);
  const [expiry, setExpiry] = useState<Expiry>('90');
  const [draft, setDraft] = useState(false);
  const [mark, setMark] = useState(false);
  // The answer holds the key: `reset` forgets it in the mutation cache as soon as it is handed over.
  const create = useMutation({ mutationFn: (input: CreateApiKeyInput) => createApiKey(fetcher, ws, input), gcTime: 0 });

  const submit = () => {
    const scopes: ApiKeyScope[] = ['read', ...(draft ? (['draft'] as const) : []), ...(mark ? (['mark'] as const) : [])];
    const input = CreateApiKeyInput.safeParse({ name, scopes, expiresInDays: expiry === 'never' ? null : Number(expiry) });
    setNameMissing(!input.success);
    if (!input.success) return;
    create.mutate(input.data, {
      onSuccess: (created) => {
        onCreated(created);
        create.reset();
        void queryClient.invalidateQueries({ queryKey: apiKeysQuery(fetcher, ws).queryKey });
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open || create.isPending ? undefined : onClose())}>
      <DialogContent showCloseButton={false}>
        <form
          className="contents"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!create.isPending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('create.title')}</DialogTitle>
            <DialogDescription>{t('create.description')}</DialogDescription>
          </DialogHeader>
          <FormField label={t('create.name')} description={t('create.nameHint')} error={nameMissing ? tf('required') : undefined}>
            {(control) => <Input {...control} value={name} maxLength={80} autoComplete="off" onChange={(event) => setName(event.target.value)} />}
          </FormField>
          <FormField label={t('create.expiry')}>
            {(control) => (
              <OptionSelect {...control} value={expiry} onValueChange={(value) => setExpiry(value as Expiry)} options={EXPIRY_DAYS.map((value) => ({ value, label: t(`expiry.${value}`) }))} />
            )}
          </FormField>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">{t('create.rights')}</legend>
            <p className="text-muted-foreground text-sm">{t('create.readAlways')}</p>
            {mayDraft ? <ScopeOption scope="draft" checked={draft} onChange={setDraft} /> : null}
            {mayMark ? <ScopeOption scope="mark" checked={mark} onChange={setMark} /> : null}
          </fieldset>
          <p className="bg-muted/40 rounded-lg border p-3 text-sm">{t('dataNotice')}</p>
          {create.error ? <ErrorAlert error={create.error} /> : null}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={create.isPending} />}>{tc('cancel')}</DialogClose>
            <Button type="submit" loading={create.isPending}>
              {t('create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Only Done closes it: the key cannot be shown again, so a stray click or Escape must not lose it. */
function CreatedKeyDialog({ created, onClose }: { created: CreatedApiKey; onClose: () => void }) {
  const t = useTranslations('settings.apiKeys.created');
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open, details) => {
        if (!open && details.reason !== 'escape-key') onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('title', { name: created.key.name })}</DialogTitle>
          <DialogDescription>{t('shownOnce')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <span className="text-muted-foreground text-sm">{t('key')}</span>
          <code className="bg-muted/40 rounded-lg border p-3 font-mono text-xs break-all" data-testid="api-key-secret">
            {created.secret}
          </code>
          <span className="text-muted-foreground text-sm">{t('command')}</span>
          <code className="bg-muted/40 rounded-lg border p-3 font-mono text-xs break-all" data-testid="api-key-command">
            {claudeCommand(created.secret)}
          </code>
        </div>
        <DialogFooter>
          <CopyButton text={created.secret} label={t('copyKey')} />
          <CopyButton text={claudeCommand(created.secret)} label={t('copyCommand')} />
          <Button type="button" onClick={onClose}>
            {t('done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevokeKeyDialog({ ws, apiKey, onClose }: { ws: string; apiKey: ApiKey; onClose: () => void }) {
  const t = useTranslations('settings.apiKeys.revoke');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => revokeApiKey(fetcher, ws, apiKey.id),
    onSuccess: async () => {
      toast(t('done', { name: apiKey.name }));
      onClose();
      await queryClient.invalidateQueries({ queryKey: apiKeysQuery(fetcher, ws).queryKey });
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('title')}
      description={t(apiKey.mine ? 'description' : 'descriptionOther', { name: apiKey.name, member: apiKey.memberName })}
      confirmLabel={t('action')}
      danger
      pending={revoke.isPending}
      error={revoke.error ? describe(revoke.error) : null}
      errorDetails={errorDetailsOf(revoke.error)}
      onConfirm={() => revoke.mutate()}
    />
  );
}

function KeysTable({ keys, everyone, onRevoke }: { keys: readonly ApiKey[]; everyone: boolean; onRevoke: (key: ApiKey) => void }) {
  const t = useTranslations('settings.apiKeys');
  const format = useFormatter();
  const now = useNow();
  return (
    <Panel>
      <Table aria-label={t('table.label')}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('table.name')}</TableHead>
            <TableHead>{t('table.rights')}</TableHead>
            {everyone ? <TableHead>{t('table.member')}</TableHead> : null}
            <TableHead>{t('table.lastUsed')}</TableHead>
            <TableHead>{t('table.expires')}</TableHead>
            <TableHead>
              <span className="sr-only">{t('table.actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((key) => (
            <TableRow key={key.id}>
              <TableCell>
                <b className="block font-semibold">{key.name}</b>
                <code className="text-muted-foreground font-mono text-xs">{key.hint}…</code>
              </TableCell>
              <TableCell>{key.scopes.map((scope) => t(`scopes.${scope}.short`)).join(', ')}</TableCell>
              {everyone ? <TableCell>{key.mine ? t('table.you') : key.memberName}</TableCell> : null}
              <TableCell>{key.lastUsedAt ? <RelativeTime at={key.lastUsedAt} now={now} /> : <span className="text-muted-foreground">{t('table.never')}</span>}</TableCell>
              <TableCell>
                {key.expiresAt === null ? (
                  t('expiry.never')
                ) : Date.parse(key.expiresAt) <= now ? (
                  <span className="text-destructive">{t('table.expired')}</span>
                ) : (
                  <time dateTime={key.expiresAt}>{formatDateTime(format, key.expiresAt)}</time>
                )}
              </TableCell>
              <TableCell className="text-right">
                <Button type="button" variant="destructive" size="sm" onClick={() => onRevoke(key)} aria-label={t('revoke.named', { name: key.name })}>
                  {t('revoke.action')}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

/** The keys AI assistants read this workspace with: a member's own, and everyone's for `apiKey:manage`. */
export function ApiKeysSettings({ ws }: { ws: string }) {
  const t = useTranslations('settings.apiKeys');
  const query = useQuery(apiKeysQuery(useHubFetcher(), ws));
  const everyone = useCan('apiKey:manage');
  const now = useNow();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const working = query.data?.items.filter((key) => key.mine && (key.expiresAt === null || Date.parse(key.expiresAt) > now)).length ?? 0;
  const full = working >= API_KEYS_PER_MEMBER;
  return (
    <>
      <div className="flex flex-col gap-3">
        <p className="text-sm">{t('dataNotice')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={full} onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('create.open')}
          </Button>
          <a href={GUIDE_HREF} target="_blank" rel="noopener" className="text-link text-sm font-medium underline-offset-4 hover:underline">
            {t('guide')}
          </a>
        </div>
        {full ? <p className="text-muted-foreground text-sm">{t('full', { max: API_KEYS_PER_MEMBER })}</p> : null}
      </div>
      <QueryState query={query} errorTitle={t('loadFailed')}>
        {({ items }) =>
          items.length === 0 ? <p className="text-muted-foreground text-sm">{t('empty')}</p> : <KeysTable keys={items} everyone={everyone} onRevoke={setRevoking} />
        }
      </QueryState>
      {creating ? (
        <CreateKeyDialog
          ws={ws}
          onClose={() => setCreating(false)}
          onCreated={(answer) => {
            setCreating(false);
            setCreated(answer);
          }}
        />
      ) : null}
      {created ? <CreatedKeyDialog created={created} onClose={() => setCreated(null)} /> : null}
      {revoking ? <RevokeKeyDialog key={revoking.id} ws={ws} apiKey={revoking} onClose={() => setRevoking(null)} /> : null}
    </>
  );
}
