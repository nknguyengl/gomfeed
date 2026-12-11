'use client';

import type { Item } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { InboxIcon, SearchXIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { useCallback, useState } from 'react';

import { DetailSplit } from '@/components/app/detail-split';
import { ErrorState } from '@/components/app/error-state';
import { LinkButton } from '@/components/app/link-button';
import { Panel } from '@/components/app/panel';
import { SearchInput } from '@/components/app/search-input';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { itemsQuery } from '@/data/queries';
import { ITEMS_TABLE, selectedParser } from '@/lib/search-params';
import { useHydrated } from '@/lib/use-hydrated';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { errorDetailsOf } from '@/lib/describe-error';

import { ItemDetail } from './item-detail';
import { ItemsTable } from './items-table';
import { ItemsToolbar } from './items-toolbar';
import { ItemsPreview } from './items-preview';

const NO_FILTERS = { q: '', match: null, since: 'all', source: null } as const;
const NO_ITEMS: Item[] = [];
const SELECTED = { item: selectedParser };

/**
 * Every post the agents kept, newest first, a page at a time. Paging, sort and filters go to the hub
 * through the URL; the picked row lives in `?item=` and opens beside the list.
 */
export function ItemsScreen({ ws }: { ws: string }) {
  const t = useTranslations();
  const now = useNow();
  const { query: hubQuery, extras } = useHubTableQuery(ITEMS_TABLE);
  const [{ item: selectedId }, setSelected] = useQueryStates(SELECTED);
  const query = useQuery(itemsQuery(useHubFetcher(), ws, hubQuery));
  // The stream's first catch-up can mark the hydrated page stale while it hydrates; the busy
  // mark waits for hydration, so the first render matches the server's.
  const hydrated = useHydrated();
  // The post as it was when picked: a refresh that moves it off this page keeps it open.
  const [picked, setPicked] = useState<Item | null>(null);

  const page = query.data;
  const items = page?.items ?? NO_ITEMS;
  const selected = selectedId ? (items.find((item) => item.id === selectedId) ?? (picked?.id === selectedId ? picked : null)) : null;
  const { q, match, since, source } = extras.applied;
  const filtered = Boolean(q.trim() || match || source || since !== 'all' || hubQuery.channel || hubQuery.topic);

  const select = useCallback(
    (item: Item) => {
      setPicked(item);
      void setSelected({ item: item.id });
    },
    [setSelected],
  );
  const close = useCallback(() => void setSelected({ item: null }), [setSelected]);
  const empty = (clearColumnFilters: () => void) =>
    filtered ? (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('items.noMatch.title')}</EmptyTitle>
          <EmptyDescription>{t('items.noMatch.description')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            onClick={() => {
              extras.set(NO_FILTERS);
              clearColumnFilters();
            }}
          >
            {t('common.clearFilters')}
          </Button>
        </EmptyContent>
      </Empty>
    ) : (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('items.empty.title')}</EmptyTitle>
          <EmptyDescription>{t('items.empty.description')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <LinkButton variant="outline" href={`/w/${ws}/sources`}>
            {t('items.empty.action')}
          </LinkButton>
        </EmptyContent>
        <ItemsPreview />
      </Empty>
    );

  return (
    <DetailSplit>
      <Panel>
        {query.isError && !page ? (
          <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <div aria-busy={hydrated && query.isFetching ? true : undefined}>
            <ItemsTable
              items={items}
              total={page?.total}
              perPage={hubQuery.perPage}
              now={now}
              selectedId={selectedId}
              onSelect={select}
              loading={!page}
              empty={empty}
              filters={<ItemsToolbar ws={ws} values={extras.values} onChange={extras.set} />}
              filtered={Boolean(extras.values.q || extras.values.match || extras.values.source) || extras.values.since !== 'all'}
              onResetFilters={() => extras.set(NO_FILTERS)}
              search={
                <SearchInput
                  label={t('items.toolbar.search')}
                  value={extras.values.q}
                  onValueChange={(next) => extras.set({ q: next }, { debounce: true })}
                  className="w-full sm:w-72"
                />
              }
            />
          </div>
        )}
      </Panel>
      <ItemDetail ws={ws} selectedId={selectedId} item={selected} onClose={close} />
    </DetailSplit>
  );
}
