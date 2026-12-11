'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { type FormEvent, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';

import { ErrorDetailsToggle } from './error-details';

/** What the hub tells about a stored secret; never the secret itself. */
export interface SecretStatus {
  configured: boolean;
  last4: string | null;
  updatedAt: string | null;
}

export interface SecretFieldProps {
  label: string;
  status: SecretStatus;
  /** Sends the new value to the hub; the field forgets it right after, success or not. */
  onSave: (value: string) => Promise<void>;
  disabled?: boolean;
}

/**
 * Write-only secret input (API keys, bot tokens). The value lives only in the uncontrolled DOM
 * input until submit; it is never put in React state, an attribute, or rendered back. The stored
 * secret is shown by its last four characters at most.
 */
export function SecretField({ label, status, onSave, disabled }: SecretFieldProps) {
  const t = useTranslations('forms.secret');
  const format = useFormatter();
  const describe = useDescribeError();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  // What the save threw, for its details; null for the field's own check.
  const [failure, setFailure] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const el = input.current;
    if (!el) return;
    const value = el.value;
    el.value = '';
    if (!value.trim()) {
      setError(t('empty'));
      return;
    }
    setError(null);
    setFailure(null);
    setSaving(true);
    try {
      await onSave(value);
    } catch (err) {
      setError(describe(err));
      setFailure(err);
    } finally {
      setSaving(false);
    }
  };

  const stored = status.configured ? (status.last4 ? t('setEndsIn', { last4: status.last4 }) : t('set')) : t('notSet');
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => void submit(event)} autoComplete="off">
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <div className="flex items-center gap-2">
          <Input
            id={id}
            ref={input}
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            placeholder={status.configured ? t('replacePlaceholder') : t('notSet')}
            disabled={disabled || saving}
            aria-invalid={error ? true : undefined}
          />
          <Button type="submit" disabled={disabled} loading={saving}>
            {status.configured ? t('replace') : t('save')}
          </Button>
        </div>
        <FieldDescription data-testid="secret-status" className="text-xs">
          {stored}
          {status.configured && status.updatedAt ? ` · ${t('updated', { at: formatDateTime(format, status.updatedAt) })}` : ''}
        </FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
        {error && failure ? <ErrorDetailsToggle details={errorDetailsOf(failure) ?? {}} /> : null}
      </Field>
    </form>
  );
}
