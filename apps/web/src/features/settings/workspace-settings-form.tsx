'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Timezone, WorkspaceName, type WorkspaceSettings, type WorkspaceSettingsPatch } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { QueryState } from '@/components/app/query-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import { updateWorkspaceSettings } from '@/data/hub/settings';
import { meQuery, settingsQuery } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useFormErrorMap } from '@/lib/form-errors';
import { useCan } from '@/lib/permissions';
import { TIME_ZONE_LIST_ID, TimeZoneOptions } from '@/lib/time-zones';

/** Same field rules as the hub's PATCH schema; the form always holds both fields. */
const SettingsForm = z.object({ name: WorkspaceName, timezone: Timezone });
type SettingsForm = z.infer<typeof SettingsForm>;

/** Name and time zone of the workspace; read only without `organization:update`. */
export function WorkspaceSettingsForm({ ws }: { ws: string }) {
  const t = useTranslations('settings.workspace');
  const query = useQuery(settingsQuery(useHubFetcher(), ws));
  return (
    <QueryState query={query} errorTitle={t('loadFailed')}>
      {(settings) => <SettingsFields ws={ws} settings={settings} />}
    </QueryState>
  );
}

function SettingsFields({ ws, settings }: { ws: string; settings: WorkspaceSettings }) {
  const t = useTranslations('settings.workspace');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const canEdit = useCan('organization:update');
  const qc = useQueryClient();
  const { register, handleSubmit, formState, reset } = useForm<SettingsForm>({
    resolver: zodResolver(SettingsForm, { error: errorMap }),
    values: { name: settings.name, timezone: settings.timezone },
  });
  const { errors } = formState;
  // The contract words a malformed or unknown zone in English; those two get the form's own words.
  const timezoneError =
    errors.timezone?.type === 'invalid_format' || errors.timezone?.type === 'custom' ? t('timezoneInvalid') : errors.timezone?.message;

  const save = useMutation({
    // The workspace travels with the call, so a result lands in the cache of the workspace it belongs to.
    mutationFn: ({ ws, patch }: { ws: string; patch: WorkspaceSettingsPatch }) => updateWorkspaceSettings(fetcher, ws, patch),
    onSuccess: async (updated, { ws }) => {
      qc.setQueryData(settingsQuery(fetcher, ws).queryKey, updated);
      reset({ name: updated.name, timezone: updated.timezone });
      toast(t('saved'));
      // The sidebar and the workspace switcher show the name from /api/me.
      await qc.invalidateQueries({ queryKey: meQuery(fetcher).queryKey });
    },
  });

  const onSubmit = handleSubmit((values) => {
    const patch: WorkspaceSettingsPatch = {};
    if (values.name !== settings.name) patch.name = values.name;
    if (values.timezone !== settings.timezone) patch.timezone = values.timezone;
    if (patch.name === undefined && patch.timezone === undefined) return;
    save.mutate({ ws, patch });
  });

  return (
    <Card>
      <CardContent>
        <form className="max-w-xl" onSubmit={(e) => void onSubmit(e)} noValidate aria-label={t('formLabel')}>
          <FieldGroup>
            {/* Field errors are not alerts: an alert here means the hub refused the save. */}
            {/* `defaultValue` puts the saved values in the server HTML; `values` only fills the form once it hydrated. */}
            {save.error ? <FormAlert>{describe(save.error)}</FormAlert> : null}
            <FormField label={t('name')} error={errors.name?.message}>
              {(control) => <Input {...control} readOnly={!canEdit} autoComplete="off" defaultValue={settings.name} {...register('name')} />}
            </FormField>
            <FormField label={t('timezone')} error={timezoneError}>
              {(control) => <Input {...control} readOnly={!canEdit} list={TIME_ZONE_LIST_ID} autoComplete="off" defaultValue={settings.timezone} {...register('timezone')} />}
            </FormField>
            <TimeZoneOptions />
            <p className="text-muted-foreground text-xs">
              {t.rich('meta', {
                slug: settings.slug,
                at: formatDateTime(format, settings.updatedAt),
                code: (chunks) => <code className="font-mono">{chunks}</code>,
              })}
            </p>
            {canEdit ? (
              <div>
                <Button type="submit" disabled={!formState.isDirty} loading={save.isPending}>
                  {t('save')}
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">{t('readOnly')}</p>
            )}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
