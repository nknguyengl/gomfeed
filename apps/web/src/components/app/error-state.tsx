'use client';

import { CircleAlertIcon, RotateCwIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';

export interface ErrorStateProps {
  /** The heading; "could not load" by default. */
  title?: string;
  /** What went wrong, in words the reader can act on. */
  message: string;
  /** The hub's error code, shown so a report can quote it. */
  code?: string;
  onRetry?: () => void;
  /** Another way out, such as a link home. */
  children?: ReactNode;
}

/** A load that failed: what happened, the error code, and a way to try again. */
export function ErrorState({ title, message, code, onRetry, children }: ErrorStateProps) {
  const t = useTranslations();
  return (
    <Alert variant="destructive">
      <CircleAlertIcon aria-hidden />
      <AlertTitle>{title ?? t('errors.title')}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>
          {message}
          {code ? <span className="font-mono text-xs"> {t('errors.code', { code })}</span> : null}
        </span>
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
