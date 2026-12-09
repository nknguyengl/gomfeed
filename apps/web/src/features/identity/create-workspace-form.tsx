'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { CreateWorkspaceInput } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { ArrowRightIcon, GlobeIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';

import { FormField } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useFormErrorMap } from '@/lib/form-errors';
import { browserTimeZone, TIME_ZONE_LIST_ID, TimeZoneOptions, timeZoneLabel } from '@/lib/time-zones';

/**
 * The first step of the setup frame: a name, and the device's time zone unless the member changes
 * it. Nothing is created here: the wizard keeps the values and creates the workspace when it saves
 * (better-auth creates the organization; the hub's hook provisions its settings, limits and keys).
 */
export function CreateWorkspaceForm({ value, onSubmit }: { value: CreateWorkspaceInput | null; onSubmit: (value: CreateWorkspaceInput) => void }) {
  const t = useTranslations('auth.workspaces');
  const errorMap = useFormErrorMap();
  const [changing, setChanging] = useState(false);
  const { register, handleSubmit, formState, getValues, setValue, watch } = useForm<CreateWorkspaceInput>({
    resolver: zodResolver(CreateWorkspaceInput, { error: errorMap }),
    // The browser's zone is unknown on the server; it is filled in once hydrated.
    defaultValues: value ?? { name: '', timezone: '' },
  });
  const { errors } = formState;
  const timezone = watch('timezone');
  // A refused zone shows its field, so the member sees what to fix.
  const zoneOpen = changing || Boolean(errors.timezone);
  useEffect(() => {
    if (!getValues('timezone')) setValue('timezone', browserTimeZone());
  }, [getValues, setValue]);

  return (
    <form onSubmit={(e) => void handleSubmit(onSubmit)(e)} noValidate>
      {/* One card as the later steps use, with the button at the field's edge rather than the column's. */}
      <Card className="max-w-155 gap-6 p-5">
        <FieldGroup>
          <FormField label={t('name')} error={errors.name?.message} description={t('nameHint')}>
            {(control) => <Input autoFocus {...control} {...register('name')} />}
          </FormField>
          {zoneOpen ? (
            <FormField label={t('timezone')} error={errors.timezone?.message}>
              {(control) => <Input list={TIME_ZONE_LIST_ID} {...control} {...register('timezone')} />}
            </FormField>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
              <span className="flex min-w-0 items-start gap-3">
                <GlobeIcon aria-hidden className="text-muted-foreground mt-0.5 size-4 flex-none" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium">{t('timezone')}</span>
                  <span className="text-muted-foreground text-sm break-words">{timezone ? t('timezoneAuto', { zone: timeZoneLabel(timezone) }) : null}</span>
                </span>
              </span>
              <Button type="button" variant="ghost" onClick={() => setChanging(true)}>
                {t('changeTimezone')}
              </Button>
            </div>
          )}
          <TimeZoneOptions />
        </FieldGroup>
        <div className="flex justify-end">
          <Button type="submit">
            {t('nameContinue')}
            <ArrowRightIcon data-icon="inline-end" aria-hidden />
          </Button>
        </div>
      </Card>
    </form>
  );
}
