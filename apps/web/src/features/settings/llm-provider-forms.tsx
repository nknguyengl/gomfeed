'use client';

import { CreateLlmProviderInput, DEFAULT_ANTHROPIC_MODEL, LLM_PROVIDER_KINDS, type LlmProvider, type LlmProviderKind, UpdateLlmProviderInput } from '@gomfeed/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import { createLlmProvider, updateLlmProvider } from '@/data/hub/llm';
import { llmKey } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useFormErrorMap } from '@/lib/form-errors';

export const KIND_LABEL: Record<LlmProviderKind, string> = {
  ollama: 'Ollama',
  anthropic: 'Anthropic',
  openai_compatible: 'OpenAI-compatible',
};

const KIND_OPTIONS = LLM_PROVIDER_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }));

type ProviderField = 'name' | 'baseUrl' | 'model' | 'apiKey';
export type ProviderErrors = Partial<Record<ProviderField, string>>;

const isField = (key: PropertyKey | undefined): key is ProviderField => key === 'name' || key === 'baseUrl' || key === 'model' || key === 'apiKey';

/** First message per field of a refused provider input; one without a field goes on the name. */
export function providerErrors(issues: readonly { path: PropertyKey[]; message: string }[]): ProviderErrors {
  const errors: ProviderErrors = {};
  for (const issue of issues) {
    const field = issue.path[0];
    if (isField(field) && !errors[field]) errors[field] = issue.message;
  }
  if (Object.keys(errors).length === 0) errors.name = issues[0]?.message ?? '';
  return errors;
}

/** Providers and routing are one cache entry family: a change to one may change the other. */
export function useInvalidateLlm() {
  const qc = useQueryClient();
  return (ws: string) => qc.invalidateQueries({ queryKey: llmKey(ws) }, { cancelRefetch: false });
}

function useBaseUrlHint() {
  const t = useTranslations('settings.llm.form');
  return (kind: LlmProviderKind) => t('baseUrlHint', { example: kind === 'ollama' ? 'http://host:11434 → /api/chat' : 'https://host/v1 → /v1/chat/completions' });
}

export function AddProviderForm({ ws }: { ws: string }) {
  const t = useTranslations('settings.llm');
  const tf = useTranslations('forms');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const hint = useBaseUrlHint();
  const invalidate = useInvalidateLlm();
  const [kind, setKind] = useState<LlmProviderKind>('ollama');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [errors, setErrors] = useState<ProviderErrors>({});
  const [failure, setFailure] = useState<unknown>(null);
  // The key stays in the uncontrolled input until submit, never in React state.
  const keyInput = useRef<HTMLInputElement>(null);
  const create = useMutation({
    gcTime: 0,
    mutationFn: ({ ws, input }: { ws: string; input: CreateLlmProviderInput }) => createLlmProvider(fetcher, ws, input),
    onSuccess: async (created, { ws }) => {
      setName('');
      setBaseUrl('');
      setModel(kind === 'anthropic' ? DEFAULT_ANTHROPIC_MODEL : '');
      setErrors({});
      toast(t('added', { name: created.name }));
      await invalidate(ws);
    },
  });

  const changeKind = (next: LlmProviderKind) => {
    setKind(next);
    // Suggest the default Anthropic model, and drop it again when another kind is chosen.
    if (next === 'anthropic' && model.trim() === '') setModel(DEFAULT_ANTHROPIC_MODEL);
    else if (next !== 'anthropic' && model === DEFAULT_ANTHROPIC_MODEL) setModel('');
  };

  const submit = async () => {
    const el = keyInput.current;
    const apiKey = el?.value.trim() ?? '';
    if (el) el.value = '';
    const url = baseUrl.trim();
    const parsed = CreateLlmProviderInput.safeParse(
      { kind, name, baseUrl: kind === 'anthropic' || url === '' ? undefined : url, model, apiKey: apiKey === '' ? undefined : apiKey },
      { error: errorMap },
    );
    if (!parsed.success) {
      const found = providerErrors(parsed.error.issues);
      // The contract's own words for these two refusals are for developers.
      if (found.baseUrl && url === '') found.baseUrl = tf('required');
      if (found.apiKey && kind === 'anthropic' && apiKey === '') found.apiKey = t('form.anthropicKey');
      setErrors(found);
      return;
    }
    setErrors({});
    setFailure(null);
    try {
      await create.mutateAsync({ ws, input: parsed.data });
    } catch (error) {
      setFailure(error);
    } finally {
      // The mutation's variables hold the key: forget them whatever the outcome.
      create.reset();
    }
  };

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-start gap-3"
          aria-label={t('form.addLabel')}
          noValidate
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FormField label={t('form.kind')} className="w-44">
            {(control) => <OptionSelect id={control.id} className="w-full" value={kind} options={KIND_OPTIONS} onValueChange={changeKind} />}
          </FormField>
          <FormField label={t('form.name')} error={errors.name} className="min-w-40 flex-1">
            {(control) => <Input {...control} value={name} onChange={(e) => setName(e.target.value)} />}
          </FormField>
          {kind !== 'anthropic' ? (
            <FormField label={t('form.baseUrl')} error={errors.baseUrl} description={hint(kind)} className="min-w-56 flex-1">
              {(control) => (
                <Input
                  {...control}
                  type="url"
                  value={baseUrl}
                  placeholder={kind === 'ollama' ? 'http://ollama.internal:11434' : 'https://api.example.com/v1'}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              )}
            </FormField>
          ) : null}
          <FormField label={t('form.model')} error={errors.model} className="min-w-40 flex-1">
            {(control) => <Input {...control} value={model} onChange={(e) => setModel(e.target.value)} />}
          </FormField>
          <FormField label={kind === 'anthropic' ? t('form.apiKey') : t('form.apiKeyOptional')} error={errors.apiKey} className="min-w-40 flex-1">
            {(control) => <Input {...control} ref={keyInput} type="password" autoComplete="new-password" spellCheck={false} />}
          </FormField>
          <Button type="submit" className="mt-6" loading={create.isPending}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('form.add')}
          </Button>
        </form>
        {failure ? <ErrorAlert error={failure} /> : null}
      </CardContent>
    </Card>
  );
}

