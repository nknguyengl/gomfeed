'use client';

import type { Lead } from '@gomfeed/contracts';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { InboxIcon, SearchXIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { useCallback, useMemo } from 'react';

import { DetailSplit } from '@/components/app/detail-split';
import { ErrorState } from '@/components/app/error-state';
import { LinkButton } from '@/components/app/link-button';
import { Panel, PanelFoot, PanelToolbar } from '@/components/app/panel';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { leadsQuery } from '@/data/queries';
import { leadsSearchParams } from '@/lib/search-params';
import { useHydrated } from '@/lib/use-hydrated';
import { useWorkspace } from '@/providers/workspace-provider';
import { errorDetailsOf } from '@/lib/describe-error';

import { LeadDetail } from './lead-detail';
import { holderOf } from './lead-holder';
import { LeadList } from './lead-list';
import { LeadsToolbar } from './leads-toolbar';
import { LeadsPreview } from './leads-preview';

const NO_FILTERS = { status: null, assignee: null, minScore: null, channel: null, since: 'all' } as const;

function LeadsSkeleton() {
  const t = useTranslations('dataGrid');
  return (
    <div aria-busy="true" className="flex flex-col gap-2 p-4">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-18 w-full" />
      ))}
    </div>
  );
}

/**
 * Leads in the hub's order, best score first, a page at a time, filtered by the hub on status,
 * holder, lowest score, channel and time detected; the picked lead lives in `?lead=` and opens beside the list.
 */
export function LeadsScreen({ ws }: { ws: string }) {
  const t = useTranslations();
  const now = useNow();
  const me = useWorkspace().memberId;
  const [{ status, assignee, minScore, channel, since, lead: selectedId }, setParams] = useQueryStates(leadsSearchParams);
  const search = useMemo(() => ({ status, assignee, minScore, channel, since }), [status, assignee, minScore, channel, since]);
  const fetcher = useHubFetcher();
  const query = useInfiniteQuery({ ...leadsQuery(fetcher, ws, search), placeholderData: keepPreviousData });
  // The stream's first catch-up can mark the hydrated pages stale while they hydrate; the busy
  // mark waits for hydration, so the first render matches the server's.
  const hydrated = useHydrated();
  const leads = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const filtered = status !== null || assignee !== null || minScore !== null || channel !== null || since !== 'all';

  const select = useCallback((lead: Lead) => void setParams({ lead: lead.id }), [setParams]);
  const close = useCallback(() => void setParams({ lead: null }), [setParams]);
  const isMine = useCallback((lead: Lead) => holderOf(lead, me) === 'me', [me]);

  let body;
  if (query.isError && !query.data) {
    body = <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  } else if (!query.data) {
    body = <LeadsSkeleton />;
  } else if (!leads.length && filtered) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('leads.noMatch.title')}</EmptyTitle>
          <EmptyDescription>{t('leads.noMatch.description')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={() => void setParams(NO_FILTERS)}>
            {t('common.clearFilters')}
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (!leads.length) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('leads.empty.title')}</EmptyTitle>
          <EmptyDescription>{t('leads.empty.description')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <LinkButton variant="outline" href={`/w/${ws}/items`}>
            {t('leads.empty.action')}
          </LinkButton>
        </EmptyContent>
        <LeadsPreview />
      </Empty>
    );
  } else {
    body = <LeadList leads={leads} now={now} selectedId={selectedId} isMine={isMine} onSelect={select} />;
  }

  return (
    <DetailSplit>
      <Panel>
        <PanelToolbar>
          <LeadsToolbar ws={ws} />
        </PanelToolbar>
        <div aria-busy={hydrated && query.isFetching && !query.isFetchingNextPage ? true : undefined}>{body}</div>
        {leads.length || query.hasNextPage ? (
          <PanelFoot>
            <p role="status">
              {t('leads.shown', { count: leads.length })} · {t('leads.sorted')}
            </p>
            {query.hasNextPage ? (
              <Button variant="outline" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {query.isFetchingNextPage ? t('leads.loadingMore') : t('leads.loadMore')}
              </Button>
            ) : null}
          </PanelFoot>
        ) : null}
      </Panel>
      <LeadDetail ws={ws} selectedId={selectedId} me={me} onClose={close} />
    </DetailSplit>
  );
}
