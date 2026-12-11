'use client';

import { useQuery } from '@tanstack/react-query';
import { ChevronDownIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { ErrorState } from '@/components/app/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useHubFetcher } from '@/data/data-source-context';
import { itemVersionsQuery } from '@/data/queries';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { errorDetailsOf } from '@/lib/describe-error';

function VersionsList({ ws, itemId }: { ws: string; itemId: string }) {
  const t = useTranslations();
  const format = useFormatter();
  const query = useQuery(itemVersionsQuery(useHubFetcher(), ws, itemId));
  if (query.isError) return <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  if (!query.data) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <span role="status" className="sr-only">
          {t('items.versions.loading')}
        </span>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    );
  }
  if (query.data.items.length === 0) return <p className="text-muted-foreground text-sm">{t('items.versions.none')}</p>;
  return (
    <ol className="flex list-decimal flex-col gap-3 ps-5">
      {query.data.items.map((version) => (
        <li key={version.seenAt} className="flex flex-col gap-1">
          <time dateTime={version.seenAt} className="text-muted-foreground text-xs tabular-nums">
            {formatDateTime(format, version.seenAt)}
          </time>
          <p className="text-sm leading-relaxed whitespace-pre-line">{version.text}</p>
        </li>
      ))}
    </ol>
  );
}

/** The texts an edited item had before, read the first time they are opened and kept while the item stays picked. */
export function ItemVersions({ ws, itemId, nativeId, count }: { ws: string; itemId: string; nativeId: string; count: number }) {
  const t = useTranslations('items.versions');
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const regionId = useId();
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="ghost"
        className="self-start"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => {
          setOpen(!open);
          setOpened(true);
        }}
      >
        <ChevronDownIcon data-icon="inline-start" aria-hidden className={cn('transition-transform', open ? 'rotate-180' : undefined)} />
        {t('toggle', { count })}
      </Button>
      <section id={regionId} aria-label={t('label', { nativeId })} hidden={!open}>
        {opened ? <VersionsList ws={ws} itemId={itemId} /> : null}
      </section>
    </div>
  );
}
