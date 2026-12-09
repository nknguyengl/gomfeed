import { getTranslations } from 'next-intl/server';

import { Skeleton } from '@/components/ui/skeleton';

/**
 * What a workspace screen shows while the server prepares it. Lead links sit outside this group
 * so their redirect or 404 is decided before anything streams and keeps its status code.
 */
export default async function WorkspaceLoading() {
  const t = await getTranslations('dataGrid');
  return (
    <div aria-busy="true" className="flex flex-col gap-5">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
