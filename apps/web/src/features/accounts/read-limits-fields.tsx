'use client';

import { MAX_DAILY_RUN_CAP } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { DAILY_RUN_CAP_MIN, formatHour, HOURS, type ReadLimitsDraft, type ReadLimitsErrors, wrapsMidnight } from './read-limits';

const HOUR_OPTIONS = HOURS.map((h) => ({ value: String(h), label: formatHour(h) }));

function HourSelect({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (h: number) => void }) {
  const id = useId();
  return (
    <span className="flex items-center gap-2">
      <Label htmlFor={id}>{label}</Label>
      <OptionSelect id={id} className="w-24" value={String(value)} disabled={disabled} onValueChange={(h) => onChange(Number(h))} options={HOUR_OPTIONS} />
    </span>
  );
}

export interface ReadLimitsFieldsProps {
  value: ReadLimitsDraft;
  onChange: (value: ReadLimitsDraft) => void;
  /** Shown once the user tried to submit, or as the edit form checks them live. */
  errors?: ReadLimitsErrors;
}

/** Daily run cap and active hours of a social account, in the workspace time zone. */
export function ReadLimitsFields({ value, onChange, errors = {} }: ReadLimitsFieldsProps) {
  const t = useTranslations('accounts.limits');
  const set = (patch: Partial<ReadLimitsDraft>) => onChange({ ...value, ...patch });
  const capError = errors.dailyRunCap ? t(`errors.${errors.dailyRunCap}`, { min: DAILY_RUN_CAP_MIN, max: MAX_DAILY_RUN_CAP }) : undefined;
  return (
    <>
      <FormField label={t('dailyRuns')} error={capError} className="max-w-48">
        {(control) => <Input {...control} inputMode="numeric" value={value.dailyRunCap} onChange={(e) => set({ dailyRunCap: e.target.value })} />}
      </FormField>
      <Field role="group" aria-label={t('activeHours')} data-invalid={errors.activeHours && !value.allDay ? true : undefined}>
        <FieldTitle>{t('activeHours')}</FieldTitle>
        <div className="flex flex-wrap items-center gap-3">
          <Label className="font-normal">
            <Checkbox checked={value.allDay} onCheckedChange={(allDay) => set({ allDay })} />
            {t('allDay')}
          </Label>
          <HourSelect label={t('from')} value={value.start} disabled={value.allDay} onChange={(start) => set({ start })} />
          <HourSelect label={t('until')} value={value.end} disabled={value.allDay} onChange={(end) => set({ end })} />
        </div>
        {errors.activeHours && !value.allDay ? <FieldError>{t(`errors.${errors.activeHours}`)}</FieldError> : null}
        {!value.allDay && wrapsMidnight([value.start, value.end]) ? (
          <FieldDescription data-testid="overnight-hint">{t('overnightHint', { start: formatHour(value.start), end: formatHour(value.end) })}</FieldDescription>
        ) : null}
        <FieldDescription>{t('hint')}</FieldDescription>
      </Field>
    </>
  );
}
