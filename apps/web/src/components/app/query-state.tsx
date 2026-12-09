'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { errorCodeOf } from '@/data/hub/errors';
import { useDescribeError } from '@/lib/describe-error';

import { ErrorState } from './error-state';

export interface QueryStateProps<T> {
  query: UseQueryResult<T>;
  /** What failed to load, as the error's heading. */
  errorTitle: string;
  /** Stand-in while the first answer is on its way; a card-sized block by default. */
  skeleton?: ReactNode;
  children: (data: T) => ReactNode;
}

/** A read's data once it is there, a failed read with a retry, or a placeholder while it loads. */
export function QueryState<T>({ query, errorTitle, skeleton, children }: QueryStateProps<T>) {
  const describe = useDescribeError();
  if (query.data !== undefined) return children(query.data);
  if (query.isError)
    return <ErrorState title={errorTitle} message={describe(query.error)} code={errorCodeOf(query.error)} onRetry={() => void query.refetch()} />;
  return skeleton ?? <Skeleton className="h-40 w-full rounded-xl" />;
}
