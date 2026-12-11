'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import type { ErrorDetails } from '@/lib/describe-error';

import { FormAlert } from './form-alert';

export interface ConfirmDialogProps {
  open: boolean;
  /** Called with false on Cancel, Escape or a click outside; never while the action runs. */
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  onConfirm: () => void;
  /** A destructive action: the confirm button takes the danger style. */
  danger?: boolean;
  pending?: boolean;
  /** Another action inside the dialog runs: nothing leaves or confirms, but the confirm button does not spin. */
  busy?: boolean;
  /** The confirm button stays off until the action's fields are right (pressing Enter does nothing either). */
  confirmDisabled?: boolean;
  /** Why the action failed, shown above the buttons; the dialog stays open. */
  error?: string | null;
  /** The failure's code and raw message (`errorDetailsOf`), folded under the error's "Details". */
  errorDetails?: ErrorDetails | undefined;
  /** Fields of the action, such as a reason, between the description and the buttons. */
  children?: ReactNode;
}

/**
 * Asks before an action that cannot be undone or that others will see. The caller closes it once
 * the action succeeds; a failure stays inside the dialog.
 */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, onConfirm, danger, pending, busy, confirmDisabled, error, errorDetails, children }: ConfirmDialogProps) {
  const t = useTranslations('common');
  const locked = pending || busy;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!locked) onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        {/* A form, so Enter in one of the action's fields confirms like the button does. */}
        <form
          className="contents"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            // React carries a submit through the portal to any form the dialog was opened from.
            event.stopPropagation();
            if (!locked && !confirmDisabled) onConfirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {children}
          {error ? <FormAlert details={errorDetails}>{error}</FormAlert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={locked}>
              {t('cancel')}
            </AlertDialogCancel>
            <AlertDialogAction type="submit" variant={danger ? 'destructive' : 'default'} loading={pending} disabled={busy || confirmDisabled}>
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
