'use client';

import { LLM_TASKS, type LlmProvider, type LlmRouting, type LlmRoutingInput } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { QueryState } from '@/components/app/query-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useHubFetcher } from '@/data/data-source-context';
import { saveLlmRouting } from '@/data/hub/llm';
import { llmProvidersQuery, llmRoutingQuery } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';

import { AddProviderForm } from './llm-provider-forms';
import { ProvidersTable } from './llm-providers-table';

type Routes = LlmRoutingInput['routes'];

/** Model providers of the workspace and which one runs each task. Served only with `llm:manage`. */
export function LlmSettings({ ws }: { ws: string }) {
  const t = useTranslations('settings.llm');
  const fetcher = useHubFetcher();
  const providers = useQuery(llmProvidersQuery(fetcher, ws));
  const routing = useQuery(llmRoutingQuery(fetcher, ws));
  return (
    <QueryState query={providers} errorTitle={t('loadFailed')}>
      {(list) => (
        <div className="flex flex-col gap-8">
          <section className="flex flex-col gap-4" aria-labelledby="llm-providers-title">
            <h2 id="llm-providers-title" className="text-h2 font-semibold tracking-tight">
              {t('providers')}
            </h2>
            <AddProviderForm ws={ws} />
            <ProvidersTable ws={ws} />
          </section>
          <section className="flex flex-col gap-4" aria-labelledby="llm-routing-title">
            <h2 id="llm-routing-title" className="text-h2 font-semibold tracking-tight">
              {t('routing.title')}
            </h2>
            <p className="text-muted-foreground -mt-2 text-sm">{t('routing.description')}</p>
            <QueryState query={routing} errorTitle={t('loadFailed')}>
              {(saved) => <RoutingForm ws={ws} providers={list.items} routing={saved} />}
            </QueryState>
          </section>
        </div>
      )}
    </QueryState>
  );
}

function RoutingForm({ ws, providers, routing }: { ws: string; providers: LlmProvider[]; routing: LlmRouting }) {
  const t = useTranslations('settings.llm.routing');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  // Unsaved choices on top of the saved routing, which may change underneath (a provider deleted).
  const [edits, setEdits] = useState<Partial<Routes>>({});
  const routes = Object.fromEntries(LLM_TASKS.map((task) => [task, edits[task] !== undefined ? edits[task] : routing.routes[task]])) as Routes;
  const save = useMutation({
    mutationFn: ({ ws, input }: { ws: string; input: LlmRoutingInput }) => saveLlmRouting(fetcher, ws, input),
    onSuccess: (updated, { ws }) => {
      qc.setQueryData(llmRoutingQuery(fetcher, ws).queryKey, updated);
      setEdits({});
      toast(t('saved'));
    },
  });
  const dirty = LLM_TASKS.some((task) => routes[task] !== routing.routes[task]);
  const providerOptions = providers.map((p) => ({ value: p.id, label: `${p.name} (${p.model})` }));

  return (
    <Card>
      <CardContent>
        <form
          className="flex max-w-xl flex-col gap-4"
          aria-label={t('formLabel')}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ ws, input: { routes } });
          }}
        >
          {save.error ? <ErrorAlert error={save.error} /> : null}
          {LLM_TASKS.map((task) => {
            const value = routes[task];
            // A route may still name a deleted provider; it stays visible until changed.
            const known = value === null || providers.some((p) => p.id === value);
            const hubModel = routing.hubModels[task];
            const hubDefault = hubModel ? t('hubDefault', { model: hubModel }) : t('hubDefaultNone');
            return (
              <FormField key={task} label={t(`tasks.${task}`)}>
                {(control) => (
                  <OptionSelect
                    id={control.id}
                    className="w-full"
                    value={value ?? ''}
                    options={[{ value: '', label: hubDefault }, ...providerOptions, ...(!known && value ? [{ value, label: t('deletedProvider') }] : [])]}
                    onValueChange={(id) => setEdits((r) => ({ ...r, [task]: providers.some((p) => p.id === id) ? id : null }))}
                  />
                )}
              </FormField>
            );
          })}
          <div>
            <Button type="submit" disabled={!dirty} loading={save.isPending}>
              {t('save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
