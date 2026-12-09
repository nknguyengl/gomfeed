'use client';

import { useTranslations } from 'next-intl';

import { Skeleton } from '@/components/ui/skeleton';

/** A list being read: grey rows and a status line for screen readers. */
export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  const t = useTranslations('dataGrid');
  return (
    <div aria-busy="true" className="flex flex-col gap-2 p-4">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
