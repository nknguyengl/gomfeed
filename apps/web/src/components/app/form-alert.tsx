'use client';

import { CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Alert, AlertDescription } from '@/components/reui/alert';
import { type ErrorDetails, errorDetailsOf, useDescribeError } from '@/lib/describe-error';

import { ErrorDetailsToggle } from './error-details';

/**
 * Why a form or an action did not go through, above its fields; announced when it appears. The
 * sentence is plain words; a code and the raw message go in `details`, folded under "Details".
 */
export function FormAlert({ children, details }: { children: ReactNode; details?: ErrorDetails | undefined }) {
  return (
    <Alert variant="destructive" role="alert">
      <CircleAlertIcon aria-hidden />
      <AlertDescription>
        <span>{children}</span>
        {details ? <ErrorDetailsToggle details={details} /> : null}
      </AlertDescription>
    </Alert>
  );
}

/** A thrown error as a form alert: its plain sentence, and its details folded underneath. */
export function ErrorAlert({ error }: { error: unknown }) {
  const describe = useDescribeError();
  return <FormAlert details={errorDetailsOf(error)}>{describe(error)}</FormAlert>;
}
