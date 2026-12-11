'use client';

import { useQuery } from '@tanstack/react-query';
import { RssIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { ErrorState } from '@/components/app/error-state';
import { Panel } from '@/components/app/panel';
import { SearchInput } from '@/components/app/search-input';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { accountsQuery, sourcesTableQuery, systemSummaryQuery } from '@/data/queries';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import { SOURCES_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { errorDetailsOf } from '@/lib/describe-error';

import { AddSourceButton } from './add-source-button';
import { SourceSheet } from './source-sheet';
import { SourcesTable } from './sources-table';
import { SourcesToolbar } from './sources-toolbar';
import { SourcesPreview } from './sources-preview';
import { SystemSummaryCard } from './system-summary-card';

/**
 * What the system reads for the workspace's industry, then the sources the workspace added itself a page at a time, filtered and sorted by the URL, with what a manager can do
 * to each. The add and edit sheet lives in the URL too (`?new=true`, `?edit=<id>`).
 */
export function SourcesScreen({ ws }: { ws: string }) {
  const t = useTranslations();
  const now = useNow();
  const fetcher = useHubFetcher();
  const { query: hubQuery, extras } = useHubTableQuery(SOURCES_TABLE);
  const query = useQuery(sourcesTableQuery(fetcher, ws, hubQuery));
  const page = query.data;
  // The accounts name the one a source reads with.
  const accounts = useQuery(accountsQuery(fetcher, ws));
  // Posts keep coming while the system reads for the industry, own sources or not.
  const servedBySystem = (useQuery(systemSummaryQuery(fetcher, ws)).data?.kinds.length ?? 0) > 0;

  let body;
  if (query.isError && !page) {
    body = <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  } else if (page && page.total === 0 && !hasHubFilters(hubQuery)) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <RssIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('sources.empty.title')}</EmptyTitle>
          <EmptyDescription>{t(servedBySystem ? 'sources.empty.descriptionSystem' : 'sources.empty.description')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center">
          <AddSourceButton label={t('sources.empty.addPublic')} />
          <AddSourceButton via="account" variant="outline" label={t('sources.empty.addAccount')} />
        </EmptyContent>
        <SourcesPreview />
      </Empty>
    );
  } else {
    body = (
      <SourcesTable
        ws={ws}
        page={page}
        now={now}
        accounts={accounts.data?.items}
        filters={<SourcesToolbar enabled={extras.values.enabled ?? 'any'} onChange={extras.set} />}
        search={
          <SearchInput
            label={t('sources.toolbar.search')}
            value={extras.values.q ?? ''}
            onValueChange={(next) => extras.set({ q: next }, { debounce: true })}
            className="w-full sm:w-64"
          />
        }
        filtered={Boolean(extras.values.q) || (extras.values.enabled ?? 'any') !== 'any'}
        onClearFilters={() => extras.set({ q: '', enabled: 'any' })}
      />
    );
  }

  return (
    <>
      {page && !page.collecting ? (
        <Alert variant="warning" role="status" className="mb-4">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>{t('sources.collectingOff')}</AlertDescription>
        </Alert>
      ) : null}
      <SystemSummaryCard ws={ws} className="mb-4" />
      <Panel>{body}</Panel>
      <SourceSheet ws={ws} />
    </>
  );
}
