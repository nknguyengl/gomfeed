'use client';

import { RssIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { ErrorState } from '@/components/app/error-state';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { SourcesPreview } from '@/features/sources/sources-preview';

/** The three states a list screen shows besides its rows; a first-use empty state previews them. */
export function StatesExample() {
  const t = useTranslations();
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <RssIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('kit.states.emptyTitle')}</EmptyTitle>
          <EmptyDescription>{t('kit.states.emptyBody')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button>{t('common.addSource')}</Button>
        </EmptyContent>
        <SourcesPreview />
      </Empty>
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        {/* The visible text names the state, so the spinner stays silent instead of reading it twice. */}
        <div role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
          <Spinner role="presentation" aria-label={undefined} aria-hidden />
          {t('dataGrid.loading')}
        </div>
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
        {/* A pressed button whose request runs: spinner in front, full opacity, no second press. */}
        <Button variant="outline" loading className="self-start">
          {t('common.retry')}
        </Button>
      </div>
      <ErrorState message={t('kit.states.errorMessage')} details={{ code: 'AGENT_OFFLINE', status: 409, detail: 'No agent is online for this account' }} onRetry={() => toast(t('common.retry'))} />
    </div>
  );
}
