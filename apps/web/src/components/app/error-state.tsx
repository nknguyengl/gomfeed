'use client';

import { CircleAlertIcon, RotateCwIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import type { ErrorDetails } from '@/lib/describe-error';

import { ErrorDetailsToggle } from './error-details';

export interface ErrorStateProps {
  /** The heading; "could not load" by default. */
  title?: string;
  /** What went wrong, in words the reader can act on; never a code. */
  message: string;
  /** The code, status and raw message for a report (`errorDetailsOf`), folded under "Details". */
  details?: ErrorDetails | undefined;
  onRetry?: () => void;
  /** Another way out, such as a link home. */
  children?: ReactNode;
}

/** A load that failed: what happened, a way to try again, and the details for a report. */
export function ErrorState({ title, message, details, onRetry, children }: ErrorStateProps) {
  const t = useTranslations();
  return (
    <Alert variant="destructive">
      <CircleAlertIcon aria-hidden />
      <AlertTitle>{title ?? t('errors.title')}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{message}</span>
        {details ? <ErrorDetailsToggle details={details} /> : null}
        {onRetry || children ? (
          <div className="flex flex-wrap items-center gap-2">
            {onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                <RotateCwIcon data-icon="inline-start" aria-hidden />
                {t('common.retry')}
              </Button>
            ) : null}
            {children}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
