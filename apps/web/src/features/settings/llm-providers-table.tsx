'use client';

import { type ErrorCode, LLM_PROVIDER_KINDS, type LlmProvider, type LlmTestResult } from '@gomfeed/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { KeyRoundIcon, PlayIcon, Trash2Icon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { ErrorDetailsToggle } from '@/components/app/error-details';
import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { Panel } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { SecretField } from '@/components/app/secret-field';
import { StatusBadge } from '@/components/app/status-badge';
import { Button } from '@/components/ui/button';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { deleteLlmProvider, testLlmProvider, updateLlmProvider } from '@/data/hub/llm';
import { llmProvidersTableQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { LLM_PROVIDERS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { EditProviderDialog, KIND_LABEL, useInvalidateLlm } from './llm-provider-forms';

/** Sets, replaces or removes the key of a provider; the key is write-only. */
function KeyDialog({ ws, provider, onClose }: { ws: string; provider: LlmProvider; onClose: () => void }) {
  const t = useTranslations('settings.llm');
  const tc = useTranslations('common');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const invalidate = useInvalidateLlm();
  // The key rides in the mutation's variables: not kept once the call is over.
  const setKey = useMutation({
    gcTime: 0,
    mutationFn: ({ ws, apiKey }: { ws: string; apiKey: string | null }) => updateLlmProvider(fetcher, ws, provider.id, { apiKey }),
    onSuccess: async (_saved, { ws, apiKey }) => {
      toast(apiKey === null ? t('key.removed', { name: provider.name }) : t('key.saved', { name: provider.name }));
      await invalidate(ws);
    },
  });
  const [removeError, setRemoveError] = useState<unknown>(null);
  return (
    <Dialog open onOpenChange={(open) => (open || setKey.isPending ? undefined : onClose())}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('key.title', { name: provider.name })}</DialogTitle>
          <DialogDescription>{provider.kind === 'anthropic' ? t('key.anthropicHint') : t('key.description')}</DialogDescription>
        </DialogHeader>
        <SecretField
          label={t('form.apiKey')}
          status={{ configured: provider.hasKey, last4: provider.keyLast4, updatedAt: null }}
          disabled={setKey.isPending}
          onSave={async (apiKey) => {
            setRemoveError(null);
            try {
              await setKey.mutateAsync({ ws, apiKey });
            } finally {
              setKey.reset();
            }
          }}
        />
        {removeError ? <ErrorAlert error={removeError} /> : null}
        <DialogFooter>
          {provider.hasKey && provider.kind !== 'anthropic' ? (
            <Button
              type="button"
              variant="destructive"
              disabled={setKey.isPending}
              loading={setKey.isPending && setKey.variables?.apiKey === null}
              onClick={() => {
                setRemoveError(null);
                setKey.mutate({ ws, apiKey: null }, { onError: setRemoveError });
              }}
            >
              <Trash2Icon data-icon="inline-start" aria-hidden />
              {t('key.remove')}
            </Button>
          ) : null}
          <DialogClose render={<Button type="button" variant="outline" disabled={setKey.isPending} />}>{tc('close')}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteProviderDialog({ ws, provider, onClose }: { ws: string; provider: LlmProvider; onClose: () => void }) {
  const t = useTranslations('settings.llm');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const invalidate = useInvalidateLlm();
  const remove = useMutation({
    mutationFn: ({ ws }: { ws: string }) => deleteLlmProvider(fetcher, ws, provider.id),
    onSuccess: async (_data, { ws }) => {
      toast(t('delete.done', { name: provider.name }));
      onClose();
      await invalidate(ws);
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('delete.title')}
      description={t('delete.description', { name: provider.name })}
      confirmLabel={t('delete.action')}
      danger
      pending={remove.isPending}
      error={remove.error ? describe(remove.error) : null} errorDetails={errorDetailsOf(remove.error)}
      onConfirm={() => remove.mutate({ ws })}
    />
  );
}

/** The failures of a connection test with a sentence of their own; any other code gets the general one. */
const TEST_FAILURES = ['NEED_SETUP', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_BROKEN', 'BAD_INPUT'] as const;
type TestFailure = (typeof TEST_FAILURES)[number];
const isTestFailure = (code: ErrorCode): code is TestFailure => (TEST_FAILURES as readonly ErrorCode[]).includes(code);

/**
 * A connection test's outcome. A failure is a plain sentence by its code; the provider's own
 * answer is only under "Details", for whoever entered the key (it never repeats the key).
 */
function TestResultView({ result }: { result: LlmTestResult }) {
  const t = useTranslations('settings.llm.test');
  if (result.ok)
    return (
      <span data-testid="llm-test-result" className="inline-flex items-center gap-1.5">
        <StatusBadge tone="ok">{t('connected')}</StatusBadge>
        <span className="text-muted-foreground text-xs tabular-nums">{t('latency', { ms: result.latencyMs })}</span>
      </span>
    );
  return (
    <span data-testid="llm-test-result" className="text-destructive flex flex-col items-start gap-1 text-xs">
      <span>
        {t(`error.${result.errorCode && isTestFailure(result.errorCode) ? result.errorCode : 'other'}`)}{' '}
        <span className="text-muted-foreground tabular-nums">· {t('latency', { ms: result.latencyMs })}</span>
      </span>
      <ErrorDetailsToggle details={{ ...(result.errorCode ? { code: result.errorCode } : {}), ...(result.message ? { detail: result.message } : {}) }} />
    </span>
  );
}

function TestButton({ ws, provider }: { ws: string; provider: LlmProvider }) {
  const t = useTranslations('settings.llm.test');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const test = useMutation({ mutationFn: ({ ws }: { ws: string }) => testLlmProvider(fetcher, ws, provider.id) });
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" loading={test.isPending} onClick={() => test.mutate({ ws })} aria-label={t('named', { name: provider.name })}>
        <PlayIcon data-icon="inline-start" aria-hidden />
        {test.isPending ? t('running') : t('action')}
      </Button>
      {test.data ? <TestResultView result={test.data} /> : null}
      {test.error ? (
        <span className="text-destructive text-xs" role="alert">
          {describe(test.error)}
        </span>
      ) : null}
    </span>
  );
}

type OpenDialog = { kind: 'edit' | 'key' | 'delete'; id: string } | null;

const NO_PROVIDERS: LlmProvider[] = [];
const KIND_OPTIONS = LLM_PROVIDER_KINDS.map((value) => ({ value, label: KIND_LABEL[value] }));

/** The workspace's model providers, a page at a time, with their test, edit, key and delete actions. */
export function ProvidersTable({ ws }: { ws: string }) {
  const t = useTranslations('settings.llm');
  const te = useTranslations('errors');
  const now = useNow();
  const fetcher = useHubFetcher();
  const { query: hubQuery } = useHubTableQuery(LLM_PROVIDERS_TABLE);
  const query = useQuery(llmProvidersTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const columns = useMemo<ColumnDef<DataTableFeatures, LlmProvider>[]>(() => {
    const header: ColumnDef<DataTableFeatures, LlmProvider>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    return [
      {
        id: 'name',
        accessorKey: 'name',
        header,
        meta: { label: t('table.name') },
        size: 180,
        cell: ({ row }) => <b className="block truncate font-semibold">{row.original.name}</b>,
      },
      {
        id: 'kind',
        accessorKey: 'kind',
        header,
        meta: { label: t('table.kind'), options: KIND_OPTIONS },
        size: 150,
        cell: ({ row }) => <span className="whitespace-nowrap">{KIND_LABEL[row.original.kind]}</span>,
      },
      {
        id: 'baseUrl',
        accessorKey: 'baseUrl',
        header,
        meta: { label: t('table.endpoint') },
        size: 220,
        cell: ({ row }) => {
          const url = row.original.baseUrl;
          return url ? (
            <code className="block truncate font-mono text-xs" title={url}>
              {url}
            </code>
          ) : (
            <span className="text-muted-foreground">{t('table.anthropicApi')}</span>
          );
        },
      },
      {
        id: 'model',
        accessorKey: 'model',
        header,
        meta: { label: t('table.model') },
        size: 180,
        cell: ({ row }) => <code className="block truncate font-mono text-xs">{row.original.model}</code>,
      },
      {
        id: 'key',
        header,
        meta: { label: t('table.key') },
        size: 100,
        cell: ({ row: { original: p } }) => (
          <span className="tabular-nums" data-testid="llm-key">
            {p.hasKey ? (p.keyLast4 ? `••••${p.keyLast4}` : t('table.keySet')) : t('table.keyNone')}
          </span>
        ),
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header,
        meta: { label: t('table.created') },
        size: 110,
        cell: ({ row }) => <RelativeTime at={row.original.createdAt} now={now} />,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('table.actions')}</span>,
        enableHiding: false,
        size: 340,
        cell: ({ row: { original: p } }) => (
          <span className="flex flex-wrap items-center justify-end gap-2">
            <TestButton ws={ws} provider={p} />
            <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ kind: 'edit', id: p.id })} aria-label={t('editNamed', { name: p.name })}>
              {t('edit')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ kind: 'key', id: p.id })} aria-label={t('key.title', { name: p.name })}>
              <KeyRoundIcon data-icon="inline-start" aria-hidden />
              {t('key.action')}
            </Button>
            <Button type="button" variant="destructive" size="icon-sm" onClick={() => setDialog({ kind: 'delete', id: p.id })} aria-label={t('delete.named', { name: p.name })}>
              <Trash2Icon aria-hidden />
            </Button>
          </span>
        ),
      },
    ];
  }, [t, ws, now]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_PROVIDERS,
    columns,
    config: LLM_PROVIDERS_TABLE.config,
    getRowId: (provider) => provider.id,
  });
  const filtered = hasHubFilters(hubQuery);

  // The dialog reads the provider from the latest page, so a saved key shows while it is open.
  const current = dialog ? page?.items.find((p) => p.id === dialog.id) : undefined;
  const close = () => setDialog(null);
  let body;
  if (query.isError && !page) body = <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  // No provider at all: a sentence instead of an empty table, every task then runs on the hub's model.
  else if (page && page.total === 0 && !filtered) body = <p className="text-muted-foreground text-sm">{t('empty')}</p>;
  else
    body = (
      <Panel>
        <AppDataTable table={table} label={t('table.label')} toolbar={<TableToolbar table={table} />} loading={!page} empty={t('noneMatch')} />
      </Panel>
    );
  return (
    <>
      {body}
      {dialog?.kind === 'edit' && current ? <EditProviderDialog key={current.id} ws={ws} provider={current} onClose={close} /> : null}
      {dialog?.kind === 'key' && current ? <KeyDialog key={current.id} ws={ws} provider={current} onClose={close} /> : null}
      {dialog?.kind === 'delete' && current ? <DeleteProviderDialog key={current.id} ws={ws} provider={current} onClose={close} /> : null}
    </>
  );
}
