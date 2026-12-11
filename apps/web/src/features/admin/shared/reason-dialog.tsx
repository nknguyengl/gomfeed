'use client';

import { SYSTEM_REASON_MAX } from '@gomfeed/contracts';
import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { FormField } from '@/components/app/form-field';
import { FieldGroup } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { HubError } from '@/data/hub/errors';
import { systemKey } from '@/data/queries';
import { errorDetailsOf } from '@/lib/describe-error';

import { useAdminDescribeError } from '../admin-error';

/** What every back-office write carries besides its own fields. */
export interface Confirmation {
  reason: string;
}

/** The shortest reason the hub keeps; the longest comes from the contract. */
export const SYSTEM_REASON_MIN = 3;

export interface ReasonDialogProps<T> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** What changes: the state before and after, or what the action touches. */
  description: ReactNode;
  confirmLabel: ReactNode;
  /** Sends the write; the reason is trimmed. */
  submit: (confirmation: Confirmation) => Promise<T>;
  /** Queries the write makes stale; the audit trail always is. */
  invalidate?: readonly QueryKey[];
  /** Runs once the hub answered; the dialog closes itself after. */
  onDone?: (result: T) => void;
  danger?: boolean;
  /** No action undoes this one: said in the dialog. */
  irreversible?: boolean;
  /** False for a write whose own field says why (an invite's note): no reason is asked. */
  withReason?: boolean;
  /** The action's own fields are not right yet. */
  confirmDisabled?: boolean;
  /** The action's own fields, above the reason. */
  children?: ReactNode;
}

/**
 * Asks a reason before a back-office write, then sends it once. A request that may have reached
 * the hub without an answer is never sent again: the dialog points at the audit trail.
 */
export function ReasonDialog<T>({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  submit,
  invalidate = [],
  onDone,
  danger,
  irreversible,
  withReason = true,
  confirmDisabled,
  children,
}: ReasonDialogProps<T>) {
  const t = useTranslations('admin.write');
  const describe = useAdminDescribeError();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');

  const reset = () => {
    setReason('');
    write.reset();
  };

  const refresh = () => Promise.all([...invalidate, systemKey('audit')].map((queryKey) => qc.invalidateQueries({ queryKey })));

  const write = useMutation({
    mutationFn: () => submit({ reason: reason.trim() }),
    onSuccess: async (result) => {
      onDone?.(result);
      reset();
      onOpenChange(false);
      await refresh();
    },
    onError: async (error) => {
      // The write may have landed: read again, so the screen behind shows it rather than invite a second try.
      if (unknownOutcome(error)) await refresh();
    },
  });

  const reasonLength = reason.trim().length;
  const reasonOk = !withReason || (reasonLength >= SYSTEM_REASON_MIN && reasonLength <= SYSTEM_REASON_MAX);
  // Once the outcome is unknown the button stays off: sending again could apply the change twice.
  const unknown = write.error !== null && unknownOutcome(write.error);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      danger={danger}
      pending={write.isPending}
      confirmDisabled={confirmDisabled || !reasonOk || unknown}
      error={write.error && !unknown ? describe(write.error) : null}
      errorDetails={errorDetailsOf(write.error)}
      onConfirm={() => write.mutate()}
    >
      <FieldGroup>
        {irreversible ? <p className="text-destructive text-sm font-medium">{t('irreversible')}</p> : null}
        {children}
        {withReason ? (
          <FormField label={t('reason')} description={t('reasonHint', { min: SYSTEM_REASON_MIN, max: SYSTEM_REASON_MAX })}>
            {(control) => <Textarea {...control} rows={2} maxLength={SYSTEM_REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </FormField>
        ) : null}
        {unknown ? (
          <p role="alert" className="text-sm">
            {t('unknownOutcome')}{' '}
            <Link href="/admin/audit" className="font-medium underline underline-offset-4">
              {t('openAudit')}
            </Link>
          </p>
        ) : null}
      </FieldGroup>
    </ConfirmDialog>
  );
}

/**
 * The hub may have applied the write: no answer, a server error the hub did not word itself (a
 * gateway that gave up waiting, as Cloudflare's 524 or the proxy's 500), or a success whose body
 * could not be read.
 */
function unknownOutcome(error: unknown): boolean {
  if (!(error instanceof HubError)) return true;
  // A 2xx whose body breaks the contract reaches here as an unanswered INTERNAL with its status.
  const succeeded = error.status >= 200 && error.status < 300;
  return !error.answered && (error.status === 0 || error.status >= 500 || succeeded);
}