export function EditProviderDialog({ ws, provider, onClose }: { ws: string; provider: LlmProvider; onClose: () => void }) {
  const t = useTranslations('settings.llm');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const hint = useBaseUrlHint();
  const invalidate = useInvalidateLlm();
  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? '');
  const [model, setModel] = useState(provider.model);
  const update = useMutation({
    mutationFn: ({ ws, patch }: { ws: string; patch: UpdateLlmProviderInput }) => updateLlmProvider(fetcher, ws, provider.id, patch),
    onSuccess: async (_saved, { ws }) => {
      toast(t('edited', { name: provider.name }));
      onClose();
      await invalidate(ws);
    },
  });

  const raw: Record<string, string> = {};
  if (name.trim() !== provider.name) raw.name = name;
  if (provider.kind !== 'anthropic' && baseUrl.trim() !== (provider.baseUrl ?? '')) raw.baseUrl = baseUrl.trim();
  if (model.trim() !== provider.model) raw.model = model;
  const changed = Object.keys(raw).length > 0;
  const parsed = UpdateLlmProviderInput.safeParse(raw, { error: errorMap });
  const errors = changed && !parsed.success ? providerErrors(parsed.error.issues) : {};

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('editTitle', { name: provider.name })}
      description={t('editDescription')}
      confirmLabel={t('save')}
      pending={update.isPending}
      error={update.error ? describe(update.error) : null} errorDetails={errorDetailsOf(update.error)}
      onConfirm={() => {
        // Nothing changed closes the dialog; a refused field keeps it open with its message.
        if (!changed) onClose();
        else if (parsed.success) update.mutate({ ws, patch: parsed.data });
      }}
    >
      <div className="flex flex-col gap-4">
        <FormField label={t('form.name')} error={errors.name}>
          {(control) => <Input {...control} value={name} onChange={(e) => setName(e.target.value)} />}
        </FormField>
        {provider.kind !== 'anthropic' ? (
          <FormField label={t('form.baseUrl')} error={errors.baseUrl} description={hint(provider.kind)}>
            {(control) => <Input {...control} type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />}
          </FormField>
        ) : null}
        <FormField label={t('form.model')} error={errors.model}>
          {(control) => <Input {...control} value={model} onChange={(e) => setModel(e.target.value)} />}
        </FormField>
      </div>
    </ConfirmDialog>
  );
}
